import { Capacitor, registerPlugin } from '@capacitor/core';

export type CompassAccuracy = 'high' | 'medium' | 'low' | 'unreliable' | 'unknown';

export interface CompassState {
  heading: number;
  accuracy: CompassAccuracy;
  source: 'android' | 'web';
}

interface CompassNative {
  start(): Promise<void>;
  stop(): Promise<void>;
  setLocation(options: { lat: number; lon: number; altitude?: number }): Promise<void>;
}

const NativeCompass = registerPlugin<CompassNative>('Compass');

type Listener = (state: CompassState) => void;

function normalizeAccuracy(v: unknown): CompassAccuracy {
  if (v === 'high' || v === 'medium' || v === 'low' || v === 'unreliable') return v;
  return 'unknown';
}

class CompassService {
  private listeners = new Set<Listener>();
  private state: CompassState = { heading: 0, accuracy: 'unknown', source: 'web' };
  private started = false;
  private nativeListener: { remove: () => Promise<void> } | null = null;
  private webHandler: ((e: DeviceOrientationEvent) => void) | null = null;
  private lastLoc: { lat: number; lon: number; altitude?: number } | null = null;

  snapshot(): CompassState {
    return { ...this.state };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.snapshot());
    void this.start();
    return () => { this.listeners.delete(fn); };
  }

  private emit(): void {
    const s = this.snapshot();
    for (const fn of this.listeners) fn(s);
  }

  updateLocation(lat: number | null, lon: number | null, altitude?: number | null): void {
    if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    this.lastLoc = { lat, lon, altitude: altitude ?? undefined };
    if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
      void NativeCompass.setLocation(this.lastLoc).catch(() => undefined);
    }
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
      try {
        const addListener = (NativeCompass as unknown as {
          addListener: (event: string, cb: (data: { heading?: number; accuracy?: string }) => void) => Promise<{ remove: () => Promise<void> }>;
        }).addListener;
        this.nativeListener = await addListener.call(NativeCompass, 'heading', (ev) => {
          const h = typeof ev.heading === 'number' ? ev.heading : 0;
          this.state = { heading: (h + 360) % 360, accuracy: normalizeAccuracy(ev.accuracy), source: 'android' };
          this.emit();
        });
        if (this.lastLoc) await NativeCompass.setLocation(this.lastLoc).catch(() => undefined);
        await NativeCompass.start();
        return;
      } catch (e) {
        console.warn('Kompas Android gagal, pakai sensor web', e);
      }
    }
    // Fallback web/PWA: sensor orientasi peramban.
    this.webHandler = (e: DeviceOrientationEvent) => {
      const wk = (e as DeviceOrientationEvent & { webkitCompassHeading?: number }).webkitCompassHeading;
      let heading: number | null = null;
      if (typeof wk === 'number') heading = wk;
      else if (typeof e.alpha === 'number') heading = (360 - e.alpha) % 360;
      if (heading === null) return;
      this.state = { heading: (heading + 360) % 360, accuracy: e.absolute ? 'medium' : 'low', source: 'web' };
      this.emit();
    };
    window.addEventListener('deviceorientationabsolute' as keyof WindowEventMap, this.webHandler as EventListener);
    window.addEventListener('deviceorientation', this.webHandler as EventListener);
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    if (this.nativeListener) {
      try { await NativeCompass.stop(); } catch { /* */ }
      try { await this.nativeListener.remove(); } catch { /* */ }
      this.nativeListener = null;
    }
    if (this.webHandler) {
      window.removeEventListener('deviceorientationabsolute' as keyof WindowEventMap, this.webHandler as EventListener);
      window.removeEventListener('deviceorientation', this.webHandler as EventListener);
      this.webHandler = null;
    }
  }
}

export const compass = new CompassService();
