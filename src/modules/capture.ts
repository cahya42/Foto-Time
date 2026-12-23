import { store } from './local-storage';
import { geo as geoService } from '../context';
import { CameraController, renderFrame, canvasToBlob, targetDimsForView } from './camera';
import { drawOverlay, effectiveAddress, loadImage } from './template-renderer';
import { sha256Hex, computePhotoHashFromImageHash, makePhotoCode, buildVerificationMeta } from './verification-hash';
import { saveToGallery } from './gallery-save';
import { compass } from './compass';
import { addAuthExif } from './exif';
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
  gallerySaved?: boolean;
}

export async function capturePhoto(opts: CaptureOptions = {}): Promise<CaptureResult> {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('ft-capture-start'));
  try {
    return await capturePhotoInner(opts);
  } finally {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('ft-capture-end'));
  }
}

async function capturePhotoInner(opts: CaptureOptions = {}): Promise<CaptureResult> {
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
  const vr = camera.video.getBoundingClientRect();
  const viewW = vr.width > 0 && vr.height > 0 ? vr.width : window.innerWidth;
  const viewH = vr.width > 0 && vr.height > 0 ? vr.height : window.innerHeight;
  const viewAspect = viewW / viewH;
  const dims = targetDimsForView(viewW, viewH, settings.resolution);
  const [logoImg, avatarImg] = await Promise.all([
    loadImage(template.elements.logo.dataUrl),
    loadImage(template.elements.nameCard.photo),
  ]);
  const g = geoService.snapshot();
  const mockSuspected = g.mockSuspected;
  const heading = compass.snapshot().heading;
  const mockReason = g.mockReason;

  const mirror = settings.mirrorFront && camera.facing === 'user';
  const overlayDraw = (hash: string) => (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const od: OverlayData = {
      time: now, address: g.address, addressIsManual: template.elements.address.preferManual,
      lat: g.lat, lon: g.lon, altitude: g.altitude, accuracy: g.accuracy, weather: g.weather,
      mapImage: g.mapImage, logoImg, avatarImg, photoCode: code,
      hash, syncMarker: settings.syncMarker, mockSuspected, heading,
    };
    drawOverlay(ctx, w, h, template, od, settings.verifyPhoto && settings.showVerification, settings.templateOrientation);
  };

  // 1) Render bingkai dasar sekali saja (video + filter).
  const baseCanvas = await renderFrame(camera.video, {
    targetW: dims.w, targetH: dims.h,
    viewAspect,
    filter: cameraFilterCss(settings.filter),
    mirror,
    zoom: camera.zoom,
    overlay: undefined,
  });

  // 2) Hash awal untuk ditampilkan di stempel verifikasi (dari piksel bingkai dasar).
  let hash1 = '';
  try {
    const bctx = baseCanvas.getContext('2d');
    if (bctx) {
      const px = bctx.getImageData(0, 0, baseCanvas.width, baseCanvas.height);
      hash1 = await sha256Hex(new Uint8Array(px.data.buffer));
    }
  } catch { /* hash tampilan opsional */ }
  if (!hash1) hash1 = await sha256Hex(`${code}:${now.getTime()}`);

  // 3) Foto ber-watermark: salin bingkai dasar + gambar template (satu kali encode di jalur utama).
  const wmCanvas = cloneCanvas(baseCanvas);
  const wctx = wmCanvas.getContext('2d');
  if (wctx) {
    try { overlayDraw(hash1)(wctx, wmCanvas.width, wmCanvas.height); } catch (e) { console.warn('overlay gagal', e); }
  }
  const wmBlob = await encodeJpeg(wmCanvas, 0.92);

  // 4) Foto asli: encode di worker (paralel) bila didukung.
  let origPromise: Promise<Blob | null> = Promise.resolve(null);
  if (settings.saveOriginal) {
    origPromise = (async () => {
      try {
        const origBase = await renderFrame(camera.video, {
          targetW: dims.w, targetH: dims.h,
          viewAspect,
          filter: 'none',
          mirror: false,
          zoom: camera.zoom,
          overlay: undefined,
        });
        return await encodeJpeg(origBase, 0.95);
      } catch (e) {
        console.warn('Gagal menyiapkan foto asli', e);
        return null;
      }
    })();
  }

  const meta = buildVerificationMeta({
    code, createdAt: now.getTime(), lat: g.lat, lon: g.lon, accuracy: g.accuracy,
    altitude: g.altitude, address: effectiveAddress(template, { address: g.address, lat: g.lat, lon: g.lon }),
    syncMarker: settings.syncMarker, mockSuspected, mockReason, templateName: template.name,
    note: opts.note ?? settings.pendingNote,
  });
  const imgHash = await sha256Hex(wmBlob);
  const finalHash = await computePhotoHashFromImageHash(imgHash, meta);

  const origBlob = await origPromise;
  const origHash = origBlob ? await sha256Hex(origBlob) : '';

  // 5) Foto untuk galeri HP diberi tag keaslian (EXIF): kode, SHA-256, GPS, kompas, waktu.
  let gallerySaved = false;
  if (settings.photoDest === 'gallery') {
    const authBase = {
      code, createdAt: now, templateName: template.name,
      operatorName: settings.operatorName, deviceId: settings.deviceId,
      lat: g.lat, lon: g.lon, altitude: g.altitude, accuracy: g.accuracy,
      heading,
      address: effectiveAddress(template, { address: g.address, lat: g.lat, lon: g.lon }),
      syncMarker: settings.syncMarker, mockSuspected,
      verified: settings.verifyPhoto && settings.showVerification,
      sha256: finalHash, originalSha256: origHash,
      imageSha256: imgHash, meta,
    };
    const wmGalleryBlob = await addAuthExif(wmBlob, { ...authBase, variant: 'ber-watermark' });
    const wmSave = saveToGallery(wmGalleryBlob, `${code}.jpg`).catch((e) => { console.warn('Gagal simpan galeri watermark', e); return false; });
    const origSave = origBlob
      ? addAuthExif(origBlob, { ...authBase, variant: 'asli', imageSha256: origHash }).then((b) => saveToGallery(b, `${code}-asli.jpg`)).catch((e) => { console.warn('Gagal simpan galeri asli', e); return false; })
      : Promise.resolve(false);
    const [wmOk] = await Promise.all([wmSave, origSave]);
    gallerySaved = wmOk;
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
    origHash,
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
    tag: template.elements.tag.enabled ? template.elements.tag.text.trim() : '',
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

  return { record, blob: wmBlob, originalBlob: origBlob, gallerySaved };
}

function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext('2d');
  if (ctx) ctx.drawImage(src, 0, 0);
  return c;
}

// Encode JPEG di worker OffscreenCanvas. Fallback ke canvas biasa.
async function encodeJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  try {
    if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && 'convertToBlob' in OffscreenCanvas.prototype) {
      const bitmap = await createImageBitmap(canvas);
      const worker = new Worker(new URL('./encode-worker.ts', import.meta.url), { type: 'module' });
      try {
        const blob = await new Promise<Blob>((resolve, reject) => {
          const timer = window.setTimeout(() => reject(new Error('Encode terlalu lama')), 12000);
          worker.onmessage = (ev: MessageEvent) => {
            window.clearTimeout(timer);
            const d = ev.data as { ok?: boolean; blob?: Blob; error?: string };
            if (d.ok && d.blob) resolve(d.blob);
            else reject(new Error(d.error || 'Encode gagal'));
          };
          worker.onerror = () => {
            window.clearTimeout(timer);
            reject(new Error('Worker encode gagal'));
          };
          worker.postMessage({ bitmap, quality, mime: 'image/jpeg' }, [bitmap]);
        });
        return blob;
      } finally {
        worker.terminate();
      }
    }
  } catch (e) {
    console.warn('Encode worker gagal, pakai jalur utama', e);
  }
  return canvasToBlob(canvas, 'image/jpeg', quality);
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
