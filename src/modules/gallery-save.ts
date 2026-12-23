import { Capacitor, registerPlugin } from '@capacitor/core';

interface GallerySaverPlugin {
  saveImage(options: { base64: string; fileName: string; mime: string; album?: string }): Promise<{ uri: string }>;
}

const GallerySaver = registerPlugin<GallerySaverPlugin>('GallerySaver');

export function canSaveToGallery(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(res.startsWith('data:') && comma > 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(new Error('Gagal membaca gambar'));
    reader.readAsDataURL(blob);
  });
}

export async function saveToGallery(blob: Blob, fileName: string, mime = 'image/jpeg'): Promise<boolean> {
  if (!canSaveToGallery()) return false;
  try {
    const base64 = await blobToBase64(blob);
    await GallerySaver.saveImage({ base64, fileName, mime, album: 'FotoTime' });
    return true;
  } catch (e) {
    console.warn('Gagal simpan ke galeri', e);
    return false;
  }
}
