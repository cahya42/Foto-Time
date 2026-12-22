import { store } from '../context';
import { dateKey, formatDateKeyShort, downloadBlob } from '../core/dom';
import type { PhotoRecord, AttendanceRecord } from '../types';

export interface ReportGroup {
  dateKey: string;
  dateLabel: string;
  locations: { key: string; label: string; photos: PhotoRecord[] }[];
}

export function groupPhotos(photos: PhotoRecord[]): ReportGroup[] {
  const byDate = new Map<string, Map<string, PhotoRecord[]>>();
  for (const p of photos) {
    const dk = dateKey(p.createdAt);
    const locKey = p.address?.trim() || (p.lat !== null && p.lon !== null ? `${p.lat.toFixed(3)},${p.lon.toFixed(3)}` : 'Lokasi tidak diketahui');
    if (!byDate.has(dk)) byDate.set(dk, new Map());
    const locs = byDate.get(dk)!;
    if (!locs.has(locKey)) locs.set(locKey, []);
    locs.get(locKey)!.push(p);
  }
  const out: ReportGroup[] = [];
  for (const [dk, locs] of byDate.entries()) {
    const locations = [...locs.entries()].map(([key, photos]) => ({
      key,
      label: key,
      photos: photos.sort((a, b) => b.createdAt - a.createdAt),
    }));
    out.push({ dateKey: dk, dateLabel: formatDateKeyShort(dk), locations });
  }
  out.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  return out;
}

function csvEscape(v: unknown): string {
  const s = String(v ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function photosToCSV(photos: PhotoRecord[]): string {
  const header = ['Kode', 'Waktu', 'Tanggal', 'Alamat', 'Lintang', 'Bujur', 'Akurasi (m)', 'Ketinggian (m)', 'Catatan', 'SHA-256', 'Mock', 'Sinkron', 'Sesi'];
  const rows = photos.map((p) => [
    p.code,
    new Date(p.createdAt).toLocaleTimeString('id-ID', { hour12: false }),
    dateKey(p.createdAt),
    p.address,
    p.lat ?? '',
    p.lon ?? '',
    p.accuracy !== null ? Math.round(p.accuracy) : '',
    p.altitude !== null ? Math.round(p.altitude) : '',
    p.note,
    p.hash,
    p.mockSuspected ? 'ya' : 'tidak',
    p.syncMarker,
    p.sessionId,
  ]);
  const lines = [header, ...rows].map((r) => r.map(csvEscape).join(','));
  return '\ufeff' + lines.join('\r\n');
}

export function downloadCSV(photos: PhotoRecord[]): void {
  const blob = new Blob([photosToCSV(photos)], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `fototime-laporan-${new Date().toISOString().slice(0, 10)}.csv`);
}

export async function downloadJSON(): Promise<void> {
  const blob = await store.exportJSON();
  downloadBlob(blob, `fototime-backup-${new Date().toISOString().slice(0, 10)}.json`);
}

export async function downloadZIP(): Promise<void> {
  const blob = await store.exportZIP();
  downloadBlob(blob, `fototime-backup-${new Date().toISOString().slice(0, 10)}.zip`);
}

export function downloadHTMLReport(photos: PhotoRecord[]): void {
  const groups = groupPhotos(photos);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let body = '';
  for (const g of groups) {
    body += `<section><h2>${esc(g.dateLabel)}</h2>`;
    for (const loc of g.locations) {
      body += `<h3>${esc(loc.label)}</h3><div class="grid">`;
      for (const p of loc.photos) {
        body += `<figure>
          <img src="${p.thumb}" alt="${esc(p.code)}" />
          <figcaption>
            <strong>${esc(p.code)}</strong><br/>
            ${new Date(p.createdAt).toLocaleTimeString('id-ID', { hour12: false })} · ${esc(p.address)}<br/>
            ${p.lat !== null ? `Lat ${p.lat.toFixed(6)}, Lon ${p.lon?.toFixed(6)}` : ''}<br/>
            ${p.note ? `<em>${esc(p.note)}</em><br/>` : ''}
            <span class="hash">SHA-256 ${esc(p.hash.slice(0, 24))}…</span>
          </figcaption>
        </figure>`;
      }
      body += `</div>`;
    }
    body += `</section>`;
  }
  const html = `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><title>Laporan FotoTime</title>
<style>
  body { font-family: "Segoe UI", system-ui, sans-serif; margin: 24px; color: #111; }
  h1 { margin: 0 0 4px; } h2 { margin-top: 28px; border-bottom: 2px solid #0f766e; padding-bottom: 4px; }
  h3 { margin-top: 16px; color: #0f766e; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 16px; }
  figure { border: 1px solid #ddd; border-radius: 8px; overflow: hidden; margin: 0; }
  figure img { width: 100%; height: 180px; object-fit: cover; display: block; background: #eee; }
  figcaption { padding: 8px 10px; font-size: 12px; line-height: 1.4; }
  .hash { font-family: monospace; font-size: 10px; color: #555; }
  @media print { body { margin: 12px; } .grid { grid-template-columns: repeat(2, 1fr); } }
</style></head><body>
<h1>Laporan Dokumentasi Lapangan — FotoTime</h1>
<p>Dibuat ${new Date().toLocaleString('id-ID')} · ${photos.length} foto</p>
${body || '<p><em>Belum ada foto.</em></p>'}
<p style="margin-top:24px"><button onclick="window.print()">Cetak / Simpan PDF</button></p>
</body></html>`;
  const w = window.open('', '_blank');
  if (w) {
    w.document.write(html);
    w.document.close();
  } else {
    const blob = new Blob([html], { type: 'text/html' });
    downloadBlob(blob, `fototime-laporan-${new Date().toISOString().slice(0, 10)}.html`);
  }
}

export function attendanceToCSV(records: AttendanceRecord[]): string {
  const header = ['ID', 'Tipe', 'Waktu', 'Tanggal', 'Alamat', 'Lintang', 'Bujur', 'Akurasi (m)', 'Foto'];
  const rows = records.map((r) => [
    r.id, r.type === 'in' ? 'Check-in' : 'Check-out',
    new Date(r.createdAt).toLocaleTimeString('id-ID', { hour12: false }),
    dateKey(r.createdAt), r.address, r.lat ?? '', r.lon ?? '',
    r.accuracy !== null ? Math.round(r.accuracy) : '', r.photoId ?? '',
  ]);
  const lines = [header, ...rows].map((r) => r.map(csvEscape).join(','));
  return '\ufeff' + lines.join('\r\n');
}
