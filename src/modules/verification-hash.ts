import type { PhotoRecord } from '../types';

/** Stempel verifikasi lokal: SHA-256, kode foto unik, metadata, dan heuristik mock location. */

export async function sha256Hex(data: Blob | ArrayBuffer | Uint8Array | string): Promise<string> {
  let buf: ArrayBuffer;
  if (typeof data === 'string') buf = new TextEncoder().encode(data).buffer as ArrayBuffer;
  else if (data instanceof Blob) buf = await data.arrayBuffer();
  else if (data instanceof Uint8Array) buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  else buf = data;
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function makeId(len = 10): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}

function pad(n: number, l = 2): string {
  return String(n).padStart(l, '0');
}

/** Kode foto: FT-YYYYMMDD-HHMMSS-XXXX */
export function makePhotoCode(date: Date, suffix?: string): string {
  const d = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
  const t = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  const s = suffix ?? makeId(4).toUpperCase();
  return `FT-${d}-${t}-${s}`;
}

export function makeSyncMarker(date = new Date()): string {
  return `LCL-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${makeId(4).toUpperCase()}`;
}

export interface VerificationMeta {
  code: string;
  createdAt: number;
  isoTime: string;
  lat: number | null;
  lon: number | null;
  accuracy: number | null;
  altitude: number | null;
  address: string;
  syncMarker: string;
  mockSuspected: boolean;
  mockReason: string;
  templateName: string;
  note: string;
  app: string;
  version: number;
}

export function buildVerificationMeta(input: Omit<VerificationMeta, 'app' | 'version' | 'isoTime'>): VerificationMeta {
  return { ...input, isoTime: new Date(input.createdAt).toISOString(), app: 'FotoTime', version: 1 };
}

/** Hash gabungan dari hash gambar yang sudah dihitung + metadata kanonik. */
export async function computePhotoHashFromImageHash(imgHash: string, meta: VerificationMeta): Promise<string> {
  return sha256Hex(JSON.stringify({ img: imgHash, meta }));
}

/** Hash gabungan: byte gambar + metadata kanonik. Mengubah satu bit gambar mengubah hash. */
export async function computePhotoHash(blob: Blob, meta: VerificationMeta): Promise<string> {
  const imgHash = await sha256Hex(blob);
  return computePhotoHashFromImageHash(imgHash, meta);
}

export function metaToBase64(meta: VerificationMeta): string {
  const json = JSON.stringify(meta);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export interface MockInput {
  lat: number;
  lon: number;
  accuracy: number | null;
  altitude: number | null;
}

export interface MockResult {
  suspected: boolean;
  reason: string;
}

/**
 * Browser tidak membuka flag isFromMockProvider. Jadi dipakai heuristik:
 * - akurasi 0 / di bawah 1 m (terlalu sempurna untuk GPS nyata)
 * - koordinat + akurasi identik berulang >= 3 kali berturut-turut
 * - merge dengan flag manual dari pengujian (jika ada).
 */
export function detectMockLocation(cur: MockInput, prev: (MockInput & { repeats: number }) | null): MockResult & { repeats: number } {
  let repeats = 1;
  const reasons: string[] = [];
  if (cur.accuracy !== null && cur.accuracy < 1) reasons.push('akurasi terlalu sempurna (<1 m)');
  if (prev && prev.lat === cur.lat && prev.lon === cur.lon && prev.accuracy === cur.accuracy) {
    repeats = prev.repeats + 1;
    if (repeats >= 3) reasons.push('koordinat tidak berubah berulang');
  }
  return { suspected: reasons.length > 0, reason: reasons.join('; '), repeats };
}
export function photoRecordToVerificationMeta(rec: PhotoRecord): VerificationMeta {
  return buildVerificationMeta({
    code: rec.code,
    createdAt: rec.createdAt,
    lat: rec.lat,
    lon: rec.lon,
    accuracy: rec.accuracy,
    altitude: rec.altitude,
    address: rec.address,
    syncMarker: rec.syncMarker,
    mockSuspected: rec.mockSuspected,
    mockReason: rec.mockReason,
    templateName: rec.templateName,
    note: rec.note,
  });
}
