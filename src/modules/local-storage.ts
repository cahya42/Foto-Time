import { idbGet, idbPut, idbDel, idbGetAll, idbClear, idbKeys } from '../core/idb';
import { opfsWrite, opfsRead, opfsDelete, opfsClear } from '../core/opfs';
import { sha256Hex, makeSyncMarker } from './verification-hash';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import type {
  AppSettings, TemplateConfig, TemplatePreset, PhotoRecord, VideoRecord,
  AttendanceRecord, ChecklistRecord,
} from '../types';

export const DEFAULT_SETTINGS: AppSettings = {
  ratio: '3:4',
  timer: 0,
  filter: 'none',
  resolution: 'standar',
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
};

export const DEFAULT_TEMPLATE: TemplateConfig = {
  name: 'Template Lokal',
  accent: '#fbbf24',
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
    altitude: { enabled: true },
    compass: { enabled: true },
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
      if (s) this.settings = { ...DEFAULT_SETTINGS, ...s };
      const t = await idbGet<TemplateConfig>('kv', 'template');
      if (t) this.template = { ...clone(DEFAULT_TEMPLATE), ...t, elements: { ...DEFAULT_TEMPLATE.elements, ...t.elements } };
      const p = await idbGet<TemplatePreset[]>('kv', 'presets');
      if (Array.isArray(p)) this.presets = p;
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

  async savePreset(name: string): Promise<void> {
    const existing = this.presets.findIndex((p) => p.name === name);
    const preset: TemplatePreset = { name, template: clone(this.template) };
    if (existing >= 0) this.presets[existing] = preset; else this.presets.push(preset);
    await idbPut('kv', this.presets, 'presets');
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
    this.template = clone(p.template);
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
    if (data.template) this.template = { ...clone(DEFAULT_TEMPLATE), ...(data.template as TemplateConfig), elements: { ...DEFAULT_TEMPLATE.elements, ...(data.template as TemplateConfig).elements } };
    if (Array.isArray(data.presets)) this.presets = data.presets as TemplatePreset[];
    // hapus store lama
    await idbClear('photos');
    await idbClear('videos');
    await idbClear('attendance');
    await idbClear('checklists');
    if (Array.isArray(data.photos)) for (const p of data.photos as PhotoRecord[]) await idbPut('photos', p);
    if (Array.isArray(data.videos)) for (const v of data.videos as VideoRecord[]) await idbPut('videos', v);
    if (Array.isArray(data.attendance)) for (const a of data.attendance as AttendanceRecord[]) await idbPut('attendance', a);
    if (Array.isArray(data.checklists)) for (const c of data.checklists as ChecklistRecord[]) await idbPut('checklists', c);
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
