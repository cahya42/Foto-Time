type Child = Node | string | number | null | undefined | false;

type Attrs = Record<string, unknown> | null;

/** Membuat elemen DOM dengan atribut, event (onclick, dst), dan anak sekaligus. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v as object);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
      else if (k === 'html') el.innerHTML = String(v);
      else if (k === 'value') (el as HTMLInputElement).value = String(v);
      else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'multiple') (el as unknown as Record<string, unknown>)[k] = Boolean(v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat()) appendChild(el, c);
  return el;
}

export function appendChild(el: Element, c: Child): void {
  if (c === null || c === undefined || c === false) return;
  el.append(c instanceof Node ? c : document.createTextNode(String(c)));
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function svgIcon(path: string, size = 22): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = path;
  return svg;
}

let toastTimer = 0;
export function toast(message: string, kind: 'info' | 'ok' | 'warn' = 'info'): void {
  let box = document.getElementById('toast');
  if (!box) {
    box = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(box);
  }
  box.textContent = message;
  box.dataset.kind = kind;
  box.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => box?.classList.remove('show'), 2600);
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') done(false);
    };
    const overlay = h(
      'div',
      { class: 'modal-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) done(false); } },
      h(
        'div',
        { class: 'modal-card', role: 'alertdialog', 'aria-modal': 'true' },
        h('h3', null, opts.title),
        h('p', null, opts.message),
        h(
          'div',
          { class: 'modal-actions' },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => done(false) }, opts.cancelText ?? 'Batal'),
          h('button', { class: `btn ${opts.danger ? 'danger' : 'primary'}`, type: 'button', onclick: () => done(true) }, opts.confirmText ?? 'Lanjutkan')
        )
      )
    );
    document.body.append(overlay);
    document.addEventListener('keydown', onKey);
    (overlay.querySelector('.btn.primary, .btn.danger') as HTMLElement | null)?.focus();
  });
}

export function promptDialog(title: string, label: string, value = '', placeholder = ''): Promise<string | null> {
  return new Promise((resolve) => {
    const input = h('input', { class: 'input', type: 'text', value, placeholder, maxlength: '60' });
    const done = (v: string | null) => {
      overlay.remove();
      resolve(v);
    };
    const form = h(
      'form',
      {
        class: 'modal-card',
        onsubmit: (e: Event) => { e.preventDefault(); done(input.value.trim() || null); },
      },
      h('h3', null, title),
      h('label', { class: 'field' }, h('span', null, label), input),
      h(
        'div',
        { class: 'modal-actions' },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => done(null) }, 'Batal'),
        h('button', { class: 'btn primary', type: 'submit' }, 'Simpan')
      )
    );
    const overlay = h('div', { class: 'modal-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) done(null); } }, form);
    document.body.append(overlay);
    input.focus();
    input.select();
  });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

let audioCtx: AudioContext | null = null;
export function playShutterSound(): void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    if (!audioCtx) audioCtx = new Ctor();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const t = audioCtx.currentTime;
    const click = (start: number, freq: number, gainPeak: number, dur: number) => {
      const osc = audioCtx!.createOscillator();
      const g = audioCtx!.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq, start);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.35, start + dur);
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(gainPeak, start + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(g).connect(audioCtx!.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    };
    click(t, 1700, 0.18, 0.06);
    click(t + 0.09, 1100, 0.14, 0.08);
  } catch {
    /* suara kamera opsional */
  }
}

export function formatClock(d: Date): string {
  return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(/\./g, ':');
}

export function formatDateLong(d: Date): string {
  return d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export function dateKey(ts: number): string {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function formatDateKeyShort(key: string): string {
  const d = new Date(`${key}T00:00:00`);
  if (Number.isNaN(d.getTime())) return key;
  return d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
