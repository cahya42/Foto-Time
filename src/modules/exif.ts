/**
 * Menyisipkan tag keaslian (EXIF) ke berkas JPEG yang disimpan ke galeri HP:
 * kode foto, SHA-256, waktu, GPS, arah kompas, operator, template, dan status verifikasi.
 */

export interface AuthExifInfo {
  code: string;
  /** SHA-256 JPEG mentah (tanpa segmen EXIF ini). Dipakai untuk verifikasi mandiri file. */
  imageSha256?: string;
  /** Metadata kanonik foto untuk verifikasi hash gabungan. */
  meta?: import('./verification-hash').VerificationMeta;
  createdAt: Date;
  sha256: string;
  originalSha256?: string;
  templateName: string;
  operatorName?: string;
  deviceId?: string;
  lat: number | null;
  lon: number | null;
  altitude: number | null;
  accuracy: number | null;
  heading: number | null;
  address?: string;
  syncMarker?: string;
  mockSuspected?: boolean;
  verified?: boolean;
  variant: 'ber-watermark' | 'asli';
}

const TYPE_BYTE = 1;
const TYPE_ASCII = 2;
const TYPE_LONG = 4;
const TYPE_RATIONAL = 5;
const TYPE_UNDEFINED = 7;

interface Entry {
  tag: number;
  type: number;
  count: number;
  data: Uint8Array;
}

const encoder = new TextEncoder();

function pad2(n: number): string { return String(n).padStart(2, '0'); }

function asciiBytes(s: string): Uint8Array {
  const clean = s.replace(/[^\x20-\x7E]/g, '?');
  const b = encoder.encode(clean);
  const out = new Uint8Array(b.length + 1);
  out.set(b);
  return out;
}

function asciiEntry(tag: number, text: string): Entry {
  const d = asciiBytes(text);
  return { tag, type: TYPE_ASCII, count: d.length, data: d };
}

function byteEntry(tag: number, vals: number[]): Entry {
  return { tag, type: TYPE_BYTE, count: vals.length, data: new Uint8Array(vals) };
}

function longEntry(tag: number, vals: number[]): Entry {
  const d = new Uint8Array(vals.length * 4);
  const dv = new DataView(d.buffer);
  vals.forEach((v, i) => dv.setUint32(i * 4, v >>> 0, true));
  return { tag, type: TYPE_LONG, count: vals.length, data: d };
}

function rationalEntry(tag: number, pairs: Array<[number, number]>): Entry {
  const d = new Uint8Array(pairs.length * 8);
  const dv = new DataView(d.buffer);
  pairs.forEach(([n, den], i) => {
    dv.setUint32(i * 8, Math.max(0, Math.round(n)) >>> 0, true);
    dv.setUint32(i * 8 + 4, Math.max(1, Math.round(den)) >>> 0, true);
  });
  return { tag, type: TYPE_RATIONAL, count: pairs.length, data: d };
}

function undefinedEntry(tag: number, data: Uint8Array): Entry {
  return { tag, type: TYPE_UNDEFINED, count: data.length, data };
}

function exifDateTime(d: Date): string {
  return `${d.getFullYear()}:${pad2(d.getMonth() + 1)}:${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function tzOffset(d: Date): string {
  const mins = -d.getTimezoneOffset();
  const sign = mins >= 0 ? '+' : '-';
  const a = Math.abs(mins);
  return `${sign}${pad2(Math.floor(a / 60))}:${pad2(a % 60)}`;
}

function coordRationals(v: number): Array<[number, number]> {
  const a = Math.abs(v);
  const deg = Math.floor(a);
  const mf = (a - deg) * 60;
  const min = Math.floor(mf);
  const sec = Math.round((mf - min) * 60 * 10000) / 10000;
  return [[deg, 1], [min, 1], [Math.round(sec * 10000), 10000]];
}

function cardinal(deg: number): string {
  const dirs = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

function extraLength(entries: Entry[]): number {
  let total = 0;
  for (const e of entries) {
    if (e.data.length > 4) total += e.data.length + (e.data.length & 1);
  }
  return total;
}

function buildIfd(entries: Entry[], extraOffset: number): { main: Uint8Array; extra: Uint8Array } {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  const main = new Uint8Array(2 + sorted.length * 12 + 4);
  const dv = new DataView(main.buffer);
  dv.setUint16(0, sorted.length, true);
  const extraLen = extraLength(sorted);
  const extra = new Uint8Array(extraLen);
  let cursor = 0;
  sorted.forEach((e, i) => {
    const p = 2 + i * 12;
    dv.setUint16(p, e.tag, true);
    dv.setUint16(p + 2, e.type, true);
    dv.setUint32(p + 4, e.count, true);
    if (e.data.length <= 4) {
      main.set(e.data, p + 8);
    } else {
      dv.setUint32(p + 8, extraOffset + cursor, true);
      extra.set(e.data, cursor);
      cursor += e.data.length + (e.data.length & 1);
    }
  });
  dv.setUint32(main.length - 4, 0, true);
  return { main, extra };
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function buildAuthExifSegment(info: AuthExifInfo): Uint8Array {
  const d = info.createdAt;
  const local = exifDateTime(d);
  const tz = tzOffset(d);
  const hasHeading = info.heading !== null && Number.isFinite(info.heading);
  const hdg = hasHeading ? (((info.heading as number) % 360) + 360) % 360 : 0;
  const hasGeo = info.lat !== null && info.lon !== null && Number.isFinite(info.lat) && Number.isFinite(info.lon);
  const lat = hasGeo ? (info.lat as number) : 0;
  const lon = hasGeo ? (info.lon as number) : 0;

  const summary = [
    'FotoTime authenticity tag',
    `kode=${info.code}`,
    `variasi=${info.variant}`,
    `SHA-256=${info.sha256}`,
    info.originalSha256 ? `SHA-256-asli=${info.originalSha256}` : '',
    `waktu=${d.toISOString()}`,
    hasGeo ? `GPS=${lat.toFixed(6)},${lon.toFixed(6)}` : '',
    hasHeading ? `kompas=${cardinal(hdg)} ${Math.round(hdg)} derajat` : '',
  ].filter(Boolean).join(' | ');

  const payload = JSON.stringify({
    app: 'FotoTime',
    tag: 'KEASLIAN-FOTO',
    versi: 1,
    kode: info.code,
    variasi: info.variant,
    waktu: d.toISOString(),
    sha256: info.sha256,
    sha256Asli: info.originalSha256 || null,
    sha256Gambar: info.imageSha256 || null,
    meta: info.meta || null,
    template: info.templateName,
    operator: info.operatorName || null,
    perangkat: info.deviceId || null,
    terverifikasi: !!info.verified,
    mockSuspected: !!info.mockSuspected,
    syncMarker: info.syncMarker || null,
    alamat: info.address || null,
    gps: hasGeo ? {
      lat, lon,
      alt: info.altitude,
      akurasi: info.accuracy,
    } : null,
    kompas: hasHeading ? { derajat: Math.round(hdg * 100) / 100, arah: cardinal(hdg) } : null,
  });

  const userCommentPayload = asciiBytes(payload);
  const userComment = new Uint8Array(8 + userCommentPayload.length);
  const prefix = encoder.encode('ASCII\0\0\0');
  userComment.set(prefix, 0);
  userComment.set(userCommentPayload, 8);
  const proc = encoder.encode('ASCII\0\0\0GPS');

  const ifd0Base: Entry[] = [
    asciiEntry(0x010E, summary),
    asciiEntry(0x010F, 'FotoTime'),
    asciiEntry(0x0110, 'FotoTime'),
    asciiEntry(0x0131, 'FotoTime 1.2'),
    asciiEntry(0x0132, local),
    asciiEntry(0x013B, info.operatorName?.trim() || info.deviceId || 'FotoTime'),
  ];

  const exifEntries: Entry[] = [
    undefinedEntry(0x9000, new Uint8Array([0x30, 0x32, 0x33, 0x32])),
    asciiEntry(0x9003, local),
    asciiEntry(0x9004, local),
    asciiEntry(0x9010, tz),
    asciiEntry(0x9011, tz),
    undefinedEntry(0x9286, userComment),
    asciiEntry(0xA420, info.code),
  ];

  const gpsEntries: Entry[] = [];
  if (hasGeo) {
    gpsEntries.push(
      byteEntry(0x0000, [2, 3, 0, 0]),
      asciiEntry(0x0001, lat >= 0 ? 'N' : 'S'),
      rationalEntry(0x0002, coordRationals(lat)),
      asciiEntry(0x0003, lon >= 0 ? 'E' : 'W'),
      rationalEntry(0x0004, coordRationals(lon)),
      asciiEntry(0x0012, 'WGS-84'),
      asciiEntry(0x001D, `${d.getUTCFullYear()}:${pad2(d.getUTCMonth() + 1)}:${pad2(d.getUTCDate())}`),
      rationalEntry(0x0007, [
        [d.getUTCHours(), 1],
        [d.getUTCMinutes(), 1],
        [Math.round(d.getUTCSeconds() * 1000), 1000],
      ]),
    );
    if (info.altitude !== null && Number.isFinite(info.altitude)) {
      gpsEntries.push(
        byteEntry(0x0005, [info.altitude < 0 ? 1 : 0]),
        rationalEntry(0x0006, [[Math.round(Math.abs(info.altitude) * 100), 100]]),
      );
    }
    if (hasHeading) {
      gpsEntries.push(
        asciiEntry(0x0016, 'T'),
        rationalEntry(0x0017, [[Math.round(hdg * 100), 100]]),
      );
    }
    if (info.accuracy !== null && Number.isFinite(info.accuracy)) {
      gpsEntries.push(rationalEntry(0x001F, [[Math.round(info.accuracy * 100), 100]]));
    }
    gpsEntries.push(undefinedEntry(0x001B, proc));
  }

  // Hitung offset semua IFD lebih dulu.
  const ifd0Size = 2 + (ifd0Base.length + (hasGeo ? 2 : 1)) * 12 + 4;
  const exifSize = 2 + exifEntries.length * 12 + 4;
  const gpsSize = hasGeo ? 2 + gpsEntries.length * 12 + 4 : 0;

  const extra0Len = extraLength(ifd0Base);
  const ifd0Offset = 8;
  const extra0Offset = ifd0Offset + ifd0Size;
  const exifOffset = extra0Offset + extra0Len;
  const extraExifOffset = exifOffset + exifSize;
  const gpsOffset = extraExifOffset + extraLength(exifEntries);
  const extraGpsOffset = gpsOffset + gpsSize;

  const ifd0Entries: Entry[] = [...ifd0Base, longEntry(0x8769, [exifOffset])];
  if (hasGeo) ifd0Entries.push(longEntry(0x8825, [gpsOffset]));

  const ifd0 = buildIfd(ifd0Entries, extra0Offset);
  const exif = buildIfd(exifEntries, extraExifOffset);
  const gps = hasGeo ? buildIfd(gpsEntries, extraGpsOffset) : null;

  const header = new Uint8Array(8);
  header[0] = 0x49; header[1] = 0x49; // "II" little-endian
  const hv = new DataView(header.buffer);
  hv.setUint16(2, 0x2A, true);
  hv.setUint32(4, 8, true);

  const parts: Uint8Array[] = [header, ifd0.main, ifd0.extra, exif.main, exif.extra];
  if (gps) parts.push(gps.main, gps.extra);
  const tiff = concatBytes(parts);

  const segLen = 2 + 6 + tiff.length;
  const app1 = new Uint8Array(2 + segLen);
  app1[0] = 0xFF;
  app1[1] = 0xE1;
  app1[2] = (segLen >> 8) & 0xFF;
  app1[3] = segLen & 0xFF;
  app1.set(encoder.encode('Exif'), 4);
  app1[8] = 0;
  app1[9] = 0;
  app1.set(tiff, 10);
  return app1;
}

/** Sisipkan segmen APP1/EXIF ke JPEG. Mengembalikan blob baru. */
export async function addAuthExif(blob: Blob, info: AuthExifInfo): Promise<Blob> {
  try {
    const src = new Uint8Array(await blob.arrayBuffer());
    if (src.length < 4 || src[0] !== 0xFF || src[1] !== 0xD8) return blob;
    let pos = 2;
    // Lewati segmen APPn yang sudah ada (APP0/APP1/...APP15).
    while (pos + 4 <= src.length && src[pos] === 0xFF && src[pos + 1] >= 0xE0 && src[pos + 1] <= 0xEF) {
      const len = (src[pos + 2] << 8) | src[pos + 3];
      if (len < 2) break;
      pos += 2 + len;
    }
    const app1 = buildAuthExifSegment(info);
    const out = new Uint8Array(src.length + app1.length);
    out.set(src.subarray(0, pos), 0);
    out.set(app1, pos);
    out.set(src.subarray(pos), pos + app1.length);
    return new Blob([out], { type: 'image/jpeg' });
  } catch (e) {
    console.warn('Gagal menambah tag keaslian EXIF', e);
    return blob;
  }
}
