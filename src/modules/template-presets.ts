import type { TemplateConfig } from '../types';

export interface BuiltinTemplate {
  id: string;
  name: string;
  description: string;
  template: TemplateConfig;
}

function makeTemplate(input: {
  name: string;
  subtitle: string;
  tag: string;
  accent: string;
  role: string;
  fields: Array<{ label: string; value: string }>;
}): TemplateConfig {
  return {
    name: input.name,
    accent: input.accent,
    version: 1,
    customFields: input.fields.map((f, i) => ({
      id: `cf_${input.accent.slice(1)}_${i + 1}`,
      label: f.label,
      value: f.value,
      enabled: true,
    })),
    elements: {
      logo: { enabled: true, dataUrl: null },
      nameCard: { enabled: true, photo: null, name: 'Nama Petugas', role: input.role },
      styledText: { enabled: true, title: 'FotoTime', subtitle: input.subtitle },
      tag: { enabled: true, text: input.tag },
      time: { enabled: true },
      address: { enabled: true, manual: '', preferManual: false },
      coords: { enabled: true },
      weather: { enabled: true },
      map: { enabled: true },
      compass: { enabled: true },
      altitude: { enabled: true },
      photoCode: { enabled: true },
    },
  };
}

/** Paket template siap pakai. Pengguna tinggal pilih, lalu bisa diubah. */
export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  {
    id: 'inspeksi-bangunan',
    name: 'Inspeksi Bangunan',
    description: 'Pemeriksaan gedung: zona, lantai, temuan, dan tindak lanjut.',
    template: makeTemplate({
      name: 'Inspeksi Bangunan',
      subtitle: 'Laporan Inspeksi Bangunan',
      tag: 'INSPEKSI BANGUNAN',
      accent: '#fbbf24',
      role: 'Inspektur Bangunan',
      fields: [
        { label: 'Zona / Lokasi', value: 'Zona A' },
        { label: 'Lantai / Ruang', value: 'Lantai 1' },
        { label: 'Item Pemeriksaan', value: 'Struktur' },
        { label: 'Temuan', value: 'Tidak ada temuan' },
        { label: 'Tindak Lanjut', value: 'Pemantauan rutin' },
      ],
    }),
  },
  {
    id: 'kebersihan-lingkungan',
    name: 'Kebersihan Lingkungan',
    description: 'Dokumentasi area bersih: area, petugas, kondisi, dan tindakan.',
    template: makeTemplate({
      name: 'Kebersihan Lingkungan',
      subtitle: 'Dokumentasi Kebersihan',
      tag: 'KEBERSIHAN LINGKUNGAN',
      accent: '#22c55e',
      role: 'Petugas Kebersihan',
      fields: [
        { label: 'Area', value: 'Area umum' },
        { label: 'Petugas', value: 'Nama petugas' },
        { label: 'Kondisi', value: 'Bersih' },
        { label: 'Tindakan', value: 'Pembersihan rutin' },
      ],
    }),
  },
  {
    id: 'pemasangan-alat',
    name: 'Pemasangan Alat',
    description: 'Pemasangan perangkat: nama alat, nomor seri, titik panel, status.',
    template: makeTemplate({
      name: 'Pemasangan Alat',
      subtitle: 'Dokumentasi Pemasangan Alat',
      tag: 'PEMASANGAN ALAT',
      accent: '#3b82f6',
      role: 'Teknisi Lapangan',
      fields: [
        { label: 'Nama Alat', value: 'Alat baru' },
        { label: 'Nomor Seri', value: 'SN-0000' },
        { label: 'Panel / Titik', value: 'Panel utama' },
        { label: 'Status Pemasangan', value: 'Selesai' },
        { label: 'Teknisi', value: 'Nama teknisi' },
      ],
    }),
  },
  {
    id: 'kunjungan-pelanggan',
    name: 'Kunjungan Pelanggan',
    description: 'Kunjungan ke pelanggan: nama, kebutuhan, hasil, dan tindak lanjut.',
    template: makeTemplate({
      name: 'Kunjungan Pelanggan',
      subtitle: 'Dokumentasi Kunjungan Pelanggan',
      tag: 'KUNJUNGAN PELANGGAN',
      accent: '#a855f7',
      role: 'Petugas Layanan',
      fields: [
        { label: 'Nama Pelanggan', value: 'Nama pelanggan' },
        { label: 'Alamat', value: '' },
        { label: 'Kebutuhan', value: 'Konsultasi' },
        { label: 'Hasil Kunjungan', value: 'Selesai' },
        { label: 'Tindak Lanjut', value: 'Tidak ada' },
      ],
    }),
  },
];

export function findBuiltinTemplate(id: string): BuiltinTemplate | undefined {
  return BUILTIN_TEMPLATES.find((b) => b.id === id);
}
