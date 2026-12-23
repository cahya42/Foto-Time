import type { PhotoRecord } from '../types';
import type { VerificationMeta } from './verification-hash';
import {
  sha256Hex,
  computePhotoHashFromImageHash,
  buildVerificationMeta,
  photoRecordToVerificationMeta,
} from './verification-hash';

/** Tag keaslian FotoTime yang ditulis di segmen APP1/EXIF file JPEG. */
export interface AuthTagPayload {
  app: string;
  tag: string;
  versi: number;
  kode: string;
  variasi: string;
  waktu: string;
  sha256: string;
  sha256Asli?: string | null;
  sha256Gambar?: string | null;
  template?: string;
  operator?: string | null;
  perangkat?: string | null;
  terverifikasi?: boolean;
  mockSuspected?: boolean;
  syncMarker?: string | null;
  alamat?: string | null;
  gps?: { lat: number; lon: number; alt: number | null; akurasi: number | null } | null;
  kompas?: { derajat: number; arah: string } | null;
  meta?: VerificationMeta | null;
}

export type VerifyStatus = 'asli' | 'diubah' | 'tanpa-tag' | 'tag-lama' | 'error';

export interface VerifyResult {
  status: VerifyStatus;
  message: string;
  detail: string[];
  fileName?: string;
  checkedAt: number;
  payload?: AuthTagPayload;
  imageHash?: string;
}

interface AuthSegment {
  start: number;
  end: number;
  payload: AuthTagPayload;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function extractJson(segBytes: Uint8Array): AuthTagPayload | null {
  const text = decodeLatin1(segBytes);
  const marker = '{"app":"FotoTime","tag":"KEASLIAN-FOTO"';
  const start = text.indexOf(marker);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as AuthTagPayload;
  } catch {
    return null;
  }
}

/** Cari segmen APP1/EXIF milik FotoTime di antara segmen JPEG sebelum data gambar. */
function findAuthSegment(bytes: Uint8Array): AuthSegment | null {
  if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
  let pos = 2;
  while (pos + 4 <= bytes.length && bytes[pos] === 0xFF) {
    const marker = bytes[pos + 1];
    if (marker === 0xDA || marker === 0xD9) break;
    if (marker === 0x00 || (marker >= 0xD0 && marker <= 0xD7)) { pos += 2; continue; }
    const len = (bytes[pos + 2] << 8) | bytes[pos + 3];
    if (len < 2) break;
    const segEnd = pos + 2 + len;
    if (segEnd > bytes.length) break;
    if (marker === 0xE1) {
      const isExif = bytes[pos + 4] === 0x45 && bytes[pos + 5] === 0x78 && bytes[pos + 6] === 0x69 && bytes[pos + 7] === 0x66;
      if (isExif) {
        const payload = extractJson(bytes.subarray(pos + 10, segEnd));
        if (payload) return { start: pos, end: segEnd, payload };
      }
    }
    pos = segEnd;
  }
  return null;
}

function stripSegment(bytes: Uint8Array, seg: AuthSegment): Uint8Array {
  const out = new Uint8Array(bytes.length - (seg.end - seg.start));
  out.set(bytes.subarray(0, seg.start), 0);
  out.set(bytes.subarray(seg.end), seg.start);
  return out;
}

function withComma(n: number): string {
  return Number.isFinite(n) ? n.toFixed(6) : '—';
}

function baseDetail(p: AuthTagPayload): string[] {
  const lines: string[] = [];
  lines.push(`Kode: ${p.kode}`);
  lines.push(`Variasi: ${p.variasi === 'asli' ? 'Asli (tanpa template)' : 'Ber-watermark'}`);
  const t = new Date(p.waktu);
  lines.push(`Waktu: ${Number.isNaN(t.getTime()) ? p.waktu : t.toLocaleString('id-ID')}`);
  if (p.template) lines.push(`Template: ${p.template}`);
  if (p.operator) lines.push(`Operator: ${p.operator}`);
  if (p.terverifikasi) lines.push('Stempel verifikasi: aktif');
  if (p.mockSuspected) lines.push('Peringatan: lokasi mock terdeteksi');
  if (p.gps) {
    lines.push(`GPS: ${withComma(p.gps.lat)}, ${withComma(p.gps.lon)}${p.gps.akurasi !== null ? ` (±${Math.round(p.gps.akurasi)} m)` : ''}`);
  }
  if (p.kompas) lines.push(`Kompas: ${p.kompas.arah} ${Math.round(p.kompas.derajat)}°`);
  if (p.alamat) lines.push(`Alamat: ${p.alamat}`);
  if (p.syncMarker) lines.push(`Penanda: ${p.syncMarker}`);
  if (p.sha256) lines.push(`SHA-256: ${p.sha256}`);
  return lines;
}

/** Verifikasi file JPEG yang dipilih pengguna (misalnya dari galeri HP). */
export async function verifyJpegFile(file: File): Promise<VerifyResult> {
  const checkedAt = Date.now();
  const fileName = file.name;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) {
      return { status: 'tanpa-tag', message: 'File bukan JPEG.', detail: [], fileName, checkedAt };
    }
    const seg = findAuthSegment(bytes);
    if (!seg) {
      return {
        status: 'tanpa-tag',
        message: 'Foto ini tidak berisi tag keaslian FotoTime.',
        detail: ['Hanya foto yang disimpan FotoTime ke galeri HP yang memiliki tag ini.'],
        fileName,
        checkedAt,
      };
    }
    const p = seg.payload;
    const stripped = stripSegment(bytes, seg);
    const imageHash = await sha256Hex(stripped);
    const detail = baseDetail(p);

    if (p.sha256Gambar) {
      if (p.variasi === 'asli') {
        const cocok = imageHash === p.sha256Gambar && (!p.sha256Asli || imageHash === p.sha256Asli);
        detail.push(`Hash gambar: ${imageHash}`);
        return {
          status: cocok ? 'asli' : 'diubah',
          message: cocok
            ? 'Asli. Isi foto asli cocok dengan tag keaslian FotoTime.'
            : 'Tidak cocok. Isi foto berbeda dari tag keaslian.',
          detail, fileName, checkedAt, payload: p, imageHash,
        };
      }
      const gambarCocok = imageHash === p.sha256Gambar;
      detail.push(`Hash gambar: ${imageHash}`);
      if (!gambarCocok) {
        return {
          status: 'diubah',
          message: 'Diubah. Isi gambar tidak cocok dengan tag keaslian.',
          detail, fileName, checkedAt, payload: p, imageHash,
        };
      }
      if (p.meta) {
        const ulang = await computePhotoHashFromImageHash(imageHash, p.meta);
        const cocok = ulang === p.sha256;
        return {
          status: cocok ? 'asli' : 'diubah',
          message: cocok
            ? 'Asli. Gambar dan data foto cocok dengan tag keaslian FotoTime.'
            : 'Diubah. Data foto tidak cocok dengan hash di tag keaslian.',
          detail, fileName, checkedAt, payload: p, imageHash,
        };
      }
      return {
        status: 'asli',
        message: 'Asli. Isi gambar cocok dengan hash gambar di tag keaslian.',
        detail, fileName, checkedAt, payload: p, imageHash,
      };
    }

    // Foto dari versi lama: hanya ada hash gabungan. Coba cocokkan tanpa catatan.
    const createdAt = new Date(p.waktu).getTime();
    const legacyMeta = buildVerificationMeta({
      code: p.kode,
      createdAt: Number.isFinite(createdAt) ? createdAt : 0,
      lat: p.gps ? p.gps.lat : null,
      lon: p.gps ? p.gps.lon : null,
      accuracy: p.gps ? p.gps.akurasi : null,
      altitude: p.gps ? p.gps.alt : null,
      address: p.alamat ?? '',
      syncMarker: p.syncMarker ?? '',
      mockSuspected: !!p.mockSuspected,
      mockReason: '',
      templateName: p.template ?? '',
      note: '',
    });
    const ulang = await computePhotoHashFromImageHash(imageHash, legacyMeta);
    detail.push(`Hash gambar: ${imageHash}`);
    if (ulang === p.sha256) {
      return {
        status: 'asli',
        message: 'Asli. Gambar cocok dengan tag keaslian versi lama.',
        detail, fileName, checkedAt, payload: p, imageHash,
      };
    }
    detail.push('Tag ini dibuat versi FotoTime lama, tanpa hash gambar terpisah dan tanpa salinan catatan.');
    return {
      status: 'tag-lama',
      message: 'Tidak dapat dipastikan. Tag versi lama tidak menyimpan data lengkap untuk verifikasi.',
      detail, fileName, checkedAt, payload: p, imageHash,
    };
  } catch (e) {
    return { status: 'error', message: `Gagal memeriksa file: ${(e as Error).message}`, detail: [], fileName, checkedAt };
  }
}

/** Verifikasi foto yang tersimpan di aplikasi (IndexedDB/OPFS) terhadap hash rekamannya. */
export async function verifyRecordBlob(rec: PhotoRecord, blob: Blob): Promise<boolean> {
  const meta = photoRecordToVerificationMeta(rec);
  const imgHash = await sha256Hex(blob);
  const ulang = await computePhotoHashFromImageHash(imgHash, meta);
  return ulang === rec.hash;
}
