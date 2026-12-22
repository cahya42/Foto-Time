import { store } from './local-storage';
import { geo as geoService } from '../context';
import { CameraController, renderFrame, canvasToBlob, targetDims, effectiveRatio } from './camera';
import { drawOverlay, effectiveAddress, loadImage } from './template-renderer';
import { sha256Hex, computePhotoHash, makePhotoCode, buildVerificationMeta } from './verification-hash';
import type { PhotoRecord, OverlayData } from '../types';

let _camera: CameraController | null = null;
export function setCameraController(c: CameraController): void { _camera = c; }
export function getCameraController(): CameraController | null { return _camera; }

export interface CaptureOptions {
  kind?: 'foto' | 'absensi';
  note?: string;
  tagOverride?: string;
  countdown?: number;
}

export interface CaptureResult {
  record: PhotoRecord;
  blob: Blob;
  originalBlob: Blob | null;
}

export async function capturePhoto(opts: CaptureOptions = {}): Promise<CaptureResult> {
  const camera = _camera;
  if (!camera) throw new Error('Kamera belum siap.');
  const settings = store.settings;
  const template = store.template;
  if (opts.tagOverride) {
    template.elements.tag.text = opts.tagOverride;
  }
  const now = new Date();
  const captureId = `ph_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  await store.kvSet('capture:pending', { id: captureId, startedAt: now.getTime() });
  const code = makePhotoCode(now);
  // hash placeholder awal (hash akhir dihitung setelah render)
  const dims = targetDims(effectiveRatio(settings.ratio), settings.resolution);
  const [logoImg, avatarImg] = await Promise.all([
    loadImage(template.elements.logo.dataUrl),
    loadImage(template.elements.nameCard.photo),
  ]);
  const g = geoService.snapshot();

  // mock detection update (heuristik) — geo service sudah melacak repeats
  const mockSuspected = g.mockSuspected;
  const mockReason = g.mockReason;

  // render frame dengan overlay (hash awal kosong -> render overlay tanpa hash penuh)
  // Hash akhir: render dulu canvas tanpa hash, toBlob, lalu hash blob + metadata (hash field diisi hash akhir → perlu render ulang?)
  // Solusi: hash awal = kode+metadata tanpa gambar; overlay menampilkan hash pendek. Untuk konsistensi, hitung hash atas blob v1, lalu render ulang overlay dengan hash v1 dan capture ulang → loop 2 pass.
  // Pass 1: render dengan hash kosong
  const pass1 = await renderFrame(camera.video, {
    targetW: dims.w, targetH: dims.h,
    filter: cameraFilterCss(settings.filter),
    mirror: settings.mirrorFront && camera.facing === 'user',
    zoom: camera.zoom,
    overlay: (ctx, w, h) => {
      const od: OverlayData = {
        time: now, address: g.address, addressIsManual: template.elements.address.preferManual,
        lat: g.lat, lon: g.lon, altitude: g.altitude, accuracy: g.accuracy, weather: g.weather,
        compass: g.compass, mapImage: g.mapImage, logoImg, avatarImg, photoCode: code,
        hash: '', syncMarker: settings.syncMarker, mockSuspected,
      };
      drawOverlay(ctx, w, h, template, od, settings.verifyPhoto && settings.showVerification, settings.templateOrientation);
    },
  });
  const blob1 = await canvasToBlob(pass1, 'image/jpeg', 0.92);
  const meta = buildVerificationMeta({
    code, createdAt: now.getTime(), lat: g.lat, lon: g.lon, accuracy: g.accuracy,
    altitude: g.altitude, address: effectiveAddress(template, { address: g.address, lat: g.lat, lon: g.lon }),
    syncMarker: settings.syncMarker, mockSuspected, mockReason, templateName: template.name,
    note: opts.note ?? settings.pendingNote,
  });
  const hash1 = await computePhotoHash(blob1, meta);

  // Pass 2: render ulang dengan hash final
  const pass2 = await renderFrame(camera.video, {
    targetW: dims.w, targetH: dims.h,
    filter: cameraFilterCss(settings.filter),
    mirror: settings.mirrorFront && camera.facing === 'user',
    zoom: camera.zoom,
    overlay: (ctx, w, h) => {
      const od: OverlayData = {
        time: now, address: g.address, addressIsManual: template.elements.address.preferManual,
        lat: g.lat, lon: g.lon, altitude: g.altitude, accuracy: g.accuracy, weather: g.weather,
        compass: g.compass, mapImage: g.mapImage, logoImg, avatarImg, photoCode: code,
        hash: hash1, syncMarker: settings.syncMarker, mockSuspected,
      };
      drawOverlay(ctx, w, h, template, od, settings.verifyPhoto && settings.showVerification, settings.templateOrientation);
    },
  });
  const wmBlob = await canvasToBlob(pass2, 'image/jpeg', 0.92);
  const finalHash = await computePhotoHash(wmBlob, meta);

  // Original (tanpa watermark)
  let origBlob: Blob | null = null;
  if (settings.saveOriginal) {
    const origCanvas = await renderFrame(camera.video, {
      targetW: dims.w, targetH: dims.h,
      filter: 'none',
      mirror: false,
      zoom: camera.zoom,
      overlay: undefined,
    });
    origBlob = await canvasToBlob(origCanvas, 'image/jpeg', 0.95);
  }

  const thumb = await makeThumb(wmBlob, 200);

  const record: PhotoRecord = {
    id: captureId,
    code,
    kind: opts.kind ?? 'foto',
    createdAt: now.getTime(),
    sessionId: settings.sessionId,
    width: dims.w,
    height: dims.h,
    mime: 'image/jpeg',
    size: wmBlob.size,
    hasOriginal: !!origBlob,
    origSize: origBlob?.size ?? 0,
    hash: finalHash,
    origHash: origBlob ? await sha256Hex(origBlob) : '',
    lat: g.lat,
    lon: g.lon,
    accuracy: g.accuracy,
    altitude: g.altitude,
    address: effectiveAddress(template, { address: g.address, lat: g.lat, lon: g.lon }),
    mockSuspected,
    mockReason,
    syncMarker: settings.syncMarker,
    note: opts.note ?? settings.pendingNote ?? '',
    templateName: template.name,
    verified: settings.verifyPhoto && settings.showVerification,
    thumb,
    ratio: settings.ratio,
    createdBy: settings.operatorName?.trim() || settings.deviceId,
    syncStatus: settings.syncEndpoint?.trim() ? 'queued' : 'local',
  };

  await store.savePhoto(record, wmBlob, origBlob);
  await store.kvSet('capture:pending', null);
  await store.addAudit('photo-capture', `Foto ${record.code} disimpan`);
  if (settings.syncEndpoint?.trim()) {
    const { syncQueue } = await import('./sync-queue');
    await syncQueue.enqueue('photo-meta', { id: record.id, code: record.code, createdAt: record.createdAt, lat: record.lat, lon: record.lon, address: record.address });
  }

  // clear pending note after capture
  if (settings.pendingNote) await store.saveSettings({ pendingNote: '' });

  return { record, blob: wmBlob, originalBlob: origBlob };
}

function cameraFilterCss(f: string): string {
  const map: Record<string, string> = {
    none: 'none', cerah: 'brightness(1.12) saturate(1.15) contrast(1.02)',
    kontras: 'contrast(1.18) saturate(1.05)', hangat: 'sepia(0.18) saturate(1.2) brightness(1.04)',
    dingin: 'hue-rotate(-10deg) saturate(0.95) brightness(1.03)', kecantikan: 'brightness(1.08) saturate(1.08) contrast(0.96) blur(0.4px)',
  };
  return map[f] ?? 'none';
}

async function makeThumb(blob: Blob, size: number): Promise<string> {
  try {
    const bmp = await createImageBitmap(blob);
    const scale = size / Math.max(bmp.width, bmp.height);
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    return c.toDataURL('image/jpeg', 0.72);
  } catch {
    return '';
  }
}

// re-export geo service singleton
export {};
