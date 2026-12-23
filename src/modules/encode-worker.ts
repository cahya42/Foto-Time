// Encode JPEG di worker agar UI tidak menunggu.
interface EncodeRequest {
  bitmap: ImageBitmap;
  quality: number;
  mime: string;
}

self.onmessage = async (ev: MessageEvent) => {
  const { bitmap, quality, mime } = ev.data as EncodeRequest;
  const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg);
  try {
    const oc = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = oc.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D tidak tersedia');
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await oc.convertToBlob({ type: mime, quality });
    post({ ok: true, blob });
  } catch (e) {
    post({ ok: false, error: String(e) });
  }
};
