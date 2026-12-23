import { h, playShutterSound } from '../core/dom';
import type { CamFilter, PhotoRatio, PhotoResolution } from '../types';

export type Facing = 'environment' | 'user';

export const FILTER_CSS: Record<CamFilter, string> = {
  none: 'none',
  cerah: 'brightness(1.12) saturate(1.15) contrast(1.02)',
  kontras: 'contrast(1.18) saturate(1.05)',
  hangat: 'sepia(0.18) saturate(1.2) brightness(1.04)',
  dingin: 'hue-rotate(-10deg) saturate(0.95) brightness(1.03)',
  kecantikan: 'brightness(1.08) saturate(1.08) contrast(0.96) blur(0.4px)',
};

export function ratioParts(r: PhotoRatio): [number, number] {
  const [a, b] = r.split(':').map(Number);
  return [a || 1, b || 1];
}

export function isLandscapeOrientation(): boolean {
  if (typeof window === 'undefined') return false;
  // Prioritaskan viewport aktual (window/matchMedia) karena frame dirender di viewport.
  try {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(orientation: landscape)').matches) return true;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(orientation: portrait)').matches) return false;
  } catch { /* ignore */ }
  if (window.innerWidth !== window.innerHeight) {
    return window.innerWidth > window.innerHeight;
  }
  // Fallback ke orientasi perangkat bila viewport persegi.
  try {
    const so = (window.screen as unknown as { orientation?: { type?: string; angle?: number } })?.orientation;
    if (so) {
      if (typeof so.type === 'string') {
        if (so.type.startsWith('landscape')) return true;
        if (so.type.startsWith('portrait')) return false;
      }
      if (typeof so.angle === 'number') {
        if (so.angle === 90 || so.angle === 270) return true;
        if (so.angle === 0 || so.angle === 180) return false;
      }
    }
  } catch { /* ignore */ }
  try {
    const wo = (window as unknown as { orientation?: number }).orientation;
    if (typeof wo === 'number') {
      if (wo === 90 || wo === -90) return true;
      if (wo === 0 || wo === 180) return false;
    }
  } catch { /* ignore */ }
  return window.innerWidth >= window.innerHeight;
}

export function effectiveRatio(ratio: PhotoRatio, landscape?: boolean): PhotoRatio {
  const isLand = landscape ?? isLandscapeOrientation();
  if (ratio === '3:4' || ratio === '4:3') return isLand ? '4:3' : '3:4';
  if (ratio === '9:16' || ratio === '16:9') return isLand ? '16:9' : '9:16';
  return '1:1';
}

export function targetDims(ratio: PhotoRatio, resolution: PhotoResolution): { w: number; h: number } {
  const [rw, rh] = ratioParts(ratio);
  const short = Number(resolution) || 1080;
  const long = Math.round(short * (Math.max(rw, rh) / Math.min(rw, rh)));
  if (rw >= rh) return { w: long, h: short };
  return { w: short, h: long };
}

// Dimensi foto mengikuti bentuk layar pratinjau; sisi pendek mengikuti pilihan resolusi.
export function targetDimsForView(viewW: number, viewH: number, resolution: PhotoResolution): { w: number; h: number } {
  const short = Number(resolution) || 1080;
  const aspect = viewW > 0 && viewH > 0 ? viewW / viewH : 9 / 16;
  if (aspect >= 1) return { w: Math.round(short * aspect), h: short };
  return { w: short, h: Math.round(short / aspect) };
}

export interface CaptureOptions {
  targetW: number;
  targetH: number;
  filter: string;
  mirror: boolean;
  zoom: number;
  viewAspect?: number;
  overlay?: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  quality?: number;
}

export async function renderFrame(video: HTMLVideoElement, opts: CaptureOptions): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = opts.targetW;
  canvas.height = opts.targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D tidak tersedia');
  const vw = video.videoWidth || opts.targetW;
  const vh = video.videoHeight || opts.targetH;
  const [tw, th] = [opts.targetW, opts.targetH];
  const targetAspect = tw / th;
  const sourceAspect = vw / vh;
  let sw = vw;
  let sh = vh;
  const viewAspect = opts.viewAspect && opts.viewAspect > 0 ? opts.viewAspect : 0;
  if (viewAspect) {
    // Pratinjau penuh layar (object-fit: cover). Foto mengambil seluruh area yang terlihat di layar.
    if (sourceAspect > viewAspect) {
      sh = vh;
      sw = vh * viewAspect;
    } else {
      sw = vw;
      sh = vw / viewAspect;
    }
    sw = Math.max(1, Math.round(Math.min(sw, vw)));
    sh = Math.max(1, Math.round(Math.min(sh, vh)));
  } else if (sourceAspect > targetAspect) {
    sh = vh;
    sw = Math.round(vh * targetAspect);
  } else {
    sw = vw;
    sh = Math.round(vw / targetAspect);
  }
  const z = opts.zoom > 1 ? opts.zoom : 1;
  if (z > 1) {
    sw = Math.round(sw / z);
    sh = Math.round(sh / z);
  }
  const sx = Math.round((vw - sw) / 2);
  const sy = Math.round((vh - sh) / 2);
  ctx.filter = opts.filter === 'none' ? 'none' : opts.filter;
  ctx.save();
  if (opts.mirror) {
    ctx.translate(tw, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, tw, th);
  ctx.restore();
  ctx.filter = 'none';
  if (opts.overlay) {
    try { opts.overlay(ctx, tw, th); } catch (e) { console.warn('overlay gagal', e); }
  }
  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement, mime = 'image/jpeg', quality = 0.92): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob gagal'))), mime, quality);
  });
}

export class CameraController extends EventTarget {
  readonly video: HTMLVideoElement;
  stream: MediaStream | null = null;
  facing: Facing = 'environment';
  synthetic = false;
  torchOn = false;
  torchSupported = false;
  nativeZoom = false;
  zoom = 1;
  maxZoom = 2;
  error = '';
  private syntheticCanvas: HTMLCanvasElement | null = null;
  private syntheticTimer: number | null = null;
  private startToken = 0;

  constructor() {
    super();
    this.video = document.createElement('video');
    this.video.autoplay = true;
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.className = 'cam-video';
    (this.video as HTMLVideoElement).setAttribute('playsinline', '');
  }

  get isRunning(): boolean {
    return !!this.stream;
  }

  emit(): void {
    this.dispatchEvent(new CustomEvent('change'));
  }

  async start(facing: Facing = this.facing): Promise<void> {
    this.facing = facing;
    this.error = '';
    this.stopTracksOnly();
    const token = ++this.startToken;
    const getUserMedia = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices)
      ?? (navigator as unknown as { getUserMedia?: (c: MediaStreamConstraints, s: (stream: MediaStream) => void, e: (err: DOMException) => void) => void }).getUserMedia
      ?? (navigator as unknown as { webkitGetUserMedia?: (c: MediaStreamConstraints, s: (stream: MediaStream) => void, e: (err: DOMException) => void) => void }).webkitGetUserMedia;
    if (!getUserMedia) {
      this.error = `Perangkat/peramban tidak mendukung kamera. Protokol: ${location.protocol}. mediaDevices: ${!!navigator.mediaDevices}. getUserMedia: ${!!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)}. Gunakan Chrome/Safari terbaru lewat HTTPS.`;
      this.emit();
      return;
    }
    try {
      const constraints: MediaStreamConstraints = {
        audio: false,
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
      };
      const requestStream = async (c: MediaStreamConstraints): Promise<MediaStream> => {
        return new Promise<MediaStream>((resolve, reject) => {
          const gm = getUserMedia as (...args: unknown[]) => unknown;
          if (navigator.mediaDevices?.getUserMedia) {
            (navigator.mediaDevices.getUserMedia(c) as Promise<MediaStream>).then(resolve).catch(reject);
          } else {
            (gm as (cc: MediaStreamConstraints, s: (stream: MediaStream) => void, e: (err: DOMException) => void) => void)(c, resolve, reject);
          }
        });
      };
      let stream: MediaStream;
      try {
        stream = await requestStream(constraints);
      } catch (e) {
        const err = e as DOMException;
        if (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError' || err?.name === 'NotReadableError') {
          stream = await requestStream({ audio: false, video: { facingMode: { ideal: facing } } });
        } else {
          throw e;
        }
      }
      if (token !== this.startToken) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      this.synthetic = false;
      this.video.srcObject = stream;
      this.video.muted = true;
      try { await this.video.play(); } catch { /* autoplay biasanya ok */ }
      await this.waitForVideo();
      if (token !== this.startToken) return;
      this.inspectCapabilities();
      this.torchOn = false;
      this.emit();
    } catch (e) {
      if (token !== this.startToken) return;
      const err = e as DOMException;
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
        if (location.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(location.hostname)) {
          this.error = 'Kamera memerlukan HTTPS atau localhost. Buka aplikasi lewat HTTPS, atau jalankan di komputer ini.';
        } else {
          this.error = 'Izin kamera ditolak. Aktifkan izin kamera di peramban.';
        }
      } else if (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError') {
        this.error = 'Kamera tidak ditemukan di perangkat ini.';
      } else if (err?.name === 'NotReadableError') {
        this.error = 'Kamera sedang dipakai aplikasi lain.';
      } else {
        this.error = `Kamera gagal dibuka: ${err?.name ?? 'Error'} - ${err?.message ?? 'kesalahan tidak diketahui'}.`;
      }
      this.stream = null;
      this.emit();
    }
  }

  async startSynthetic(): Promise<void> {
    this.stopTracksOnly();
    this.error = '';
    this.synthetic = true;
    this.facing = 'environment';
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 960;
    this.syntheticCanvas = canvas;
    const ctx = canvas.getContext('2d')!;
    const draw = (t: number) => {
      const w = canvas.width; const h = canvas.height;
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#3b82f6');
      g.addColorStop(0.55, '#67e8f9');
      g.addColorStop(1, '#0f766e');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,.85)';
      ctx.beginPath();
      ctx.arc(w * 0.78, h * 0.16, 62, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(15,118,110,.75)';
      const hill = (base: number, amp: number, phase: number) => {
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w; x += 12) {
          const y = base + Math.sin((x + phase) / 120) * amp + Math.sin((x + phase) / 40) * (amp / 3);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fill();
      };
      hill(h * 0.72, 26, t * 0.6);
      hill(h * 0.78, 18, -t * 0.4);
      // awan
      ctx.fillStyle = 'rgba(255,255,255,.55)';
      for (let i = 0; i < 3; i++) {
        const cx = ((t * 0.8 + i * 380) % (w + 200)) - 100;
        const cy = 120 + i * 90;
        ctx.beginPath();
        ctx.ellipse(cx, cy, 60, 28, 0, 0, Math.PI * 2);
        ctx.ellipse(cx + 40, cy - 8, 46, 24, 0, 0, Math.PI * 2);
        ctx.ellipse(cx - 36, cy + 6, 44, 22, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(15,23,42,.55)';
      ctx.fillRect(20, h - 120, w - 40, 100);
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 34px "Segoe UI", system-ui, sans-serif';
      ctx.fillText('KAMERA UJI (TANPA PERANGKAT KAMERA)', 40, h - 70);
      ctx.font = '22px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = 'rgba(248,250,252,.85)';
      ctx.fillText(new Date().toLocaleString('id-ID'), 40, h - 36);
      ctx.fillStyle = 'rgba(251,191,36,.9)';
      ctx.font = 'bold 26px "Segoe UI", system-ui, sans-serif';
      ctx.fillText('FotoTime · mode uji lokal', 40, 48);
    };
    let t = 0;
    draw(t);
    this.syntheticTimer = window.setInterval(() => {
      t += 1;
      draw(t);
    }, 100);
    try {
      const stream = canvas.captureStream(30) as MediaStream;
      this.stream = stream;
      this.video.srcObject = stream;
      try { await this.video.play(); } catch { /* */ }
      await this.waitForVideo();
      this.inspectCapabilities();
      this.emit();
    } catch (e) {
      this.error = 'Mode uji kamera gagal dibuat.';
      this.stream = null;
      this.emit();
    }
  }

  async flip(): Promise<void> {
    if (this.synthetic) {
      // pada mode uji, flip hanya menandai kamera depan
      this.facing = this.facing === 'environment' ? 'user' : 'environment';
      this.emit();
      return;
    }
    this.facing = this.facing === 'environment' ? 'user' : 'environment';
    await this.start(this.facing);
  }

  async setTorch(on: boolean): Promise<void> {
    if (this.synthetic) {
      this.torchOn = on;
      this.emit();
      return;
    }
    const track = this.stream?.getVideoTracks()?.[0];
    if (!track) return;
    try {
      const caps = track.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean } | undefined;
      if (!caps?.torch) {
        this.torchSupported = false;
        this.emit();
        return;
      }
      await track.applyConstraints({ advanced: [{ torch: on }] } as unknown as MediaTrackConstraints);
      this.torchSupported = true;
      this.torchOn = on;
    } catch {
      this.torchSupported = false;
      this.torchOn = false;
    }
    this.emit();
  }

  async setZoom(z: number): Promise<void> {
    const zc = Math.max(1, Math.min(4, z));
    if (!this.synthetic && this.nativeZoom) {
      const track = this.stream?.getVideoTracks()?.[0];
      if (track) {
        try {
          await track.applyConstraints({ advanced: [{ zoom: zc }] } as unknown as MediaTrackConstraints);
          this.zoom = zc;
          this.emit();
          return;
        } catch {
          /* fallback digital */
        }
      }
    }
    this.zoom = zc;
    this.emit();
  }

  async stop(): Promise<void> {
    this.startToken++;
    this.stopTracksOnly();
    this.synthetic = false;
    this.syntheticCanvas = null;
    this.stream = null;
    try { this.video.pause(); } catch { /* */ }
    this.video.srcObject = null;
    this.torchOn = false;
    this.torchSupported = false;
    this.nativeZoom = false;
    this.zoom = 1;
    this.error = '';
    this.emit();
  }

  private stopTracksOnly(): void {
    if (this.syntheticTimer !== null) {
      window.clearInterval(this.syntheticTimer);
      this.syntheticTimer = null;
    }
    if (this.stream) {
      try { this.stream.getTracks().forEach((t) => t.stop()); } catch { /* */ }
    }
  }

  private inspectCapabilities(): void {
    if (this.synthetic) {
      this.torchSupported = false;
      this.nativeZoom = false;
      return;
    }
    const track = this.stream?.getVideoTracks()?.[0];
    if (!track) return;
    try {
      const caps = track.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean; zoom?: { min: number; max: number } } | undefined;
      if (caps?.torch) this.torchSupported = true;
      if (caps?.zoom) {
        this.nativeZoom = true;
        this.maxZoom = caps.zoom.max || 2;
      } else {
        this.nativeZoom = false;
        this.maxZoom = 2;
      }
    } catch {
      this.torchSupported = false;
      this.nativeZoom = false;
    }
  }

  private waitForVideo(): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        if (this.video.videoWidth > 0 && this.video.videoHeight > 0) {
          resolve();
        } else {
          requestAnimationFrame(check);
        }
      };
      check();
      window.setTimeout(() => resolve(), 4000);
    });
  }

  playShutter(): void {
    playShutterSound();
  }
}

export function isVideoRecordingSupported(): boolean {
  return typeof MediaRecorder !== 'undefined' && !!document.createElement('canvas').captureStream;
}

export class VideoRecorder {
  private rec: MediaRecorder | null = null;
  private timer: number | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private chunks: Blob[] = [];
  private startMs = 0;
  private stopped = false;
  private resolveStop: ((r: { blob: Blob; durationMs: number; mime: string; width: number; height: number }) => void) | null = null;
  private rejectStop: ((e: Error) => void) | null = null;
  mime = 'video/webm';
  width = 0;
  height = 0;

  async start(video: HTMLVideoElement, audioStream: MediaStream | null, opts: {
    width: number; height: number; fps?: number;
    getFrame: () => { filter: string; mirror: boolean; zoom: number; overlay: ((c: CanvasRenderingContext2D, w: number, h: number) => void) | null };
  }): Promise<void> {
    this.stopped = false;
    this.chunks = [];
    this.width = opts.width;
    this.height = opts.height;
    const canvas = document.createElement('canvas');
    canvas.width = opts.width; canvas.height = opts.height;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    const stream = (canvas as HTMLCanvasElement & { captureStream: (fps: number) => MediaStream }).captureStream(opts.fps ?? 30);
    if (audioStream) {
      for (const t of audioStream.getAudioTracks()) stream.addTrack(t.clone());
    }
    const mime = VideoRecorder.pickMime();
    this.mime = mime;
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 4_000_000 } : undefined);
    this.rec = rec;
    rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) this.chunks.push(e.data); };
    rec.onstop = () => {
      const blob = new Blob(this.chunks, { type: this.mime });
      const dur = Date.now() - this.startMs;
      this.resolveStop?.({ blob, durationMs: dur, mime: this.mime, width: this.width, height: this.height });
    };
    rec.onerror = () => this.rejectStop?.(new Error('Perekaman video gagal'));
    rec.start(1000);
    this.startMs = Date.now();
    const draw = () => {
      if (this.stopped) return;
      const ctx = this.ctx;
      const v = video;
      if (ctx && v.videoWidth > 0) {
        const frame = opts.getFrame();
        const tw = opts.width; const th = opts.height;
        const vw = v.videoWidth; const vh = v.videoHeight;
        const targetAspect = tw / th;
        const sourceAspect = vw / vh;
        let sw = vw; let sh = vh;
        if (sourceAspect > targetAspect) { sh = vh; sw = Math.round(vh * targetAspect); }
        else { sw = vw; sh = Math.round(vw / targetAspect); }
        const z = frame.zoom > 1 ? frame.zoom : 1;
        if (z > 1) { sw = Math.round(sw / z); sh = Math.round(sh / z); }
        const sx = Math.round((vw - sw) / 2);
        const sy = Math.round((vh - sh) / 2);
        ctx.filter = frame.filter === 'none' ? 'none' : frame.filter;
        ctx.save();
        if (frame.mirror) { ctx.translate(tw, 0); ctx.scale(-1, 1); }
        ctx.drawImage(v, sx, sy, sw, sh, 0, 0, tw, th);
        ctx.restore();
        ctx.filter = 'none';
        if (frame.overlay) {
          try { frame.overlay(ctx, tw, th); } catch { /* */ }
        }
      }
      this.timer = window.requestAnimationFrame(draw);
    };
    draw();
  }

  stop(): Promise<{ blob: Blob; durationMs: number; mime: string; width: number; height: number }> {
    this.stopped = true;
    if (this.timer !== null) {
      cancelAnimationFrame(this.timer);
      this.timer = null;
    }
    const rec = this.rec;
    if (!rec) return Promise.reject(new Error('Perekam tidak aktif'));
    return new Promise((resolve, reject) => {
      this.resolveStop = resolve;
      this.rejectStop = reject;
      try { rec.stop(); } catch (e) { reject(e instanceof Error ? e : new Error('Gagal menghentikan perekaman')); }
    });
  }

  static pickMime(): string {
    const candidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    for (const c of candidates) {
      try {
        if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c)) return c;
      } catch { /* */ }
    }
    return '';
  }
}
