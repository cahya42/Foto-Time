import type { OverlayData, TemplateConfig, TemplateOrientation, WeatherInfo } from '../types';
import { compassText } from './geo-sensor';

const FONT = '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';

interface Op {
  (ctx: CanvasRenderingContext2D): void;
}

export interface RenderResult {
  width: number;
  height: number;
}

export function loadImage(src: string | null): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function uUnit(w: number, h: number): number {
  return Math.min(w, h) / 100;
}

function withAlpha(hex: string, a: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}

function lum(hex: string): number {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastText(hex: string): string {
  return lum(hex) > 0.55 ? '#0b1117' : '#f8fafc';
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function setFont(ctx: CanvasRenderingContext2D, weight: number, size: number): void {
  ctx.font = `${weight} ${size}px ${FONT}`;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width <= maxW) {
      cur = test;
    } else {
      if (cur) lines.push(cur);
      cur = w;
      if (lines.length >= maxLines) {
        cur = '';
        break;
      }
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines) {
    // ellipsize last line if overflow
    const last = lines[maxLines - 1];
    if (ctx.measureText(last).width > maxW) {
      let s = last;
      while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
      lines[maxLines - 1] = s + '…';
    }
  }
  return lines;
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}

function drawImageContain(ctx: CanvasRenderingContext2D, img: CanvasImageSource, x: number, y: number, w: number, h: number): void {
  let iw = 0, ih = 0;
  if (img instanceof HTMLImageElement) { iw = img.naturalWidth || img.width; ih = img.naturalHeight || img.height; }
  else if (img instanceof HTMLCanvasElement) { iw = img.width; ih = img.height; }
  if (!iw || !ih) { ctx.fillRect(x, y, w, h); return; }
  const scale = Math.min(w / iw, h / ih);
  const dw = iw * scale; const dh = ih * scale;
  const dx = x + (w - dw) / 2; const dy = y + (h - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
}

function drawImageCover(ctx: CanvasRenderingContext2D, img: CanvasImageSource, x: number, y: number, w: number, h: number): void {
  let iw = 0, ih = 0;
  if (img instanceof HTMLImageElement) { iw = img.naturalWidth || img.width; ih = img.naturalHeight || img.height; }
  else if (img instanceof HTMLCanvasElement) { iw = img.width; ih = img.height; }
  if (!iw || !ih) { ctx.fillRect(x, y, w, h); return; }
  const scale = Math.max(w / iw, h / ih);
  const dw = iw * scale; const dh = ih * scale;
  const dx = x + (w - dw) / 2; const dy = y + (h - dh) / 2;
  ctx.save();
  ctx.beginPath();
  roundRect(ctx, x, y, w, h, 0);
  ctx.clip();
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

function dayName(d: Date): string {
  return d.toLocaleDateString('id-ID', { weekday: 'long' });
}

function dateFull(d: Date): string {
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function effectiveAddress(tpl: TemplateConfig, geo: { address: string; lat: number | null; lon: number | null }): string {
  const e = tpl.elements.address;
  if (!e.enabled) return '';
  if (e.preferManual && e.manual.trim()) return e.manual.trim();
  if (geo.address.trim()) return geo.address.trim();
  if (e.manual.trim()) return e.manual.trim();
  return 'Lokasi tidak tersedia';
}

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  template: TemplateConfig,
  data: OverlayData,
  verification: boolean,
  orientation: TemplateOrientation = 'auto'
): void {
  const u = uUnit(width, height);
  const accent = template.accent || '#fbbf24';
  const accentText = contrastText(accent);
  const pad = 3.2 * u;
  const innerPad = 2.8 * u;
  const footerW = width - 2 * pad;
  const colW = footerW - 2 * innerPad;
  let wide = width / height >= 1.12;
  if (orientation === 'portrait') wide = false;
  if (orientation === 'landscape') wide = true;
  const tpl = template;

  // Brand column (kiri)
  function buildBrandColumn(colWidth: number): { ops: Op[]; height: number } {
    const ops: Op[] = [];
    let y = 0;
    const el = tpl.elements;
    if (el.styledText.enabled) {
      const title = el.styledText.title.trim();
      if (title) {
        const size = (wide ? 5.8 : 5.2) * u;
        setFont(ctx, 800, size);
        const lines = wrapText(ctx, title, colWidth, 2);
        const lh = size * 1.16;
        for (const line of lines) {
          const ty = y + size * 0.88;
          ops.push((c) => {
            c.save();
            setFont(c, 800, size);
            c.fillStyle = '#ffffff';
            c.shadowColor = 'rgba(0,0,0,.55)';
            c.shadowBlur = 1.6 * u;
            c.shadowOffsetY = 0.3 * u;
            c.textAlign = 'left';
            c.textBaseline = 'alphabetic';
            c.fillText(line, 0, ty);
            c.restore();
          });
          y += lh;
        }
      }
      const sub = el.styledText.subtitle.trim();
      if (sub) {
        const size = 3.0 * u;
        setFont(ctx, 500, size);
        const line = ellipsize(ctx, sub, colWidth);
        const ty = y + size * 0.9;
        ops.push((c) => {
          c.save();
          setFont(c, 500, size);
          c.fillStyle = 'rgba(255,255,255,.82)';
          c.textAlign = 'left';
          c.textBaseline = 'alphabetic';
          c.fillText(line, 0, ty);
          c.restore();
        });
        y += size * 1.35;
      }
    }
    // Custom fields
    if (Array.isArray(tpl.customFields)) {
      for (const cf of tpl.customFields) {
        if (!cf.enabled || !cf.value.trim()) continue;
        y += 0.4 * u;
        const size = 2.9 * u;
        const label = cf.label?.trim();
        const text = label ? `${label}: ${cf.value.trim()}` : cf.value.trim();
        const ty = y + size * 0.86;
        ops.push((c) => {
          c.save();
          setFont(c, 500, size);
          c.fillStyle = 'rgba(255,255,255,.88)';
          c.textAlign = 'left';
          c.textBaseline = 'alphabetic';
          c.fillText(ellipsize(c, text, colWidth), 0, ty);
          c.restore();
        });
        y += size * 1.3;
      }
    }

    if (el.tag.enabled && el.tag.text.trim()) {
      y += 0.8 * u;
      const size = 2.9 * u;
      setFont(ctx, 700, size);
      const label = ellipsize(ctx, el.tag.text.trim(), colWidth - 4 * u);
      const tw = ctx.measureText(label).width + 4 * u;
      const th = 5.2 * u;
      const ty = y;
      ops.push((c) => {
        c.save();
        c.fillStyle = accent;
        roundRect(c, 0, ty, tw, th, 1.4 * u);
        c.fill();
        setFont(c, 700, size);
        c.fillStyle = accentText;
        c.textAlign = 'left';
        c.textBaseline = 'middle';
        c.fillText(label, 2 * u, ty + th / 2 + 0.1 * u);
        c.restore();
      });
      y += th + 0.6 * u;
    }
    if (el.nameCard.enabled && (el.nameCard.name.trim() || el.nameCard.role.trim())) {
      y += 1.6 * u;
      const d0 = 9 * u;
      const name = el.nameCard.name.trim();
      const role = el.nameCard.role.trim();
      const tx = d0 + 2.4 * u;
      const availW = colWidth - tx;
      const ty0 = y;
      ops.push((c) => {
        c.save();
        c.beginPath();
        c.arc(d0 / 2, ty0 + d0 / 2, d0 / 2, 0, Math.PI * 2);
        c.closePath();
        c.fillStyle = accent;
        c.fill();
        if (data.avatarImg && el.nameCard.photo) {
          c.save();
          c.beginPath();
          c.arc(d0 / 2, ty0 + d0 / 2, d0 / 2, 0, Math.PI * 2);
          c.clip();
          drawImageCover(c, data.avatarImg, 0, ty0, d0, d0);
          c.restore();
        } else {
          c.fillStyle = accentText;
          setFont(c, 800, 4 * u);
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillText((name || 'F').trim().charAt(0).toUpperCase() || 'F', d0 / 2, ty0 + d0 / 2 + 0.2 * u);
        }
        c.restore();
      });
      const nameSize = 3.5 * u;
      const roleSize = 2.8 * u;
      setFont(ctx, 700, nameSize);
      const nline = ellipsize(ctx, name, availW);
      setFont(ctx, 500, roleSize);
      const rline = ellipsize(ctx, role, availW);
      ops.push((c) => {
        c.save();
        setFont(c, 700, nameSize);
        c.fillStyle = '#ffffff';
        c.textAlign = 'left';
        c.textBaseline = 'alphabetic';
        c.fillText(nline, tx, ty0 + d0 * 0.44);
        setFont(c, 500, roleSize);
        c.fillStyle = 'rgba(255,255,255,.8)';
        c.fillText(rline, tx, ty0 + d0 * 0.44 + 3.6 * u);
        c.restore();
      });
      y += d0 + 1.2 * u;
    }
    return { ops, height: y };
  }

  function buildInfoColumn(colWidth: number): { ops: Op[]; height: number } {
    const ops: Op[] = [];
    let y = 0;
    const el = tpl.elements;
    const d = data;

    if (el.time.enabled) {
      const size = 6.4 * u;
      setFont(ctx, 800, size);
      const tstr = formatClockSafe(d.time);
      const ty = y + size * 0.86;
      ops.push((c) => {
        c.save();
        setFont(c, 800, size);
        c.fillStyle = '#ffffff';
        c.textAlign = 'left';
        c.textBaseline = 'alphabetic';
        c.shadowColor = 'rgba(0,0,0,.45)';
        c.shadowBlur = 1.2 * u;
        c.fillText(tstr, 0, ty);
        c.restore();
      });
      y += size * 1.05;
      const subSize = 2.9 * u;
      const sub = `${dayName(d.time)}, ${dateFull(d.time)}`;
      const ty2 = y + subSize * 0.86;
      ops.push((c) => {
        c.save();
        setFont(c, 500, subSize);
        c.fillStyle = 'rgba(255,255,255,.78)';
        c.textAlign = 'left';
        c.textBaseline = 'alphabetic';
        c.fillText(ellipsize(c, sub, colWidth), 0, ty2);
        c.restore();
      });
      y += subSize * 1.35;
    }

    if (el.address.enabled) {
      const addr = effectiveAddress(tpl, { address: d.address, lat: d.lat, lon: d.lon });
      if (addr) {
        y += 0.6 * u;
        const size = 3.0 * u;
        const maxLines = wide ? 3 : 2;
        setFont(ctx, 500, size);
        const lines = wrapText(ctx, addr, colWidth, maxLines);
        const lh = size * 1.32;
        for (const line of lines) {
          const ty = y + size * 0.86;
          ops.push((c) => {
            c.save();
            setFont(c, 500, size);
            c.fillStyle = 'rgba(255,255,255,.92)';
            c.textAlign = 'left';
            c.textBaseline = 'alphabetic';
            c.fillText(line, 0, ty);
            c.restore();
          });
          y += lh;
        }
      }
    }

    if (el.coords.enabled && (d.lat !== null || d.lon !== null)) {
      y += 0.4 * u;
      const size = 2.7 * u;
      const lat = d.lat !== null ? d.lat.toFixed(6) : '—';
      const lon = d.lon !== null ? d.lon.toFixed(6) : '—';
      const text = `GPS ${lat}, ${lon}` + (d.accuracy !== null ? ` (±${Math.round(d.accuracy)} m)` : '');
      const ty = y + size * 0.86;
      ops.push((c) => {
        c.save();
        setFont(c, 500, size);
        c.fillStyle = 'rgba(255,255,255,.78)';
        c.textAlign = 'left';
        c.textBaseline = 'alphabetic';
        c.fillText(ellipsize(c, text, colWidth), 0, ty);
        c.restore();
      });
      y += size * 1.3;
    }

    if (el.altitude.enabled && d.altitude !== null) {
      const size = 2.7 * u;
      const text = `Ketinggian ${Math.round(d.altitude)} m`;
      const ty = y + size * 0.86;
      ops.push((c) => {
        c.save();
        setFont(c, 500, size);
        c.fillStyle = 'rgba(255,255,255,.78)';
        c.textAlign = 'left';
        c.textBaseline = 'alphabetic';
        c.fillText(ellipsize(c, text, colWidth), 0, ty);
        c.restore();
      });
      y += size * 1.3;
    }

    if (el.weather.enabled) {
      const size = 2.7 * u;
      let text = 'Cuaca tidak tersedia';
      if (d.weather) text = `Cuaca ${d.weather.temp.toFixed(1)}°C · ${d.weather.text}`;
      const ty = y + size * 0.86;
      ops.push((c) => {
        c.save();
        setFont(c, 500, size);
        c.fillStyle = 'rgba(255,255,255,.78)';
        c.textAlign = 'left';
        c.textBaseline = 'alphabetic';
        c.fillText(ellipsize(c, text, colWidth), 0, ty);
        c.restore();
      });
      y += size * 1.3;
    }

    return { ops, height: y };
  }

  // Footer columns
  // Teks info selalu di bawah nama, bukan di samping.
  const mapSpace = tpl.elements.map.enabled ? (wide ? 30 * u : Math.min(width * 0.42, Math.max(26 * u, 36 * u))) + 3 * u : 0;
  const brandW = colW;
  const infoW = Math.max(10 * u, colW - mapSpace);
  const brand = tpl.elements.logo.enabled || tpl.elements.styledText.enabled || tpl.elements.tag.enabled || tpl.elements.nameCard.enabled
    ? buildBrandColumn(brandW)
    : { ops: [] as Op[], height: 0 };
  const info = (tpl.elements.time.enabled || tpl.elements.address.enabled || tpl.elements.coords.enabled || tpl.elements.altitude.enabled || tpl.elements.weather.enabled)
    ? buildInfoColumn(infoW)
    : { ops: [] as Op[], height: 0 };

  const footerH = brand.height + (brand.height > 0 && info.height > 0 ? 2.2 * u : 0) + info.height + 2 * innerPad;

  // Verification strip
  const photoCodeEnabled = tpl.elements.photoCode.enabled;
  const stripLines = photoCodeEnabled ? (verification ? 2 : 1) : 0;
  const stripH = stripLines === 0 ? 0 : (stripLines === 2 ? 7.4 * u : 5.0 * u);
  const stripBottomGap = stripH > 0 ? 1.4 * u : 0;
  const footerBottom = height - pad - stripH - stripBottomGap;
  const footerTop = footerBottom - footerH;

  // Draw footer panel
  if (footerH > 0) {
    ctx.save();
    ctx.fillStyle = 'rgba(9,13,19,0.66)';
    roundRect(ctx, pad, footerTop, footerW, footerH, 2.4 * u);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    roundRect(ctx, pad, footerTop, footerW, footerH, 2.4 * u);
    ctx.stroke();
    // accent bar kiri
    ctx.fillStyle = accent;
    roundRect(ctx, pad + 1.2 * u, footerTop + innerPad, 0.8 * u, footerH - 2 * innerPad, 0.4 * u);
    ctx.fill();
    ctx.restore();

    const contentX = pad + innerPad + 1.6 * u;
    const contentY = footerTop + innerPad;
    // brand
    ctx.save();
    ctx.translate(contentX, contentY);
    for (const op of brand.ops) op(ctx);
    ctx.restore();
    // info (selalu di bawah nama)
    ctx.save();
    ctx.translate(contentX, contentY + brand.height + (brand.height > 0 && info.height > 0 ? 2.2 * u : 0));
    for (const op of info.ops) op(ctx);
    ctx.restore();
  }

  // Verification strip
  if (stripH > 0) {
    const barX = pad;
    const barY = height - pad - stripH;
    const barW = footerW;
    ctx.save();
    ctx.fillStyle = 'rgba(9,13,19,0.78)';
    roundRect(ctx, barX, barY, barW, stripH, 1.6 * u);
    ctx.fill();
    ctx.strokeStyle = withAlpha(accent, 0.45);
    ctx.lineWidth = 1;
    roundRect(ctx, barX, barY, barW, stripH, 1.6 * u);
    ctx.stroke();
    // accent dot
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(barX + innerPad, barY + stripH / 2, 0.9 * u, 0, Math.PI * 2);
    ctx.fill();

    const textX = barX + innerPad + 2.4 * u;
    const textW = barW - innerPad * 2 - 2.4 * u;
    const size = (wide ? 2.7 : 2.5) * u;
    setFont(ctx, 600, size);
    const line1 = verification
      ? `Kode ${data.photoCode}  ·  SHA-256 ${data.hash ? data.hash.slice(0, 16) + '…' : '—'}`
      : `Kode Foto ${data.photoCode}`;
    const ty1 = barY + (stripLines === 2 ? 2.4 * u : stripH / 2 + size * 0.35);
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(ellipsize(ctx, line1, textW), textX, ty1);

    if (stripLines === 2) {
      const size2 = 2.3 * u;
      const acc = data.accuracy !== null ? `±${Math.round(data.accuracy)} m` : '±? m';
      const mock = data.mockSuspected ? 'Mock terdeteksi' : 'Non-mock';
      const line2 = `${data.syncMarker}  ·  ${acc}  ·  ${mock}`;
      setFont(ctx, 500, size2);
      const ty2 = barY + 5.2 * u;
      ctx.fillStyle = 'rgba(255,255,255,.78)';
      ctx.fillText(ellipsize(ctx, line2, textW), textX, ty2);
    }
    ctx.restore();
  }

  // Logo (kiri atas)
  if (tpl.elements.logo.enabled && data.logoImg) {
    const boxW = (wide ? 22 : 18) * u;
    const boxH = 10 * u;
    const ix = pad; const iy = pad;
    // panel backdrop
    ctx.save();
    ctx.fillStyle = 'rgba(9,13,19,0.5)';
    roundRect(ctx, ix - 0.6 * u, iy - 0.6 * u, boxW + 1.2 * u, boxH + 1.2 * u, 1.6 * u);
    ctx.fill();
    drawImageContain(ctx, data.logoImg, ix, iy, boxW, boxH);
    ctx.restore();
  }

  // Map (kanan atas / di atas footer)
  const mapEnabled = tpl.elements.map.enabled;
  let mapW = 0; let mapH = 0; let mapX = 0; let mapY = 0;
  if (mapEnabled) {
    mapW = wide ? 30 * u : Math.min(width * 0.42, Math.max(26 * u, 36 * u));
    mapH = mapW * 0.66;
    // Tempatkan peta di dalam kotak template (footer panel), sisi kanan bawah.
    mapX = width - pad - innerPad - mapW;
    mapY = footerBottom - innerPad - mapH;
    if (mapY < footerTop + innerPad) mapY = footerTop + innerPad;
    if (mapY + mapH > footerBottom - innerPad) {
      mapH = Math.max(14 * u, footerBottom - innerPad - mapY);
      mapW = mapH / 0.66;
      mapX = width - pad - innerPad - mapW;
    }
    ctx.save();
    // backdrop
    ctx.fillStyle = 'rgba(9,13,19,0.55)';
    roundRect(ctx, mapX - 0.6 * u, mapY - 0.6 * u, mapW + 1.2 * u, mapH + 1.2 * u, 1.8 * u);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    roundRect(ctx, mapX - 0.6 * u, mapY - 0.6 * u, mapW + 1.2 * u, mapH + 1.2 * u, 1.8 * u);
    ctx.stroke();
    // clip map
    ctx.save();
    roundRect(ctx, mapX, mapY, mapW, mapH, 1.4 * u);
    ctx.clip();
    if (data.mapImage) {
      drawImageCover(ctx, data.mapImage, mapX, mapY, mapW, mapH);
    } else {
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(mapX, mapY, mapW, mapH);
      // grid placeholder
      ctx.strokeStyle = 'rgba(255,255,255,.06)';
      for (let i = 1; i < 4; i++) {
        ctx.beginPath();
        ctx.moveTo(mapX + (mapW / 4) * i, mapY);
        ctx.lineTo(mapX + (mapW / 4) * i, mapY + mapH);
        ctx.stroke();
      }
      for (let i = 1; i < 3; i++) {
        ctx.beginPath();
        ctx.moveTo(mapX, mapY + (mapH / 3) * i);
        ctx.lineTo(mapX + mapW, mapY + (mapH / 3) * i);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(255,255,255,.6)';
      ctx.font = `500 ${2.4 * u}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Peta belum tersedia', mapX + mapW / 2, mapY + mapH / 2);
    }
    ctx.restore();
    // pin
    const pcx = mapX + mapW / 2; const pcy = mapY + mapH / 2;
    ctx.strokeStyle = 'rgba(251,191,36,.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pcx, mapY + 4 * u); ctx.lineTo(pcx, mapY + mapH - 4 * u);
    ctx.moveTo(mapX + 4 * u, pcy); ctx.lineTo(mapX + mapW - 4 * u, pcy);
    ctx.stroke();
    ctx.fillStyle = 'rgba(15,23,42,.75)';
    ctx.beginPath();
    ctx.arc(pcx, pcy, 2.2 * u, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(pcx, pcy, 2.2 * u, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.arc(pcx, pcy, 0.8 * u, 0, Math.PI * 2);
    ctx.fill();
    // attribution
    ctx.font = `400 ${1.9 * u}px ${FONT}`;
    ctx.fillStyle = 'rgba(255,255,255,.7)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(data.mapImage ? '© OpenStreetMap' : 'Peta offline', mapX + 4 * u, mapY + mapH - 3 * u);
    ctx.restore();
  }

  // Compass
  const compassEnabled = tpl.elements.compass.enabled;
  if (compassEnabled) {
    const d = (wide ? 8.5 : 8) * u;
    let cx: number; let cy: number;
    if (mapEnabled) {
      cx = mapX - d / 2 - 2 * u;
      cy = mapY + mapH - d / 2;
    } else {
      cx = width - pad - innerPad - d / 2;
      cy = footerBottom - innerPad - d / 2;
    }
    if (cx - d / 2 < pad) {
      cx = pad + d / 2;
    }
    const rawDeg = data.compass;
    const offset = tpl.elements.compass.offset ?? 0;
    const deg = rawDeg === null ? null : ((rawDeg + offset) % 360 + 360) % 360;
    ctx.save();
    // backdrop
    ctx.fillStyle = 'rgba(9,13,19,0.55)';
    ctx.beginPath();
    ctx.arc(cx, cy, d / 2 + 0.6 * u, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, d / 2 + 0.6 * u, 0, Math.PI * 2);
    ctx.stroke();
    // ring
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, d / 2 - 0.4 * u, 0, Math.PI * 2);
    ctx.stroke();
    // ticks
    for (let i = 0; i < 8; i++) {
      const a = (i * 45 * Math.PI) / 180;
      const r1 = d / 2 - 0.4 * u; const r2 = d / 2 - 1.4 * u;
      ctx.strokeStyle = 'rgba(255,255,255,.5)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * r1, cy - Math.cos(a) * r1);
      ctx.lineTo(cx + Math.sin(a) * r2, cy - Math.cos(a) * r2);
      ctx.stroke();
    }
    // needle
    if (deg !== null) {
      // Jarum menunjuk utara: putar berlawanan arah heading.
      const a = (-deg * Math.PI) / 180;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(0, -d / 2 + 1.6 * u);
      ctx.lineTo(-1.2 * u, 0);
      ctx.lineTo(1.2 * u, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.5)';
      ctx.beginPath();
      ctx.moveTo(0, d / 2 - 1.6 * u);
      ctx.lineTo(-1.2 * u, 0);
      ctx.lineTo(1.2 * u, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    // center dot
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(cx, cy, 0.8 * u, 0, Math.PI * 2);
    ctx.fill();
    // label dir + derajat
    ctx.fillStyle = 'rgba(255,255,255,.9)';
    ctx.font = `700 ${2.3 * u}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (deg !== null) {
      ctx.fillStyle = accent;
      ctx.fillText(compassText(deg), cx, cy + d * 0.3);
      ctx.fillStyle = 'rgba(255,255,255,.7)';
      ctx.font = `500 ${1.9 * u}px ${FONT}`;
      ctx.fillText(`${Math.round(deg)}°`, cx, cy + d * 0.3 + 2.2 * u);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,.5)';
      ctx.fillText('—', cx, cy + d * 0.3);
    }
    ctx.restore();
  }
}

function formatClockSafe(d: Date): string {
  return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(/\./g, ':');
}
