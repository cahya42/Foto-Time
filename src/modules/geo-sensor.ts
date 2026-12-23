import { idbGet, idbPut } from '../core/idb';
import { detectMockLocation } from './verification-hash';
import type { GeoState, WeatherInfo } from '../types';

const TILE_SIZE = 256;
const MAP_ZOOM = 16;
const TILE_CACHE_STORE = 'tiles';

export function weatherText(code: number): string {
  const map: Record<number, string> = {
    0: 'Cerah', 1: 'Umumnya cerah', 2: 'Berawan sebagian', 3: 'Mendung',
    45: 'Berkabut', 48: 'Kabut beku',
    51: 'Gerimis ringan', 53: 'Gerimis', 55: 'Gerimis lebat',
    61: 'Hujan ringan', 63: 'Hujan', 65: 'Hujan lebat',
    71: 'Salju ringan', 73: 'Salju', 75: 'Salju lebat',
    80: 'Hujan lokal ringan', 81: 'Hujan lokal', 82: 'Hujan lokal lebat',
    95: 'Badai petir', 96: 'Badai petir + hujan es', 99: 'Badai petir hebat',
  };
  return map[code] ?? 'Tidak diketahui';
}

const CARDINAL8 = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'];

export function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export interface GeoServiceEvents {
  change: GeoState;
}

interface AddressFields {
  road?: string;
  village?: string;
  district?: string;
  regency?: string;
  state?: string;
  postcode?: string;
  display?: string;
}

export class GeoService extends EventTarget {
  state: GeoState;
  private watchId: number | null = null;
  private prevMock: { lat: number; lon: number; accuracy: number | null; altitude: number | null; repeats: number } | null = null;
  private enrichTimer: number | null = null;
  private lastEnrich: { lat: number; lon: number; time: number } | null = null;
  private orientationHandler: ((e: DeviceOrientationEvent) => void) | null = null;
  private orientationPermissionAsked = false;

  constructor() {
    super();
    this.state = {
      status: 'idle',
      lat: null, lon: null, altitude: null, accuracy: null,
      address: '', addressSource: 'none',
      mockSuspected: false, mockReason: '',
      weather: null, weatherStale: true,
      mapImage: null, mapUpdatedAt: 0,
      updatedAt: 0, error: '',
    };
  }

  async init(): Promise<void> {
    try {
      const cached = await idbGet<GeoState>('kv', 'geo:last');
      if (cached && typeof cached.lat === 'number') {
        this.state = { ...this.state, ...cached, status: 'idle', mapImage: null, error: '' };
      }
    } catch {
      /* cache opsional */
    }
    this.emit();
  }

  start(): void {
    if (!navigator.geolocation) {
      this.state.status = 'unavailable';
      this.state.error = 'Perangkat tidak mendukung geolokasi.';
      this.emit();
      return;
    }
    if (this.watchId !== null) return;
    this.state.status = 'locating';
    this.emit();
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => this.onPosition(pos),
      (err) => this.onPositionError(err),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );
  }

  stop(): void {
    if (this.watchId !== null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
  }

  refresh(): void {
    if (!navigator.geolocation) {
      this.state.status = 'unavailable';
      this.emit();
      return;
    }
    this.state.status = 'locating';
    this.emit();
    navigator.geolocation.getCurrentPosition(
      (pos) => this.onPosition(pos),
      (err) => this.onPositionError(err),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    );
  }

  private onPosition(pos: GeolocationPosition): void {
    const c = pos.coords;
    const prevMock = this.prevMock;
    const result = detectMockLocation({ lat: c.latitude, lon: c.longitude, accuracy: c.accuracy, altitude: c.altitude }, prevMock);
    this.prevMock = { lat: c.latitude, lon: c.longitude, accuracy: c.accuracy, altitude: c.altitude, repeats: result.repeats };

    this.state.lat = c.latitude;
    this.state.lon = c.longitude;
    this.state.accuracy = c.accuracy;
    this.state.altitude = Number.isFinite(c.altitude) ? c.altitude : this.state.altitude;
    this.state.mockSuspected = result.suspected;
    this.state.mockReason = result.reason;
    this.state.status = 'ok';
    this.state.updatedAt = Date.now();
    this.state.error = '';
    this.emit();
    void this.enrich(c.latitude, c.longitude);
    void this.persistLast();
  }

  private onPositionError(err: GeolocationPositionError): void {
    this.state.status = 'error';
    if (err.code === 1) this.state.error = 'Izin lokasi ditolak.';
    else if (err.code === 2) this.state.error = 'Sinyal lokasi tidak tersedia.';
    else this.state.error = 'Waktu pencarian lokasi habis.';
    this.emit();
  }

  async averagePosition(samples = 5): Promise<void> {
    if (!navigator.geolocation) {
      this.state.status = 'unavailable';
      this.state.error = 'Perangkat tidak mendukung geolokasi.';
      this.emit();
      return;
    }
    this.state.status = 'locating';
    this.state.error = '';
    this.emit();
    const readings: GeolocationPosition[] = [];
    for (let i = 0; i < samples; i++) {
      try {
        const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
        });
        readings.push(pos);
      } catch {
        /* abaikan pembacaan yang gagal */
      }
      if (i < samples - 1) await new Promise((r) => window.setTimeout(r, 700));
    }
    if (readings.length === 0) {
      this.state.status = 'error';
      this.state.error = 'Gagal membaca GPS untuk rata-rata.';
      this.emit();
      return;
    }
    const lat = readings.reduce((a, p) => a + p.coords.latitude, 0) / readings.length;
    const lon = readings.reduce((a, p) => a + p.coords.longitude, 0) / readings.length;
    const accuracy = readings.reduce((a, p) => a + p.coords.accuracy, 0) / readings.length;
    const altVals = readings.map((p) => p.coords.altitude).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const altitude = altVals.length ? altVals.reduce((a, b) => a + b, 0) / altVals.length : this.state.altitude;
    const last = readings[readings.length - 1];
    const result = detectMockLocation(
      { lat: last.coords.latitude, lon: last.coords.longitude, accuracy: last.coords.accuracy, altitude: last.coords.altitude },
      this.prevMock
    );
    this.prevMock = { lat: last.coords.latitude, lon: last.coords.longitude, accuracy: last.coords.accuracy, altitude: last.coords.altitude, repeats: result.repeats };
    this.state.lat = lat;
    this.state.lon = lon;
    this.state.accuracy = accuracy;
    if (altitude !== null && Number.isFinite(altitude)) this.state.altitude = altitude;
    this.state.mockSuspected = result.suspected;
    this.state.mockReason = result.reason;
    this.state.status = 'ok';
    this.state.updatedAt = Date.now();
    this.state.error = '';
    this.lastEnrich = null;
    this.emit();
    void this.enrich(lat, lon);
    void this.persistLast();
  }

  setManualPosition(lat: number, lon: number): void {
    this.state.lat = lat;
    this.state.lon = lon;
    this.state.accuracy = 10;
    this.state.mockSuspected = false;
    this.state.mockReason = '';
    this.state.status = 'ok';
    this.state.updatedAt = Date.now();
    this.state.error = '';
    this.lastEnrich = null;
    this.emit();
    void this.enrich(lat, lon);
    void this.persistLast();
  }

  private async enrich(lat: number, lon: number): Promise<void> {
    if (this.enrichTimer) window.clearTimeout(this.enrichTimer);
    this.enrichTimer = window.setTimeout(() => void this.doEnrich(lat, lon), 300);
  }

  private async doEnrich(lat: number, lon: number): Promise<void> {
    const now = Date.now();
    const last = this.lastEnrich;
    const moved = !last || Math.abs(last.lat - lat) > 0.0005 || Math.abs(last.lon - lon) > 0.0005;
    const stale = !last || now - last.time > 10 * 60 * 1000;
    if (!moved && !stale) return;
    this.lastEnrich = { lat, lon, time: now };

    // Reverse geocoding dengan cache
    if (!this.state.address || this.state.addressSource !== 'geocode' || moved) {
      try {
        const key = `geo:addr:v4:${round4(lat)},${round4(lon)}`;
        const cached = await idbGet<string>('kv', key);
        if (cached) {
          this.state.address = cached;
          this.state.addressSource = 'cache';
          this.emit();
        } else {
          const addr = await this.reverseGeocode(lat, lon);
          if (addr) {
            this.state.address = addr;
            this.state.addressSource = 'geocode';
            await idbPut('kv', addr, key);
            this.emit();
          }
        }
      } catch {
        /* offline / gagal: biarkan fallback */
      }
    }

    // Cuaca
    if (moved || this.state.weatherStale || !this.state.weather) {
      try {
        const wx = await this.fetchWeather(lat, lon);
        if (wx) {
          this.state.weather = wx;
          this.state.weatherStale = false;
          this.emit();
        }
      } catch {
        this.state.weatherStale = true;
      }
    }

    // Snapshot peta (cache tiles)
    if (moved || !this.state.mapImage) {
      try {
        const map = await this.renderMapSnapshot(lat, lon, 360, 240);
        this.state.mapImage = map;
        this.state.mapUpdatedAt = Date.now();
        this.emit();
      } catch {
        /* peta opsional */
      }
    }
  }

  private async reverseGeocode(lat: number, lon: number): Promise<string> {
    // 1) Coba Nominatim (OSM) terlebih dahulu dengan zoom=18.
    let nom: any = null;
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=18&accept-language=id&addressdetails=1`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (res.ok) nom = await res.json();
    } catch {
      /* lanjut ke fallback */
    }

    const a = nom?.address ?? {};
    const parts: string[] = [];
    const add = (v?: string) => { if (v && !parts.includes(v)) parts.push(v); };
    add(a.house_number ? `${a.road ?? ''} No. ${a.house_number}`.trim() : a.road);
    add(a.residential);
    add(a.neighbourhood);
    add(a.suburb);
    add(a.village || a.hamlet);
    add(a.city_district || a.district);
    add(a.town || a.city || a.county || a.state_district);
    add(a.state);
    if (a.postcode) add(`Kode Pos ${a.postcode}`);

    let addr = parts.filter(Boolean).join(', ');
    // Jika data terlalu sedikit, gunakan nama lengkap dari Nominatim agar alamat tetap lengkap.
    if (parts.length < 3 && nom?.display_name) {
      addr = String(nom.display_name);
    }
    if (!addr && nom?.display_name) addr = String(nom.display_name);

    // 2) Fallback provider: BigDataCloud (gratis, tanpa key) jika Nominatim kurang lengkap.
    if (parts.length < 3) {
      try {
        const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=id`;
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (res.ok) {
          const j = await res.json();
          const locality = j?.locality || j?.city || '';
          const principal = j?.principalSubdivision || '';
          const country = j?.countryName || '';
          const code = j?.postcode || '';
          const street = j?.street || j?.road || '';
          const bParts: string[] = [];
          const bAdd = (v?: string) => { if (v && !bParts.includes(v)) bParts.push(v); };
          bAdd(street);
          bAdd(locality);
          bAdd(principal);
          bAdd(country);
          if (code) bAdd(`Kode Pos ${code}`);
          const bAddr = bParts.filter(Boolean).join(', ');
          if (bAddr && (parts.length < 3 || bAddr.length > addr.length)) {
            addr = bAddr;
          }
        }
      } catch {
        /* fallback gagal: biarkan alamat sebelumnya */
      }
    }

    // 3) Fallback terakhir: Photon (Komoot) jika masih kurang.
    if (parts.length < 3 && !addr) {
      try {
        const url = `https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&lang=id`;
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (res.ok) {
          const j = await res.json();
          const f = j?.features?.[0]?.properties ?? {};
          const pParts: string[] = [];
          const pAdd = (v?: string) => { if (v && !pParts.includes(v)) pParts.push(v); };
          pAdd(f.street || f.name);
          pAdd(f.district);
          pAdd(f.city);
          pAdd(f.state);
          pAdd(f.postcode ? `Kode Pos ${f.postcode}` : '');
          const pAddr = pParts.filter(Boolean).join(', ');
          if (pAddr) addr = pAddr;
        }
      } catch {
        /* fallback gagal */
      }
    }

    return addr || (nom?.display_name ? String(nom.display_name) : '');
  }

  private async fetchWeather(lat: number, lon: number): Promise<WeatherInfo | null> {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code&timezone=auto`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('weather http');
    const j = await res.json();
    const c = j?.current;
    if (!c) return null;
    return { temp: Number(c.temperature_2m), code: Number(c.weather_code), text: weatherText(Number(c.weather_code)) };
  }

  async getTile(z: number, x: number, y: number): Promise<HTMLImageElement | null> {
    const n = 2 ** z;
    const tx = ((x % n) + n) % n;
    const ty = Math.max(0, Math.min(n - 1, y));
    const key = `${z}/${tx}/${ty}`;
    try {
      const cached = await idbGet<Blob>('tiles', key);
      if (cached) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = URL.createObjectURL(cached);
        await img.decode();
        return img;
      }
    } catch { /* */ }
    try {
      const url = `https://tile.openstreetmap.org/${z}/${tx}/${ty}.png`;
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error('tile http');
      const blob = await res.blob();
      await idbPut('tiles', blob, key);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = URL.createObjectURL(blob);
      await img.decode();
      return img;
    } catch {
      return null;
    }
  }

  private async renderMapSnapshot(lat: number, lon: number, w: number, h: number): Promise<HTMLCanvasElement> {
    const canvas = document.createElement('canvas');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no ctx');
    ctx.scale(dpr, dpr);
    const cw = w; const ch = h;
    const n = 2 ** MAP_ZOOM;
    const world = TILE_SIZE * n;
    const latRad = (lat * Math.PI) / 180;
    const cx = ((lon + 180) / 360) * world;
    const cy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * world;
    const left = cx - cw / 2;
    const top = cy - ch / 2;
    const tx0 = Math.floor(left / TILE_SIZE);
    const ty0 = Math.floor(top / TILE_SIZE);
    const tx1 = Math.floor((left + cw) / TILE_SIZE);
    const ty1 = Math.floor((top + ch) / TILE_SIZE);
    ctx.fillStyle = '#1f2937';
    ctx.fillRect(0, 0, cw, ch);
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        if (ty < 0 || ty >= n) continue;
        const img = await this.getTile(MAP_ZOOM, tx, ty);
        const dx = tx * TILE_SIZE - left;
        const dy = ty * TILE_SIZE - top;
        if (img) {
          ctx.drawImage(img, dx, dy, TILE_SIZE, TILE_SIZE);
        } else {
          ctx.fillStyle = '#334155';
          ctx.fillRect(dx, dy, TILE_SIZE, TILE_SIZE);
          ctx.strokeStyle = 'rgba(255,255,255,.08)';
          ctx.strokeRect(dx, dy, TILE_SIZE, TILE_SIZE);
        }
      }
    }
    // pin tengah
    const pcx = cw / 2; const pcy = ch / 2;
    ctx.strokeStyle = 'rgba(251,191,36,.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pcx, 0); ctx.lineTo(pcx, ch);
    ctx.moveTo(0, pcy); ctx.lineTo(cw, pcy);
    ctx.stroke();
    ctx.fillStyle = 'rgba(15,23,42,.7)';
    ctx.beginPath();
    ctx.arc(pcx, pcy, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(pcx, pcy, 11, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.arc(pcx, pcy, 4, 0, Math.PI * 2);
    ctx.fill();
    // attribution
    ctx.font = '10px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,.7)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('© OpenStreetMap contributors', 6, ch - 4);
    return canvas;
  }

  enableOrientation(): void {
    // Kompas dihapus dari aplikasi.
  }

  private async persistLast(): Promise<void> {
    try {
      const { mapImage: _m, ...rest } = this.state;
      await idbPut('kv', rest, 'geo:last');
    } catch { /* */ }
  }

  emit(): void {
    this.dispatchEvent(new CustomEvent('change', { detail: this.state }));
  }

  async prefetchOffline(lat = this.state.lat, lon = this.state.lon): Promise<{ tiles: number }> {
    if (lat === null || lon === null) return { tiles: 0 };
    const zooms = [14, 15, 16, 17];
    let tiles = 0;
    for (const z of zooms) {
      const n = 2 ** z;
      const world = 256 * n;
      const latRad = (lat * Math.PI) / 180;
      const cx = ((lon + 180) / 360) * world;
      const cy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * world;
      const tx = Math.floor(cx / 256);
      const ty = Math.floor(cy / 256);
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          const ok = await this.getTile(z, tx + dx, ty + dy);
          if (ok) tiles++;
        }
      }
    }
    // cache address/weather by enrichment
    try { await this.doEnrich(lat, lon); } catch { /* */ }
    return { tiles };
  }

  snapshot(): GeoState {
    return { ...this.state, mapImage: this.state.mapImage };
  }
}
