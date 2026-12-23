import { idbGet, idbPut, idbDel, idbGetAll, idbClear, idbKeys } from '../core/idb';
import { opfsWrite, opfsRead, opfsDelete, opfsClear, opfsList } from '../core/opfs';
import { sha256Hex, makeSyncMarker, photoRecordToVerificationMeta, computePhotoHash } from './verification-hash';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import type {
  AppSettings, TemplateConfig, TemplatePreset, TemplateVersion, PhotoRecord, VideoRecord,
  AttendanceRecord, ChecklistRecord, AuditEntry, IntegrityReport,
} from '../types';

export const DEFAULT_SETTINGS: AppSettings = {
  ratio: '3:4',
  timer: 0,
  filter: 'none',
  resolution: '1080',
  photoDest: 'gallery',
  mirrorFront: true,
  grid: false,
  shutterSound: true,
  templateOrientation: 'auto',
  saveOriginal: true,
  showVerification: true,
  verifyPhoto: true,
  pendingNote: '',
  sessionId: '',
  sessionDate: '',
  deviceId: 'dev-' + Math.random().toString(36).slice(2, 10),
  syncMarker: makeSyncMarker(),
  operatorName: '',
  operatorRole: '',
  projectName: '',
  syncEndpoint: '',
  highContrast: false,
  largeTargets: false,
  oneHandMode: false,
  voiceShutter: false,
};

export const DEFAULT_TEMPLATE: TemplateConfig = {
  name: 'Template Lokal',
  accent: '#fbbf24',
  version: 1,
  customFields: [],
  elements: {
    logo: { enabled: true, dataUrl: null },
    nameCard: { enabled: true, photo: null, name: 'Nama Pengguna', role: 'Pendamping Lapangan' },
    styledText: { enabled: true, title: 'FotoTime', subtitle: 'Dokumentasi Lapangan' },
    tag: { enabled: true, text: 'UJI COBA LOKAL' },
    time: { enabled: true },
    address: { enabled: true, manual: '', preferManual: false },
    coords: { enabled: true },
    weather: { enabled: true },
    map: { enabled: true },
    compass: { enabled: true },
    altitude: { enabled: true },
    photoCode: { enabled: true },
  },
};

function clone<T>(v: T): T { return JSON.parse(JSON.stringify(v)); }

export class LocalStore extends EventTarget {
  settings: AppSettings = clone(DEFAULT_SETTINGS);
  template: TemplateConfig = clone(DEFAULT_TEMPLATE);
  presets: TemplatePreset[] = [];
  private readyPromise: Promise<void> | null = null;

  async init(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this.doInit();
    return this.readyPromise;
  }

  private async doInit(): Promise<void> {
    try {
      const s = await idbGet<AppSettings>('kv', 'settings');
      if (s) {
        const r = (s as { resolution?: string }).resolution;
        if (r === 'standar') (s as { resolution: string }).resolution = '1080';
        else if (r === 'tinggi') (s as { resolution: string }).resolution = '1440';
        else if (!['720', '1080', '1440'].includes(r ?? '')) (s as { resolution: string }).resolution = '1080';
        this.settings = { ...DEFAULT_SETTINGS, ...s } as AppSettings;
        if (!['app', 'gallery'].includes(this.settings.photoDest)) this.settings.photoDest = 'gallery';
      }
      const t = await idbGet<TemplateConfig>('kv', 'template');
      if (t) this.template = { ...clone(DEFAULT_TEMPLATE), ...t, version: t.version ?? 1, customFields: Array.isArray(t.customFields) ? t.customFields : [], elements: { ...DEFAULT_TEMPLATE.elements, ...t.elements } };
      const p = await idbGet<TemplatePreset[]>('kv', 'presets');
      if (Array.isArray(p)) this.presets = p.map((x) => ({ ...x, project: x.project ?? '', createdAt: x.createdAt ?? 0 }));
      this.ensureSession();
      await idbPut('kv', this.settings, 'settings');
    } catch (e) {
      console.warn('init store gagal', e);
    }
    this.emit('init');
  }

  private ensureSession(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (this.settings.sessionDate !== today) {
      this.settings.sessionDate = today;
      this.settings.sessionId = 'ses-' + today + '-' + Math.random().toString(36).slice(2, 6);
    }
    if (!this.settings.sessionId) this.settings.sessionId = 'ses-' + today + '-' + Math.random().toString(36).slice(2, 6);
  }

  emit(name = 'change'): void {
    this.dispatchEvent(new CustomEvent(name));
  }

  // ---------- settings ----------
  async saveSettings(patch: Partial<AppSettings>): Promise<void> {
    Object.assign(this.settings, patch);
    this.ensureSession();
    await idbPut('kv', this.settings, 'settings');
    this.emit('settings');
  }

  // ---------- template ----------
  async saveTemplate(t?: TemplateConfig): Promise<void> {
    if (t) this.template = clone(t);
    await idbPut('kv', this.template, 'template');
    this.emit('template');
  }

  async savePreset(name: string, project = this.settings.projectName): Promise<void> {
    const existing = this.presets.findIndex((p) => p.name === name);
    const preset: TemplatePreset = { name, project, createdAt: Date.now(), template: clone(this.template) };
    if (existing >= 0) this.presets[existing] = preset; else this.presets.push(preset);
    await idbPut('kv', this.presets, 'presets');
    await this.addAudit('preset-save', `Preset "${name}" disimpan${project ? ` (proyek ${project})` : ''}`);
    this.emit('presets');
  }

  async deletePreset(name: string): Promise<void> {
    this.presets = this.presets.filter((p) => p.name !== name);
    await idbPut('kv', this.presets, 'presets');
    this.emit('presets');
  }

  async applyPreset(name: string): Promise<void> {
    const p = this.presets.find((x) => x.name === name);
    if (!p) return;
    const pt = p.template;
    this.template = { ...clone(DEFAULT_TEMPLATE), ...pt, version: pt.version ?? 1, customFields: Array.isArray(pt.customFields) ? pt.customFields : [], elements: { ...DEFAULT_TEMPLATE.elements, ...pt.elements } };
    await idbPut('kv', this.template, 'template');
    this.emit('template');
  }

  // ---------- foto ----------
  async savePhoto(rec: PhotoRecord, wm: Blob, orig: Blob | null): Promise<void> {
    const wmName = `${rec.id}_wm.jpg`;
    const origName = `${rec.id}_orig.jpg`;
    const wmOk = await opfsWrite(wmName, wm);
    if (!wmOk) {
      // fallback simpan blob di IndexedDB record (field _blob)
      (rec as PhotoRecord & { _blob?: Blob })._blob = wm;
    }
    let origOk = true;
    if (orig) {
      origOk = await opfsWrite(origName, orig);
      if (!origOk) (rec as PhotoRecord & { _origBlob?: Blob })._origBlob = orig;
    }
    rec.hasOriginal = !!orig && (origOk || !!((rec as unknown as { _origBlob?: Blob })._origBlob));
    await idbPut('photos', rec);
    this.emit('photos');
  }

  async listPhotos(): Promise<PhotoRecord[]> {
    const all = await idbGetAll<PhotoRecord>('photos');
    return all.sort((a, b) => b.createdAt - a.createdAt);
  }

  async getPhotoBlob(rec: PhotoRecord, kind: 'wm' | 'orig'): Promise<Blob | null> {
    const name = kind === 'wm' ? `${rec.id}_wm.jpg` : `${rec.id}_orig.jpg`;
    const fromOpfs = await opfsRead(name);
    if (fromOpfs) return fromOpfs;
    const r = rec as PhotoRecord & { _blob?: Blob; _origBlob?: Blob };
    if (kind === 'wm' && r._blob) return r._blob;
    if (kind === 'orig' && r._origBlob) return r._origBlob;
    return null;
  }

  async deletePhoto(id: string): Promise<void> {
    await opfsDelete(`${id}_wm.jpg`);
    await opfsDelete(`${id}_orig.jpg`);
    await idbDel('photos', id);
    this.emit('photos');
  }

  // ---------- video ----------
  async saveVideo(rec: VideoRecord, blob: Blob, thumb?: string): Promise<void> {
    const name = `${rec.id}.webm`;
    const ok = await opfsWrite(name, blob);
    if (!ok) (rec as VideoRecord & { _blob?: Blob })._blob = blob;
    if (thumb) rec.thumb = thumb;
    await idbPut('videos', rec);
    this.emit('videos');
  }

  async listVideos(): Promise<VideoRecord[]> {
    const all = await idbGetAll<VideoRecord>('videos');
    return all.sort((a, b) => b.createdAt - a.createdAt);
  }

  async getVideoBlob(rec: VideoRecord): Promise<Blob | null> {
    const fromOpfs = await opfsRead(`${rec.id}.webm`);
    if (fromOpfs) return fromOpfs;
    return (rec as VideoRecord & { _blob?: Blob })._blob ?? null;
  }

  async deleteVideo(id: string): Promise<void> {
    await opfsDelete(`${id}.webm`);
    await idbDel('videos', id);
    this.emit('videos');
  }

  // ---------- absensi ----------
  async addAttendance(rec: AttendanceRecord): Promise<void> {
    await idbPut('attendance', rec);
    this.emit('attendance');
  }

  async listAttendance(): Promise<AttendanceRecord[]> {
    const all = await idbGetAll<AttendanceRecord>('attendance');
    return all.sort((a, b) => b.createdAt - a.createdAt);
  }

  async deleteAttendance(id: string): Promise<void> {
    await idbDel('attendance', id);
    this.emit('attendance');
  }

  // ---------- checklist ----------
  async addChecklist(rec: ChecklistRecord): Promise<void> {
    await idbPut('checklists', rec);
    this.emit('checklists');
  }

  async updateChecklist(rec: ChecklistRecord): Promise<void> {
    rec.updatedAt = Date.now();
    await idbPut('checklists', rec);
    this.emit('checklists');
  }

  async listChecklists(): Promise<ChecklistRecord[]> {
    const all = await idbGetAll<ChecklistRecord>('checklists');
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async deleteChecklist(id: string): Promise<void> {
    await idbDel('checklists', id);
    this.emit('checklists');
  }

  // ---------- kv raw ----------
  async kvGet<T>(key: string): Promise<T | undefined> { return idbGet<T>('kv', key); }
  async kvSet<T>(key: string, value: T): Promise<void> { await idbPut('kv', value, key); }

  // ---------- backup / restore ----------
  async exportJSON(): Promise<Blob> {
    const data = await this.collectExportData(false);
    return new Blob([JSON.stringify(data.meta, null, 2)], { type: 'application/json' });
  }

  async exportZIP(): Promise<Blob> {
    const data = await this.collectExportData(true);
    const files: Record<string, Uint8Array> = {};
    files['data.json'] = strToU8(JSON.stringify(data.meta, null, 2));
    // foto
    for (const p of data.photos) {
      const wm = await this.getPhotoBlob(p, 'wm');
      if (wm) files[`photos/${p.id}_wm.jpg`] = new Uint8Array(await wm.arrayBuffer());
      if (p.hasOriginal) {
        const orig = await this.getPhotoBlob(p, 'orig');
        if (orig) files[`photos/${p.id}_orig.jpg`] = new Uint8Array(await orig.arrayBuffer());
      }
    }
    for (const v of data.videos) {
      const b = await this.getVideoBlob(v);
      if (b) files[`videos/${v.id}.webm`] = new Uint8Array(await b.arrayBuffer());
    }
    const zipped = zipSync(files, { level: 0 });
    return new Blob([zipped], { type: 'application/zip' });
  }

  private async collectExportData(includeBlobs: boolean): Promise<{
    meta: Record<string, unknown>;
    photos: PhotoRecord[];
    videos: VideoRecord[];
  }> {
    const photos = await this.listPhotos();
    const videos = await this.listVideos();
    const attendance = await this.listAttendance();
    const checklists = await this.listChecklists();
    const meta = {
      app: 'FotoTime',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: this.settings,
      template: this.template,
      presets: this.presets,
      photos: photos.map((p) => ({ ...p })),
      videos: videos.map((v) => ({ ...v })),
      attendance,
      checklists,
    };
    return { meta, photos, videos };
  }

  async restoreFromFile(file: File): Promise<{ ok: boolean; message: string }> {
    const name = file.name.toLowerCase();
    if (name.endsWith('.json')) {
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        await this.applyImportedData(data);
        return { ok: true, message: 'Data JSON dipulihkan.' };
      } catch (e) {
        return { ok: false, message: `Gagal membaca JSON: ${(e as Error).message}` };
      }
    }
    if (name.endsWith('.zip')) {
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        const unzipped = unzipSync(buf);
        if (!unzipped['data.json']) return { ok: false, message: 'data.json tidak ditemukan di ZIP.' };
        const data = JSON.parse(strFromU8(unzipped['data.json']));
        await this.applyImportedData(data);
        // bersihkan file media lama agar restore ZIP tepat
        await opfsClear();
        // tulis file media
        for (const path of Object.keys(unzipped)) {
          if (path.startsWith('photos/') || path.startsWith('videos/')) {
            const blob = new Blob([unzipped[path]], { type: path.endsWith('.webm') ? 'video/webm' : 'image/jpeg' });
            await opfsWrite(path.split('/').pop()!, blob);
          }
        }
        return { ok: true, message: 'Data ZIP dipulihkan.' };
      } catch (e) {
        return { ok: false, message: `Gagal membaca ZIP: ${(e as Error).message}` };
      }
    }
    return { ok: false, message: 'Format tidak dikenali. Gunakan .json atau .zip.' };
  }

  private async applyImportedData(data: Record<string, unknown>): Promise<void> {
    if (data.settings) this.settings = { ...DEFAULT_SETTINGS, ...(data.settings as AppSettings) };
    if (data.template) {
      const t = data.template as TemplateConfig;
      this.template = { ...clone(DEFAULT_TEMPLATE), ...t, version: t.version ?? 1, customFields: Array.isArray(t.customFields) ? t.customFields : [], elements: { ...DEFAULT_TEMPLATE.elements, ...t.elements } };
    }
    if (Array.isArray(data.presets)) this.presets = (data.presets as TemplatePreset[]).map((x) => ({ ...x, project: x.project ?? '', createdAt: x.createdAt ?? 0, template: { ...clone(DEFAULT_TEMPLATE), ...x.template, version: x.template?.version ?? 1, customFields: Array.isArray(x.template?.customFields) ? x.template.customFields : [] } }));
    // hapus store lama
    await idbClear('photos');
    await idbClear('videos');
    await idbClear('attendance');
    await idbClear('checklists');
    if (Array.isArray(data.photos)) for (const p of data.photos as PhotoRecord[]) await idbPut('photos', { ...p, createdBy: p.createdBy || 'unknown', syncStatus: p.syncStatus || 'local' });
    if (Array.isArray(data.videos)) for (const v of data.videos as VideoRecord[]) await idbPut('videos', { ...v, createdBy: v.createdBy || 'unknown', syncStatus: v.syncStatus || 'local' });
    if (Array.isArray(data.attendance)) for (const a of data.attendance as AttendanceRecord[]) await idbPut('attendance', { ...a, createdBy: a.createdBy || 'unknown' });
    if (Array.isArray(data.checklists)) for (const c of data.checklists as ChecklistRecord[]) await idbPut('checklists', { ...c, createdBy: c.createdBy || 'unknown' });
    await idbPut('kv', this.settings, 'settings');
    await idbPut('kv', this.template, 'template');
    await idbPut('kv', this.presets, 'presets');
    this.emit('change');
  }

  async resetAll(): Promise<void> {
    await idbClear('photos');
    await idbClear('videos');
    await idbClear('attendance');
    await idbClear('checklists');
    await idbClear('presets');
    await idbClear('tiles');
    await opfsClear();
    this.settings = clone(DEFAULT_SETTINGS);
    this.template = clone(DEFAULT_TEMPLATE);
    this.presets = [];
    this.ensureSession();
    await idbPut('kv', this.settings, 'settings');
    await idbPut('kv', this.template, 'template');
    await idbPut('kv', this.presets, 'presets');
    this.emit('change');
  }

  // ---------- template versions ----------
  private templateVersionsKey = 'template:versions';
  async listTemplateVersions(): Promise<TemplateVersion[]> {
    const v = await idbGet<TemplateVersion[]>('kv', this.templateVersionsKey);
    return Array.isArray(v) ? v.sort((a, b) => b.createdAt - a.createdAt) : [];
  }
  async saveTemplateVersion(name?: string): Promise<TemplateVersion> {
    const versions = await this.listTemplateVersions();
    const ver: TemplateVersion = { id: `tv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, name: (name || this.template.name || 'Versi').trim(), createdAt: Date.now(), template: clone(this.template) };
    versions.unshift(ver);
    await idbPut('kv', versions.slice(0, 30), this.templateVersionsKey);
    await this.addAudit('template-version-save', `Versi "${ver.name}" disimpan`);
    this.emit('template-versions');
    return ver;
  }
  async restoreTemplateVersion(id: string): Promise<void> {
    const versions = await this.listTemplateVersions();
    const v = versions.find((x) => x.id === id);
    if (!v) return;
    const vt = v.template;
    this.template = { ...clone(DEFAULT_TEMPLATE), ...vt, version: vt.version ?? 1, customFields: Array.isArray(vt.customFields) ? vt.customFields : [], elements: { ...DEFAULT_TEMPLATE.elements, ...vt.elements } };
    await idbPut('kv', this.template, 'template');
    await this.addAudit('template-version-restore', `Versi "${v.name}" dipulihkan`);
    this.emit('template');
  }
  async deleteTemplateVersion(id: string): Promise<void> {
    const versions = (await this.listTemplateVersions()).filter((x) => x.id !== id);
    await idbPut('kv', versions, this.templateVersionsKey);
    this.emit('template-versions');
  }

  // ---------- audit ----------
  private auditKey = 'audit:log';
  async addAudit(action: string, detail: string): Promise<void> {
    try {
      const actor = this.settings.operatorName?.trim() || this.settings.deviceId;
      const list = (await idbGet<AuditEntry[]>('kv', this.auditKey)) ?? [];
      list.unshift({ id: `au_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, createdAt: Date.now(), actor, action, detail });
      await idbPut('kv', list.slice(0, 200), this.auditKey);
      this.emit('audit');
    } catch { /* audit opsional */ }
  }
  async listAudit(limit = 50): Promise<AuditEntry[]> {
    const list = (await idbGet<AuditEntry[]>('kv', this.auditKey)) ?? [];
    return list.slice(0, limit);
  }

  // ---------- integrity ----------
  async verifyIntegrity(): Promise<IntegrityReport> {
    const photos = await this.listPhotos();
    const videos = await this.listVideos();
    const photoIssues: string[] = [];
    let photosOk = 0;
    for (const p of photos) {
      try {
        const blob = await this.getPhotoBlob(p, 'wm');
        if (!blob) { photoIssues.push(`${p.code}: file tidak ditemukan`); continue; }
        const meta = photoRecordToVerificationMeta(p);
        const hash = await computePhotoHash(blob, meta);
        if (hash === p.hash) photosOk++;
        else photoIssues.push(`${p.code}: hash tidak cocok`);
      } catch (e) {
        photoIssues.push(`${p.code}: ${(e as Error).message}`);
      }
    }
    const videoIssues: string[] = [];
    let videosOk = 0;
    for (const v of videos) {
      try {
        const blob = await this.getVideoBlob(v);
        if (!blob) { videoIssues.push(`${v.code}: file tidak ditemukan`); continue; }
        if (blob.size === v.size) videosOk++;
        else videoIssues.push(`${v.code}: ukuran berbeda (${blob.size} vs ${v.size})`);
      } catch (e) {
        videoIssues.push(`${v.code}: ${(e as Error).message}`);
      }
    }
    const report: IntegrityReport = { checkedAt: Date.now(), photosTotal: photos.length, photosOk, photoIssues, videosTotal: videos.length, videosOk, videoIssues };
    await idbPut('kv', report, 'integrity:last');
    return report;
  }
  async getLastIntegrity(): Promise<IntegrityReport | null> {
    return (await idbGet<IntegrityReport>('kv', 'integrity:last')) ?? null;
  }

  // ---------- crash recovery ----------
  async recoverStorage(): Promise<{ removedFiles: number; removedRecords: number }> {
    const photos = await this.listPhotos();
    const videos = await this.listVideos();
    const valid = new Set<string>();
    for (const p of photos) { valid.add(`${p.id}_wm.jpg`); if (p.hasOriginal) valid.add(`${p.id}_orig.jpg`); }
    for (const v of videos) valid.add(`${v.id}.webm`);
    const files = await opfsList();
    let removedFiles = 0;
    for (const f of files) {
      if (!valid.has(f)) { await opfsDelete(f); removedFiles++; }
    }
    let removedRecords = 0;
    for (const p of photos) {
      const b = await this.getPhotoBlob(p, 'wm');
      if (!b) { await idbDel('photos', p.id); removedRecords++; }
    }
    for (const v of videos) {
      const b = await this.getVideoBlob(v);
      if (!b) { await idbDel('videos', v.id); removedRecords++; }
    }
    this.emit('change');
    return { removedFiles, removedRecords };
  }


  async storageEstimate(): Promise<{ usage: number; quota: number }> {
    try {
      if (navigator.storage?.estimate) {
        const e = await navigator.storage.estimate();
        return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
      }
    } catch { /* */ }
    return { usage: 0, quota: 0 };
  }
}

export const store = new LocalStore();
export { clone };
