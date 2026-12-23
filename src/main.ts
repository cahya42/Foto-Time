import { h, toast, confirmDialog, promptDialog, downloadBlob, dateKey } from './core/dom';
import { Capacitor } from '@capacitor/core';
import { canSaveToGallery } from './modules/gallery-save';
import { compass } from './modules/compass';
import { store } from './context';
import { geo } from './context';
import { CameraController } from './modules/camera';
import { setCameraController } from './modules/capture';
import { capturePhoto } from './modules/capture';
import { drawOverlay, effectiveAddress, loadImage } from './modules/template-renderer';
import { icon } from './ui/icons';
import { verifyJpegFile, verifyRecordBlob, type VerifyResult, type VerifyStatus } from './modules/verify-file';
import { BUILTIN_TEMPLATES } from './modules/template-presets';
import { sha256Hex, computePhotoHashFromImageHash, photoRecordToVerificationMeta } from './modules/verification-hash';
import type { TemplateConfig } from './types';
import './styles.css';

// ---------- global state ----------
const camera = new CameraController();
setCameraController(camera);

type Tab = 'laporan' | 'video' | 'foto' | 'absensi' | 'checklist' | 'riwayat';
let activeTab: Tab = 'foto';
let verifyOn = store.settings.verifyPhoto;
let camScreen: { root: HTMLElement; refreshOverlay: () => void } | null = null;
let camFrame: HTMLElement | null = null;
let shutterHandler: (() => void) | null = null;
let shutterEl: HTMLElement | null = null;
let voiceRecognition: { stop: () => void } | null = null;

// ---------- root shell ----------
const app = document.getElementById('app')!;
app.innerHTML = '';
const topbar = h('header', { class: 'topbar', id: 'topbar' });
const stage = h('main', { class: 'stage', id: 'stage' });
const bottomnav = h('nav', { class: 'bottomnav', id: 'bottomnav' });
const sheetsRoot = h('div', { id: 'sheetsRoot' });
app.append(topbar, stage, bottomnav, sheetsRoot);

const screenEls: Record<string, HTMLElement> = {};

function ensureScreen(tab: Tab): HTMLElement {
  if (screenEls[tab]) return screenEls[tab];
  let el: HTMLElement;
  if (tab === 'laporan') el = buildReportsScreen();
  else if (tab === 'video') el = buildVideoScreen();
  else if (tab === 'absensi') el = buildAttendanceScreen();
  else if (tab === 'checklist') el = buildChecklistScreen();
  else if (tab === 'riwayat') el = buildHistoryScreen();
  else el = camScreen!.root;
  screenEls[tab] = el;
  stage.append(el);
  return el;
}

// ---------- bottom nav ----------
const navItems: { key: Tab; label: string; icon: string }[] = [
  { key: 'laporan', label: 'Laporan', icon: 'report' },
  { key: 'video', label: 'Video', icon: 'video' },
  { key: 'foto', label: 'Foto', icon: 'photo' },
  { key: 'absensi', label: 'Absensi', icon: 'attendance' },
  { key: 'checklist', label: 'Daftar Periksa', icon: 'checklist' },
  { key: 'riwayat', label: 'Riwayat', icon: 'history' },
];
for (const n of navItems) {
  const btn = h('button', { class: 'navbtn', 'data-tab': n.key, onclick: () => switchTab(n.key) },
    h('span', { class: 'navicon' }, icon(n.icon as never, 22)),
    h('span', { class: 'navlabel' }, n.label)
  );
  bottomnav.append(btn);
}

window.addEventListener('popstate', () => {
  switchTab('foto');
  window.history.pushState({ tab: 'foto' }, '', window.location.href);
});

function switchTab(tab: Tab): void {
  activeTab = tab;
  for (const el of Object.values(screenEls)) el.classList.remove('active');
  const el = ensureScreen(tab);
  el.classList.add('active');
  const fotoMode = tab === 'foto';
  topbar.style.display = fotoMode ? 'none' : '';
  bottomnav.style.display = fotoMode ? 'none' : '';
  renderTopbar();
  updateShutterVisibility();
  if (tab === 'foto') {
    if (!camera.isRunning) void camera.start('environment');
    camScreen?.refreshOverlay();
  }
  if (tab === 'video') void ensureCameraForVideo();
  bottomnav.querySelectorAll('.navbtn').forEach((b) => {
    b.classList.toggle('active', (b as HTMLElement).dataset.tab === tab);
  });
  if (tab === 'laporan') void refreshReports();
  if (tab === 'absensi') void refreshAttendance();
  if (tab === 'checklist') void refreshChecklists();
  if (tab === 'riwayat') void refreshHistory();
  if (tab === 'video') void refreshVideos();
}

function updateShutterVisibility(): void {
  if (!shutterEl) return;
  const hasOverlay = !!document.querySelector('.drawer-backdrop, .sheet-backdrop, .modal-backdrop');
  shutterEl.style.display = (activeTab === 'foto' && !hasOverlay && camera.isRunning) ? '' : 'none';
}

// Sembunyikan tombol shutter saat menu/dialog lain terbuka.
try {
  const obs = new MutationObserver(() => updateShutterVisibility());
  obs.observe(document.body, { childList: true, subtree: true });
} catch { /* */ }

// ---------- topbar ----------
function renderTopbar(): void {
  topbar.innerHTML = '';
  if (activeTab === 'foto') {
    topbar.append(
      h('button', { class: 'iconbtn', title: 'Menu', onclick: () => openDrawer() }, icon('menu', 22)),
      h('div', { class: 'topbar-spacer' }),
      h('button', { class: 'iconbtn', title: 'Flash / lampu', onclick: () => void toggleFlash() }, icon('flash', 22)),
      h('button', { class: `iconbtn ${verifyOn ? 'active' : ''}`, title: 'Verifikasi foto', onclick: () => void toggleVerify() }, icon('verify', 22)),
      h('button', { class: 'iconbtn', title: 'Flip kamera', onclick: () => void flipCamera() }, icon('flip', 22))
    );
  } else {
    const titles: Record<Tab, string> = { laporan: 'Laporan', video: 'Video', foto: 'Foto', absensi: 'Absensi', checklist: 'Daftar Periksa', riwayat: 'Riwayat Foto' };
    topbar.append(
      h('button', { class: 'iconbtn', title: 'Menu', onclick: () => openDrawer() }, icon('menu', 22)),
      h('h1', { class: 'topbar-title' }, titles[activeTab]),
      h('div', { class: 'topbar-spacer' })
    );
  }
}

async function toggleFlash(): Promise<void> {
  const next = !camera.torchOn;
  await camera.setTorch(next);
  toast(next ? 'Flash dinyalakan' : 'Flash dimatikan', 'info');
}

async function toggleVerify(): Promise<void> {
  verifyOn = !verifyOn;
  await store.saveSettings({ verifyPhoto: verifyOn });
  renderTopbar();
  camScreen?.refreshOverlay();
  toast(verifyOn ? 'Verifikasi foto aktif' : 'Verifikasi foto nonaktif', 'info');
}

async function flipCamera(): Promise<void> {
  await camera.flip();
  camScreen?.refreshOverlay();
}

// ---------- camera screen ----------
function buildCameraScreen(): { root: HTMLElement; refreshOverlay: () => void } {
  const root = h('section', { class: 'screen camera-screen', id: 'screen-foto' });

  const viewport = h('div', { class: 'cam-viewport', id: 'camViewport' });
  const frame = h('div', { class: 'cam-frame', id: 'camFrame' });
  const videoHost = h('div', { class: 'cam-videohost' });
  videoHost.append(camera.video);
  const overlayCanvas = h('canvas', { class: 'cam-overlay', id: 'camOverlay' }) as HTMLCanvasElement;
  frame.append(videoHost, overlayCanvas);
  camFrame = frame;
  const gridEl = h('div', { class: 'cam-grid', id: 'camGrid' });
  const flashEl = h('div', { class: 'cam-flash', id: 'camFlash' });
  const msgEl = h('div', { class: 'cam-msg', id: 'camMsg' });
  const startCamBtn = h('button', { class: 'btn primary', id: 'startCamBtn', onclick: () => void camera.start('environment') }, 'Aktifkan kamera');
  startCamBtn.style.position = 'absolute';
  startCamBtn.style.top = '50%';
  startCamBtn.style.left = '50%';
  startCamBtn.style.transform = 'translate(-50%, -50%)';
  startCamBtn.style.zIndex = '6';
  msgEl.style.zIndex = '8';

  const camHelp = h('div', { class: 'cam-help', id: 'camHelp' });
  camHelp.style.position = 'absolute';
  camHelp.style.top = '12px';
  camHelp.style.left = '12px';
  camHelp.style.right = '12px';
  camHelp.style.zIndex = '6';
  camHelp.style.background = 'rgba(15,23,42,.72)';
  camHelp.style.color = '#f8fafc';
  camHelp.style.padding = '10px 12px';
  camHelp.style.borderRadius = '10px';
  camHelp.style.fontSize = '13px';
  camHelp.style.lineHeight = '1.4';
  const helpTitle = h('strong', null, 'Checklist kamera (HTTPS)');
  const helpList = h('div', null,
    h('div', null, '1. URL harus diawali https://'),
    h('div', null, '2. Gunakan Chrome atau Safari terbaru'),
    h('div', null, '3. Izinkan akses kamera saat diminta'),
    h('div', null, '4. Tekan Aktifkan kamera'),
  );
  const checkBtn = h('button', { class: 'btn ghost sm', onclick: () => {
    const md = !!navigator.mediaDevices;
    const gm = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    const info = `Protokol: ${location.protocol} | mediaDevices: ${md} | getUserMedia: ${gm}`;
    camHelp.append(h('div', { style: { marginTop: '6px', color: '#fbbf24' } }, info));
    void camera.start('environment');
  } }, 'Periksa kamera');
  camHelp.append(helpTitle, helpList, checkBtn);

  const side = h('div', { class: 'cam-side' });
  const zoom1 = h('button', { class: 'chip active', onclick: () => setZoom(1) }, '1.0x');
  const zoom2 = h('button', { class: 'chip', onclick: () => setZoom(2) }, '2x');
  const resChip = h('button', { class: 'chip', title: 'Resolusi foto', onclick: () => cycleResolution() }, `${store.settings.resolution}p`);
  const flipBtn = h('button', { class: 'sidebtn', id: 'flipCamBtn', title: 'Ganti kamera depan/belakang', onclick: () => void flipCamera() }, icon('flip', 20));
  const editQuickBtn = h('button', { class: 'sidebtn', title: 'Edit Cepat', onclick: () => openEditQuick() }, icon('edit', 20));
  const gpsBtn = h('button', { class: 'sidebtn', title: 'Akurasi lokasi GPS', onclick: () => openLocationSheet() }, icon('gps', 20));
  side.append(zoom1, zoom2, resChip, flipBtn, editQuickBtn, gpsBtn);

  const bottom = h('div', { class: 'cam-bottom' });
  const thumbBtn = h('button', { class: 'thumb-btn', id: 'localThumb', title: 'Preview foto terakhir', onclick: () => void openLastPhotoPreview() });
  const thumbImg = h('img', { id: 'localThumbImg', alt: 'Foto terakhir' });
  const thumbLabel = h('span', null, 'Preview');
  thumbBtn.append(thumbImg, thumbLabel);

  const shutter = h('button', { class: 'shutter', id: 'shutterBtn', onclick: () => { if (shutterMoved) { shutterMoved = false; return; } void handleShutter(); } });
  shutterEl = shutter;
  const shutterInner = h('span', { class: 'shutter-inner' });
  shutter.append(shutterInner);
  // Tombol shutter bisa dipindah-pindah (drag).
  shutter.style.position = 'fixed';
  shutter.style.zIndex = '9999';
  shutter.style.touchAction = 'none';
  shutter.style.userSelect = 'none';
  const defaultShutterPos = () => {
    if (window.innerHeight >= window.innerWidth) {
      return { left: Math.round((window.innerWidth - 74) / 2), top: window.innerHeight - 98 };
    }
    return { left: window.innerWidth - 98, top: Math.round((window.innerHeight - 74) / 2) };
  };
  const d0 = defaultShutterPos();
  shutter.style.left = d0.left + 'px';
  shutter.style.top = d0.top + 'px';
  shutter.style.transform = 'none';
  let shutterMoved = false;
  let sStartX = 0, sStartY = 0, sBaseLeft = 0, sBaseTop = 0;
  const loadShutterPos = () => {
    try {
      const raw = localStorage.getItem('shutterPos');
      if (!raw) return;
      const p = JSON.parse(raw);
      const left = typeof p.left === 'string' ? p.left : '';
      const top = typeof p.top === 'string' ? p.top : '';
      const ln = parseFloat(left);
      const tn = parseFloat(top);
      if (!Number.isFinite(ln) || !Number.isFinite(tn)) return;
      if (ln < 0 || tn < 0) return;
      if (ln > window.innerWidth - 40 || tn > window.innerHeight - 40) return;
      shutter.style.left = left;
      shutter.style.top = top;
      shutter.style.bottom = 'auto';
      shutter.style.transform = 'none';
    } catch { /* */ }
  };
  loadShutterPos();
  const clampShutterPos = () => {
    const r = shutter.getBoundingClientRect();
    const nl = Math.max(0, Math.min(window.innerWidth - r.width, r.left));
    const nt = Math.max(0, Math.min(window.innerHeight - r.height, r.top));
    shutter.style.left = nl + 'px';
    shutter.style.top = nt + 'px';
    shutter.style.bottom = 'auto';
    shutter.style.transform = 'none';
    try { localStorage.setItem('shutterPos', JSON.stringify({ left: shutter.style.left, top: shutter.style.top })); } catch { /* */ }
  };
  window.addEventListener('resize', () => {
    const r = shutter.getBoundingClientRect();
    if (r.left + r.width > window.innerWidth || r.top + r.height > window.innerHeight || r.left < 0 || r.top < 0) {
      const d = defaultShutterPos();
      shutter.style.left = d.left + 'px';
      shutter.style.top = d.top + 'px';
      shutter.style.transform = 'none';
      try { localStorage.setItem('shutterPos', JSON.stringify({ left: shutter.style.left, top: shutter.style.top })); } catch { /* */ }
    } else {
      clampShutterPos();
    }
  });
  window.addEventListener('orientationchange', () => window.setTimeout(() => {
    const left = parseFloat(shutter.style.left);
    const top = parseFloat(shutter.style.top);
    if (!Number.isFinite(left) || !Number.isFinite(top) || left > window.innerWidth - 40 || top > window.innerHeight - 40) {
      const d = defaultShutterPos();
      shutter.style.left = d.left + 'px';
      shutter.style.top = d.top + 'px';
      shutter.style.transform = 'none';
      try { localStorage.setItem('shutterPos', JSON.stringify({ left: shutter.style.left, top: shutter.style.top })); } catch { /* */ }
    } else {
      clampShutterPos();
    }
  }, 300));
  shutter.addEventListener('pointerdown', (e: PointerEvent) => {
    shutterMoved = false;
    sStartX = e.clientX; sStartY = e.clientY;
    const r = shutter.getBoundingClientRect();
    sBaseLeft = r.left;
    sBaseTop = r.top;
    shutter.setPointerCapture(e.pointerId);
  });
  shutter.addEventListener('pointermove', (e: PointerEvent) => {
    if (!shutter.hasPointerCapture(e.pointerId)) return;
    const dx = e.clientX - sStartX;
    const dy = e.clientY - sStartY;
    if (Math.abs(dx) + Math.abs(dy) > 6) shutterMoved = true;
    const nl = Math.max(0, Math.min(window.innerWidth - shutter.offsetWidth, sBaseLeft + dx));
    const nt = Math.max(0, Math.min(window.innerHeight - shutter.offsetHeight, sBaseTop + dy));
    shutter.style.left = nl + 'px';
    shutter.style.top = nt + 'px';
    shutter.style.bottom = 'auto';
    shutter.style.transform = 'none';
  });
  shutter.addEventListener('pointerup', (e: PointerEvent) => {
    try { shutter.releasePointerCapture(e.pointerId); } catch { /* */ }
    try { localStorage.setItem('shutterPos', JSON.stringify({ left: shutter.style.left, top: shutter.style.top })); } catch { /* */ }
  });

  const tplBtn = h('button', { class: 'tpl-btn', id: 'tplBtn', onclick: () => openTemplatePicker() });
  const tplMini = h('canvas', { class: 'tpl-mini', id: 'tplMini' }) as HTMLCanvasElement;
  const tplText = h('span', { class: 'tpl-text' }, h('span', { class: 'tpl-name', id: 'tplName' }, store.template.name), h('small', null, 'Templat'));
  tplBtn.append(tplMini, tplText);

  bottom.append(thumbBtn, tplBtn);
  viewport.append(shutter);
  viewport.append(frame, gridEl, flashEl, msgEl, side);
  // Di aplikasi Android izin kamera sudah diatur sistem; tombol "Aktifkan kamera" dan checklist tidak perlu.
  const isNativeApp = Capacitor.isNativePlatform();
  if (!isNativeApp) viewport.append(startCamBtn, camHelp);
  const syncStartCamBtn = () => {
    startCamBtn.style.display = camera.isRunning ? 'none' : 'block';
    camHelp.style.display = camera.isRunning ? 'none' : 'block';
    updateShutterVisibility();
  };
  camera.addEventListener('change', syncStartCamBtn);
  syncStartCamBtn();
  const countdownEl = h('div', { class: 'countdown', id: 'countdown' });
  viewport.append(countdownEl);

  // Kompas (sensor Android): teks menunjukkan arah hadap.
  const compassText = h('span', { class: 'compass-text' }, '—');
  const compassChip = h('div', { class: 'compass-chip', id: 'compassChip', title: 'Arah kompas (Utara = 0°)' }, compassText);
  viewport.append(compassChip);
  const cardinalName = (deg: number): string => {
    const dirs = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'];
    return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
  };
  let compassOverlayReady = false;
  let lastCompassOverlay = 0;
  compass.subscribe((s) => {
    const warn = s.accuracy === 'unreliable' || s.accuracy === 'low' ? ' ⚠' : '';
    compassText.textContent = `${cardinalName(s.heading)} ${Math.round(s.heading)}°${warn}`;
    if (compassOverlayReady) {
      const t = performance.now();
      if (t - lastCompassOverlay > 300) { lastCompassOverlay = t; refreshOverlay(); }
    }
  });
  { const g0 = geo.snapshot(); compass.updateLocation(g0.lat, g0.lon, g0.altitude); }
  root.append(viewport, bottom);

  camera.addEventListener('change', () => { updateCamMsg(); syncMirrorClass(); refreshOverlay(); updateShutterVisibility(); });
  geo.addEventListener('change', () => { const gs = geo.snapshot(); compass.updateLocation(gs.lat, gs.lon, gs.altitude); refreshOverlay(); updateTplMini(); });

  function syncMirrorClass(): void {
    camera.video.classList.toggle('mirrored', store.settings.mirrorFront && camera.facing === 'user');
  }

  function updateCamMsg(): void {
    if (camera.error) {
      msgEl.textContent = camera.error;
      msgEl.classList.add('show');
      if (!camera.isRunning && !msgEl.querySelector('.btn')) {
        const b = h('button', { class: 'btn primary sm', onclick: () => void camera.startSynthetic().then(() => { msgEl.classList.remove('show'); }) }, 'Gunakan kamera uji');
        msgEl.append(b);
      }
    } else {
      msgEl.classList.remove('show');
      msgEl.innerHTML = '';
    }
    gridEl.classList.toggle('show', store.settings.grid);
  }

  function syncResChip(): void {
    resChip.textContent = `${store.settings.resolution}p`;
  }
  async function cycleResolution(): Promise<void> {
    const order = ['720', '1080', '1440'] as const;
    const i = order.indexOf(store.settings.resolution as '720' | '1080' | '1440');
    const next = order[(i + 1) % order.length];
    await store.saveSettings({ resolution: next });
    syncResChip();
    toast(`Resolusi foto: ${next} px`, 'info');
    refreshOverlay();
  }

  function layoutOverlay(): void {
    // Kanvas template dan foto hasil memenuhi seluruh layar (sama dengan pratinjau kamera).
    const vRect = viewport.getBoundingClientRect();
    const vw = vRect.width; const vh = vRect.height;
    overlayCanvas.style.left = '0px';
    overlayCanvas.style.top = '0px';
    overlayCanvas.style.width = vw + 'px';
    overlayCanvas.style.height = vh + 'px';
    const dpr = window.devicePixelRatio || 1;
    overlayCanvas.width = Math.round(vw * dpr);
    overlayCanvas.height = Math.round(vh * dpr);
  }

  let overlayRefreshTimer: number | null = null;
  let overlayRefreshPending = false;
  let capturingNow = false;
  window.addEventListener('ft-capture-start', () => { capturingNow = true; });
  window.addEventListener('ft-capture-end', () => { capturingNow = false; refreshOverlay(); });
  function refreshOverlayNow(): void {
    if (capturingNow) return;
    syncResChip();
    const tpl = store.template;
    const now = new Date();
    const code = `FT-${now.getFullYear()}${String(now.getMonth()+1).padStart(2,'0')}${String(now.getDate()).padStart(2,'0')}-${String(now.getHours()).padStart(2,'0')}${String(now.getMinutes()).padStart(2,'0')}${String(now.getSeconds()).padStart(2,'0')}-PREV`;
    const g = geo.snapshot();
    void Promise.all([loadImage(tpl.elements.logo.dataUrl), loadImage(tpl.elements.nameCard.photo)]).then(([logoImg, avatarImg]) => {
      layoutOverlay();
      const ctx = overlayCanvas.getContext('2d');
      if (!ctx) return;
      const dpr = window.devicePixelRatio || 1;
      const cw = overlayCanvas.width / dpr; const ch = overlayCanvas.height / dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      const od = {
        time: now, address: g.address, addressIsManual: tpl.elements.address.preferManual,
        lat: g.lat, lon: g.lon, altitude: g.altitude, accuracy: g.accuracy, weather: g.weather,
        mapImage: g.mapImage, logoImg, avatarImg, photoCode: code,
        hash: verifyOn ? 'pratinjau' : '', syncMarker: store.settings.syncMarker, mockSuspected: g.mockSuspected,
        heading: compass.snapshot().heading,
      };
      drawOverlay(ctx, cw, ch, tpl, od, verifyOn && store.settings.showVerification, store.settings.templateOrientation);
    });
  }

  function refreshOverlay(): void {
    if (overlayRefreshTimer !== null) { overlayRefreshPending = true; return; }
    overlayRefreshTimer = window.setTimeout(() => {
      overlayRefreshTimer = null;
      if (overlayRefreshPending) { overlayRefreshPending = false; refreshOverlayNow(); }
    }, 120);
    refreshOverlayNow();
  }

  setInterval(() => { if (activeTab === 'foto') refreshOverlay(); }, 1000);
  const refreshOnOrientation = () => {
    if (activeTab !== 'foto') return;
    window.requestAnimationFrame(() => refreshOverlay());
    window.setTimeout(() => { if (activeTab === 'foto') refreshOverlay(); }, 120);
    window.setTimeout(() => { if (activeTab === 'foto') refreshOverlay(); }, 320);
    window.setTimeout(() => { if (activeTab === 'foto') refreshOverlay(); }, 640);
  };
  window.addEventListener('resize', refreshOnOrientation);
  window.addEventListener('orientationchange', refreshOnOrientation);
  try {
    const so = (window.screen as unknown as { orientation?: EventTarget }).orientation;
    so?.addEventListener?.('change', refreshOnOrientation);
  } catch { /* ignore */ }
  window.addEventListener('pageshow', refreshOnOrientation);
  layoutOverlay();
  compassOverlayReady = true;

  async function updateThumb(): Promise<void> {
    const photos = await store.listPhotos();
    if (photos.length) {
      const blob = await store.getPhotoBlob(photos[0], 'wm');
      if (blob) thumbImg.src = URL.createObjectURL(blob);
    } else thumbImg.removeAttribute('src');
  }
  store.addEventListener('photos', () => void updateThumb());
  void updateThumb();

  function updateTplMini(): void {
    const nameEl = document.getElementById('tplName');
    if (nameEl) nameEl.textContent = store.template.name;
    const ctx = tplMini.getContext('2d');
    if (!ctx) return;
    tplMini.width = 48; tplMini.height = 32;
    ctx.fillStyle = '#1f2937'; ctx.fillRect(0, 0, 48, 32);
    const g = geo.snapshot();
    if (g.mapImage) ctx.drawImage(g.mapImage, 0, 0, 48, 32);
    else { ctx.fillStyle = 'rgba(255,255,255,.4)'; ctx.font = '10px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('peta', 24, 18); }
  }
  store.addEventListener('template', () => { updateTplMini(); refreshOverlay(); });
  geo.addEventListener('change', () => updateTplMini());
  updateTplMini();

  shutterHandler = () => { void handleShutter(); };
  async function handleShutter(): Promise<void> {
    const timer = store.settings.timer;
    const countdown = document.getElementById('countdown') as HTMLElement;
    if (timer > 0) {
      for (let i = timer; i > 0; i--) {
        countdown.textContent = String(i);
        countdown.classList.add('show');
        await new Promise((r) => setTimeout(r, 1000));
      }
      countdown.classList.remove('show');
    }
    const flashEl = document.getElementById('camFlash') as HTMLElement;
    flashEl.classList.remove('flash'); void flashEl.offsetWidth; flashEl.classList.add('flash');
    if (store.settings.shutterSound) camera.playShutter();
    try {
      const res = await capturePhoto({ kind: 'foto', note: store.settings.pendingNote });
      toast(`Foto tersimpan: ${res.record.code}${res.gallerySaved ? ' (Galeri HP)' : ''}`, 'ok');
      void updateThumb();
    } catch (e) {
      toast(`Gagal menyimpan foto: ${(e as Error).message}`, 'warn');
    }
  }

  function setZoom(z: number): void {
    void camera.setZoom(z);
    zoom1.classList.toggle('active', z === 1);
    zoom2.classList.toggle('active', z === 2);
  }

  function openEditQuick(): void { openEditQuickSheet(); }
  function openTemplatePicker(): void { openTemplatePickerSheet(); }

  // initial
  updateCamMsg();
  syncResChip();
  syncMirrorClass();

  return { root, refreshOverlay };
}

// ---------- reports screen ----------
function buildReportsScreen(): HTMLElement {
  const root = h('section', { class: 'screen', id: 'screen-laporan' });
  const toolbar = h('div', { class: 'toolbar' });
  const exportJson = h('button', { class: 'btn ghost sm', onclick: () => void (async () => { const m = await import('./modules/exporter'); await m.downloadJSON(); })() }, 'Backup JSON');
  const exportCsv = h('button', { class: 'btn ghost sm', onclick: () => void exportReportCSV() }, 'Ekspor CSV');
  const exportHtml = h('button', { class: 'btn ghost sm', onclick: () => void exportReportHTML() }, 'Cetak HTML');
  const exportZip = h('button', { class: 'btn ghost sm', onclick: () => void (async () => { const m = await import('./modules/exporter'); await m.downloadZIP(); })() }, 'Backup ZIP');
  const verifyBtn = h('button', { class: 'btn ghost sm', onclick: () => openVerifySheet() }, 'Verifikasi foto');
  toolbar.append(verifyBtn, exportJson, exportCsv, exportHtml, exportZip);
  const stats = h('div', { class: 'stats', id: 'reportStats' });
  const list = h('div', { class: 'report-list', id: 'reportList' });
  root.append(toolbar, stats, list);
  return root;
}

async function refreshReports(): Promise<void> {
  const list = document.getElementById('reportList');
  const stats = document.getElementById('reportStats');
  if (!list || !stats) return;
  list.innerHTML = '';
  const photos = await store.listPhotos();
  stats.textContent = `${photos.length} foto · ${new Set(photos.map((p) => p.sessionId)).size} sesi`;
  if (photos.length === 0) { list.append(h('div', { class: 'empty' }, 'Belum ada foto. Ambil foto dari tab Foto.')); return; }
  const { groupPhotos } = await import('./modules/exporter');
  const groups = groupPhotos(photos);
  for (const g of groups) {
    const sec = h('section', { class: 'report-group' });
    sec.append(h('h2', null, g.dateLabel));
    for (const loc of g.locations) {
      const locEl = h('div', { class: 'report-loc' });
      locEl.append(h('h3', null, loc.label));
      const grid = h('div', { class: 'photo-grid' });
      for (const p of loc.photos) {
        const card = h('div', { class: 'photo-card' });
        const img = h('img', { src: p.thumb, alt: p.code }) as HTMLImageElement;
        const meta = h('div', { class: 'photo-meta' },
          h('strong', null, p.code),
          h('div', { class: 'muted' }, new Date(p.createdAt).toLocaleTimeString('id-ID', { hour12: false })),
          h('div', { class: 'muted small' }, p.address || '—'),
          p.note ? h('div', { class: 'note' }, p.note) : null
        );
        const actions = h('div', { class: 'card-actions' });
        const viewBtn = h('button', { class: 'iconbtn sm', title: 'Lihat', onclick: () => openPhotoViewer(p) }, icon('photo', 16));
        const noteBtn = h('button', { class: 'iconbtn sm', title: 'Catatan', onclick: () => void editPhotoNote(p) }, icon('edit', 16));
        const delBtn = h('button', { class: 'iconbtn sm danger', title: 'Hapus', onclick: () => void deletePhotoConfirm(p) }, icon('trash', 16));
        actions.append(viewBtn, noteBtn, delBtn);
        card.append(img, meta, actions);
        grid.append(card);
      }
      locEl.append(grid);
      sec.append(locEl);
    }
    list.append(sec);
  }
}

async function exportReportCSV(): Promise<void> {
  const photos = await store.listPhotos();
  const m = await import('./modules/exporter');
  const csv = m.photosToCSV(photos);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `fototime-laporan-${new Date().toISOString().slice(0, 10)}.csv`);
}

async function exportReportHTML(): Promise<void> {
  const photos = await store.listPhotos();
  const m = await import('./modules/exporter');
  m.downloadHTMLReport(photos);
}

async function editPhotoNote(p: import('./types').PhotoRecord): Promise<void> {
  const v = await promptDialog('Catatan foto', 'Catatan singkat', p.note, 'Tulis catatan...');
  if (v === null) return;
  const photos = await store.listPhotos();
  const rec = photos.find((x) => x.id === p.id);
  if (!rec) return;
  rec.note = v;
  const wm = await store.getPhotoBlob(rec, 'wm');
  const orig = await store.getPhotoBlob(rec, 'orig');
  if (wm) {
    // Catatan ikut dihitung dalam hash, jadi hitung ulang setelah catatan diubah.
    const imgHash = await sha256Hex(wm);
    rec.hash = await computePhotoHashFromImageHash(imgHash, photoRecordToVerificationMeta(rec));
  }
  await store.savePhoto(rec, wm!, orig);
  await refreshReports();
  toast('Catatan disimpan', 'ok');
}

async function deletePhotoConfirm(p: import('./types').PhotoRecord): Promise<void> {
  const ok = await confirmDialog({ title: 'Hapus foto?', message: `Hapus ${p.code}? File lokal akan dihapus permanen.`, danger: true, confirmText: 'Hapus' });
  if (!ok) return;
  await store.deletePhoto(p.id);
  await store.addAudit('photo-delete', `Foto ${p.code} dihapus`);
  await refreshReports();
  toast('Foto dihapus', 'ok');
}

// ---------- video screen ----------
let videoRecorder: import('./modules/camera').VideoRecorder | null = null;
let recording = false;
let recordingStart = 0;
let recTimer: number | null = null;

function buildVideoScreen(): HTMLElement {
  const root = h('section', { class: 'screen', id: 'screen-video' });
  const previewWrap = h('div', { class: 'video-preview-wrap' });
  const v = h('video', { class: 'video-preview', autoplay: true, playsinline: true, muted: true }) as HTMLVideoElement;
  previewWrap.append(v);
  const controls = h('div', { class: 'video-controls' });
  const recBtn = h('button', { class: 'rec-btn', id: 'recBtn', onclick: () => void toggleRecording() }, icon('play', 22), ' Mulai Rekam');
  const overlayToggle = h('label', { class: 'toggle' }, h('input', { type: 'checkbox', id: 'videoOverlayToggle', checked: true }), ' Tanam watermark');
  const status = h('div', { class: 'muted', id: 'recStatus' }, 'Siap merekam');
  controls.append(recBtn, overlayToggle, status);
  const list = h('div', { class: 'video-list', id: 'videoList' });
  root.append(previewWrap, controls, h('h3', { class: 'section-title' }, 'Riwayat Video'), list);
  (root as HTMLElement & { _video: HTMLVideoElement })._video = v;
  return root;
}

async function ensureCameraForVideo(): Promise<void> {
  const root = screenEls['video'] as (HTMLElement & { _video?: HTMLVideoElement }) | undefined;
  if (!root?._video) return;
  if (!camera.isRunning) await camera.start('environment');
  root._video.srcObject = camera.stream;
  try { await root._video.play(); } catch { /* */ }
}

async function toggleRecording(): Promise<void> {
  const btn = document.getElementById('recBtn') as HTMLButtonElement;
  const status = document.getElementById('recStatus') as HTMLElement;
  const overlayToggle = document.getElementById('videoOverlayToggle') as HTMLInputElement;
  const root = screenEls['video'] as (HTMLElement & { _video?: HTMLVideoElement }) | undefined;
  const v = root?._video;
  if (!v) return;
  if (!recording) {
    if (!camera.isRunning) await camera.start('environment');
    v.srcObject = camera.stream;
    try { await v.play(); } catch { /* */ }
    const dims = { w: v.videoWidth || 1280, h: v.videoHeight || 720 };
    const { VideoRecorder } = await import('./modules/camera');
    videoRecorder = new VideoRecorder();
    const hasOverlay = overlayToggle.checked;
    const tpl = store.template;
    const logoImg = await loadImage(tpl.elements.logo.dataUrl);
    const avatarImg = await loadImage(tpl.elements.nameCard.photo);
    await videoRecorder.start(v, camera.stream, {
      width: dims.w, height: dims.h, fps: 30,
      getFrame: () => {
        const now = new Date();
        const g = geo.snapshot();
        return {
          filter: cameraFilterCss(store.settings.filter),
          mirror: store.settings.mirrorFront && camera.facing === 'user',
          zoom: camera.zoom,
          overlay: hasOverlay ? (ctx, w, h) => {
            const code = `FT-${now.getTime()}`;
            const od = {
              time: now, address: g.address, addressIsManual: tpl.elements.address.preferManual,
              lat: g.lat, lon: g.lon, altitude: g.altitude, accuracy: g.accuracy, weather: g.weather,
              mapImage: g.mapImage, logoImg, avatarImg, photoCode: code,
              hash: '', syncMarker: store.settings.syncMarker, mockSuspected: g.mockSuspected,
              heading: compass.snapshot().heading,
            };
            drawOverlay(ctx, w, h, tpl, od, false, store.settings.templateOrientation);
          } : null,
        };
      },
    });
    recording = true;
    recordingStart = Date.now();
    btn.innerHTML = ''; btn.append(icon('stop', 22)); btn.append(document.createTextNode(' Hentikan'));
    btn.classList.add('recording');
    status.textContent = 'Merekam…';
    recTimer = window.setInterval(() => {
      const s = Math.floor((Date.now() - recordingStart) / 1000);
      status.textContent = `Merekam… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }, 500);
  } else {
    if (!videoRecorder) return;
    try {
      const res = await videoRecorder.stop();
      recording = false;
      if (recTimer) { clearInterval(recTimer); recTimer = null; }
      btn.innerHTML = ''; btn.append(icon('play', 22)); btn.append(document.createTextNode(' Mulai Rekam'));
      btn.classList.remove('recording');
      status.textContent = 'Menyimpan…';
      const code = `FTV-${new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)}`;
      const thumb = await makeVideoThumb(res.blob);
      const rec = {
        id: `vd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        code, createdAt: Date.now(), durationMs: res.durationMs, size: res.blob.size,
        mime: res.mime, width: res.width, height: res.height, hasOverlay: overlayToggle.checked,
        thumb, sessionId: store.settings.sessionId,
        createdBy: store.settings.operatorName?.trim() || store.settings.deviceId,
        syncStatus: (store.settings.syncEndpoint?.trim() ? 'queued' : 'local') as 'local' | 'queued' | 'synced',
      };
      await store.saveVideo(rec, res.blob, thumb);
      await store.addAudit('video-capture', `Video ${code} disimpan`);
      if (store.settings.syncEndpoint?.trim()) {
        const { syncQueue } = await import('./modules/sync-queue');
        await syncQueue.enqueue('photo-meta', { id: rec.id, code, createdAt: rec.createdAt });
      }
      status.textContent = 'Tersimpan';
      toast(`Video tersimpan: ${code}`, 'ok');
      await refreshVideos();
    } catch (e) {
      toast(`Gagal menyimpan video: ${(e as Error).message}`, 'warn');
      status.textContent = 'Gagal';
    }
  }
}

async function makeVideoThumb(blob: Blob): Promise<string> {
  try {
    const v = document.createElement('video');
    v.src = URL.createObjectURL(blob);
    v.muted = true;
    await new Promise<void>((resolve) => { v.onloadeddata = () => resolve(); v.onerror = () => resolve(); });
    const c = document.createElement('canvas');
    c.width = 240; c.height = 135;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(v, 0, 0, c.width, c.height);
    URL.revokeObjectURL(v.src);
    return c.toDataURL('image/jpeg', 0.7);
  } catch { return ''; }
}

async function refreshVideos(): Promise<void> {
  const list = document.getElementById('videoList');
  if (!list) return;
  list.innerHTML = '';
  const vids = await store.listVideos();
  if (vids.length === 0) { list.append(h('div', { class: 'empty' }, 'Belum ada video.')); return; }
  for (const v of vids) {
    const card = h('div', { class: 'video-card' });
    const img = h('img', { src: v.thumb, alt: v.code }) as HTMLImageElement;
    const meta = h('div', { class: 'photo-meta' },
      h('strong', null, v.code),
      h('div', { class: 'muted' }, new Date(v.createdAt).toLocaleString('id-ID')),
      h('div', { class: 'muted small' }, `${Math.round(v.durationMs / 1000)}s · ${formatBytes(v.size)}${v.hasOverlay ? ' · watermark' : ''}`)
    );
    const actions = h('div', { class: 'card-actions' });
    const playBtn = h('button', { class: 'iconbtn sm', title: 'Putar', onclick: () => void playVideo(v) }, icon('play', 16));
    const dlBtn = h('button', { class: 'iconbtn sm', title: 'Unduh', onclick: () => void downloadVideo(v) }, icon('download', 16));
    const delBtn = h('button', { class: 'iconbtn sm danger', title: 'Hapus', onclick: () => void deleteVideoConfirm(v) }, icon('trash', 16));
    actions.append(playBtn, dlBtn, delBtn);
    card.append(img, meta, actions);
    list.append(card);
  }
}

async function playVideo(v: import('./types').VideoRecord): Promise<void> {
  const blob = await store.getVideoBlob(v);
  if (!blob) { toast('File video tidak ditemukan', 'warn'); return; }
  const url = URL.createObjectURL(blob);
  const w = window.open('', '_blank');
  if (w) w.document.write(`<video src="${url}" controls autoplay style="max-width:100%;max-height:100vh"></video>`);
  else { const a = h('a', { href: url, download: `${v.code}.webm` }); document.body.append(a); a.click(); a.remove(); }
}

async function downloadVideo(v: import('./types').VideoRecord): Promise<void> {
  const blob = await store.getVideoBlob(v);
  if (!blob) { toast('File tidak ditemukan', 'warn'); return; }
  downloadBlob(blob, `${v.code}.webm`);
}

async function deleteVideoConfirm(v: import('./types').VideoRecord): Promise<void> {
  const ok = await confirmDialog({ title: 'Hapus video?', message: `Hapus ${v.code}?`, danger: true, confirmText: 'Hapus' });
  if (!ok) return;
  await store.deleteVideo(v.id);
  await store.addAudit('video-delete', `Video ${v.code} dihapus`);
  await refreshVideos();
  toast('Video dihapus', 'ok');
}

// ---------- attendance screen ----------
function buildAttendanceScreen(): HTMLElement {
  const root = h('section', { class: 'screen', id: 'screen-absensi' });
  const info = h('div', { class: 'att-info', id: 'attInfo' });
  const actions = h('div', { class: 'att-actions' });
  const inBtn = h('button', { class: 'btn primary', onclick: () => void doAttendance('in') }, icon('attendance', 18), ' Check-in');
  const outBtn = h('button', { class: 'btn ghost', onclick: () => void doAttendance('out') }, icon('back', 18), ' Check-out');
  actions.append(inBtn, outBtn);
  const list = h('div', { class: 'att-list', id: 'attList' });
  root.append(info, actions, h('h3', { class: 'section-title' }, 'Riwayat Absensi'), list);
  return root;
}

async function refreshAttendance(): Promise<void> {
  const list = document.getElementById('attList');
  const info = document.getElementById('attInfo');
  if (!list || !info) return;
  const g = geo.snapshot();
  info.textContent = g.lat !== null ? `Lokasi saat ini: ${g.address || g.lat.toFixed(5) + ', ' + g.lon?.toFixed(5)} (±${Math.round(g.accuracy ?? 0)} m)` : 'Lokasi belum tersedia. Tekan cek lokasi.';
  list.innerHTML = '';
  const recs = await store.listAttendance();
  if (recs.length === 0) { list.append(h('div', { class: 'empty' }, 'Belum ada absensi.')); return; }
  for (const r of recs) {
    const card = h('div', { class: 'att-card' });
    const photos = await store.listPhotos();
    const p = photos.find((x) => x.id === r.photoId);
    if (p) {
      const b = await store.getPhotoBlob(p, 'wm');
      if (b) card.append(h('img', { src: URL.createObjectURL(b), alt: r.id, class: 'att-thumb' }));
    }
    const meta = h('div', { class: 'photo-meta' },
      h('strong', null, r.type === 'in' ? 'Check-in' : 'Check-out'),
      h('div', { class: 'muted' }, new Date(r.createdAt).toLocaleString('id-ID')),
      h('div', { class: 'muted small' }, r.address || '—'),
      r.note ? h('div', { class: 'note' }, r.note) : null
    );
    const del = h('button', { class: 'iconbtn sm danger', title: 'Hapus', onclick: () => void deleteAttConfirm(r) }, icon('trash', 16));
    card.append(meta, del);
    list.append(card);
  }
}

async function doAttendance(type: 'in' | 'out'): Promise<void> {
  try {
    if (!camera.isRunning) await camera.start('environment');
    await new Promise((r) => setTimeout(r, 300));
    const res = await capturePhoto({ kind: 'absensi', tagOverride: `ABSENSI · ${type === 'in' ? 'CHECK-IN' : 'CHECK-OUT'}`, note: `${type === 'in' ? 'Check-in' : 'Check-out'} ${new Date().toLocaleString('id-ID')}` });
    const rec = {
      id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type, createdAt: Date.now(),
      lat: res.record.lat, lon: res.record.lon, accuracy: res.record.accuracy,
      address: res.record.address, photoId: res.record.id, note: res.record.note,
      createdBy: store.settings.operatorName?.trim() || store.settings.deviceId,
    };
    await store.addAttendance(rec);
    toast(`${type === 'in' ? 'Check-in' : 'Check-out'} tersimpan`, 'ok');
    await refreshAttendance();
  } catch (e) {
    toast(`Gagal absensi: ${(e as Error).message}`, 'warn');
  }
}

async function deleteAttConfirm(r: import('./types').AttendanceRecord): Promise<void> {
  const ok = await confirmDialog({ title: 'Hapus absensi?', message: 'Hapus catatan ini?', danger: true, confirmText: 'Hapus' });
  if (!ok) return;
  await store.deleteAttendance(r.id);
  await store.addAudit('attendance-delete', `Absensi ${r.id} dihapus`);
  await refreshAttendance();
}

// ---------- checklist screen ----------
function buildChecklistScreen(): HTMLElement {
  const root = h('section', { class: 'screen', id: 'screen-checklist' });
  const toolbar = h('div', { class: 'toolbar' });
  const addBtn = h('button', { class: 'btn primary sm', onclick: () => void createChecklist() }, icon('plus', 16), ' Daftar baru');
  toolbar.append(addBtn);
  const list = h('div', { class: 'checklist-list', id: 'checklistList' });
  root.append(toolbar, list);
  return root;
}

async function refreshChecklists(): Promise<void> {
  const list = document.getElementById('checklistList');
  if (!list) return;
  list.innerHTML = '';
  const recs = await store.listChecklists();
  if (recs.length === 0) { list.append(h('div', { class: 'empty' }, 'Belum ada daftar periksa.')); return; }
  for (const c of recs) {
    const card = h('div', { class: 'check-card' });
    const title = h('div', { class: 'check-title' }, h('strong', null, c.title), h('span', { class: 'muted small' }, new Date(c.updatedAt).toLocaleString('id-ID')));
    const items = h('div', { class: 'check-items' });
    for (const it of c.items) {
      const row = h('label', { class: 'check-row' });
      const cb = h('input', { type: 'checkbox', checked: it.done, onchange: (e: Event) => void toggleCheckItem(c, it.id, (e.target as HTMLInputElement).checked) });
      const lbl = h('span', { class: it.done ? 'done' : '' }, it.label);
      row.append(cb, lbl);
      if (it.note) row.append(h('span', { class: 'muted small' }, ` — ${it.note}`));
      items.append(row);
    }
    const foot = h('div', { class: 'check-foot' },
      h('span', { class: 'muted small' }, `${c.items.filter((i) => i.done).length}/${c.items.length}`),
      h('button', { class: 'iconbtn sm danger', title: 'Hapus', onclick: () => void deleteCheckConfirm(c) }, icon('trash', 16))
    );
    card.append(title, items, foot);
    list.append(card);
  }
}

async function createChecklist(): Promise<void> {
  const title = await promptDialog('Daftar periksa baru', 'Judul', '', 'Mis. Inspeksi Lokasi');
  if (!title) return;
  const itemsRaw = await promptDialog('Item pemeriksaan', 'Item (pisahkan dengan koma)', '', 'Kebersihan, Dokumentasi, Keselamatan');
  const items = (itemsRaw ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((label, i) => ({ id: `it_${i}`, label, done: false, note: '' }));
  const rec = { id: `cl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, title, createdAt: Date.now(), updatedAt: Date.now(), sessionId: store.settings.sessionId, items, createdBy: store.settings.operatorName?.trim() || store.settings.deviceId };
  await store.addChecklist(rec);
  await refreshChecklists();
  toast('Daftar periksa dibuat', 'ok');
}

async function toggleCheckItem(c: import('./types').ChecklistRecord, itemId: string, done: boolean): Promise<void> {
  const it = c.items.find((x) => x.id === itemId);
  if (it) it.done = done;
  await store.updateChecklist(c);
  await refreshChecklists();
}

async function deleteCheckConfirm(c: import('./types').ChecklistRecord): Promise<void> {
  const ok = await confirmDialog({ title: 'Hapus daftar?', message: `Hapus "${c.title}"?`, danger: true, confirmText: 'Hapus' });
  if (!ok) return;
  await store.deleteChecklist(c.id);
  await store.addAudit('checklist-delete', `Daftar ${c.title} dihapus`);
  await refreshChecklists();
}

// ---------- drawer ----------
function openDrawer(): void {
  const overlay = h('div', { class: 'drawer-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) overlay.remove(); } });
  const drawer = h('aside', { class: 'drawer' });
  const head = h('div', { class: 'drawer-head' }, h('h2', null, 'FotoTime'), h('button', { class: 'iconbtn', onclick: () => overlay.remove() }, icon('close', 20)));
  drawer.append(head);
  const body = h('div', { class: 'drawer-body' });

  body.append(sectionTitle('Kamera'));
  body.append(rowSelect('Timer', 'timer', [['0', 'Nonaktif'], ['3', '3 detik'], ['5', '5 detik'], ['10', '10 detik']]));
  body.append(rowSelect('Filter', 'filter', [['none', 'Normal'], ['cerah', 'Cerah'], ['kontras', 'Kontras'], ['hangat', 'Hangat'], ['dingin', 'Dingin'], ['kecantikan', 'Kecantikan']]));
  body.append(rowSelect('Resolusi', 'resolution', [['720', '720 px'], ['1080', '1080 px'], ['1440', '1440 px']]));
  body.append(rowSwitch('Mode Cermin (kamera depan)', 'mirrorFront'));
  body.append(rowSwitch('Garis Kisi', 'grid'));
  body.append(rowSwitch('Suara Kamera', 'shutterSound'));
  body.append(rowSelect('Orientasi Template', 'templateOrientation', [['auto', 'Otomatis'], ['portrait', 'Potret'], ['landscape', 'Lanskap']]));

  body.append(sectionTitle('Penyimpanan & Verifikasi'));
  if (canSaveToGallery()) {
    body.append(rowSelect('Simpan foto ke', 'photoDest', [['gallery', 'Aplikasi + Galeri HP'], ['app', 'Aplikasi saja']]));
  }
  body.append(rowSwitch('Simpan Foto Asli Otomatis', 'saveOriginal'));
  body.append(rowSwitch('Tampilkan Stempel Verifikasi', 'showVerification'));
  body.append(h('button', { class: 'btn ghost full', onclick: () => { overlay.remove(); openVerifySheet(); } }, 'Verifikasi keaslian foto'));

  body.append(sectionTitle('Operator & Proyek'));
  const opName = h('input', { class: 'input', value: store.settings.operatorName, placeholder: 'Nama operator', oninput: (e: Event) => void store.saveSettings({ operatorName: (e.target as HTMLInputElement).value }) }) as HTMLInputElement;
  const opRole = h('input', { class: 'input', value: store.settings.operatorRole, placeholder: 'Peran', oninput: (e: Event) => void store.saveSettings({ operatorRole: (e.target as HTMLInputElement).value }) }) as HTMLInputElement;
  const projectName = h('input', { class: 'input', value: store.settings.projectName, placeholder: 'Nama proyek', oninput: (e: Event) => void store.saveSettings({ projectName: (e.target as HTMLInputElement).value }) }) as HTMLInputElement;
  const syncEndpoint = h('input', { class: 'input', value: store.settings.syncEndpoint, placeholder: 'https://.../sync', oninput: (e: Event) => void store.saveSettings({ syncEndpoint: (e.target as HTMLInputElement).value }) }) as HTMLInputElement;
  body.append(
    h('label', { class: 'field' }, h('span', null, 'Nama operator'), opName),
    h('label', { class: 'field' }, h('span', null, 'Peran'), opRole),
    h('label', { class: 'field' }, h('span', null, 'Proyek'), projectName),
    h('label', { class: 'field' }, h('span', null, 'Endpoint sync (opsional)'), syncEndpoint),
    h('button', { class: 'btn ghost full', onclick: async () => {
      const { syncQueue } = await import('./modules/sync-queue');
      await syncQueue.init();
      const r = await syncQueue.process();
      toast(`Sync selesai: ${r.done} ok, ${r.failed} gagal`, r.failed ? 'warn' : 'ok');
    } }, 'Sync sekarang')
  );

  body.append(sectionTitle('Aksesibilitas & Satu Tangan'));
  body.append(rowSwitch('Kontras tinggi', 'highContrast'));
  body.append(rowSwitch('Tombol besar', 'largeTargets'));
  body.append(rowSwitch('Mode satu tangan', 'oneHandMode'));
  body.append(rowSwitch('Shutter suara (voice)', 'voiceShutter'));
  // apply on change
  body.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('change', () => applyAccessibility());
  });

  body.append(sectionTitle('Data Lokal'));
  const backupJson = h('button', { class: 'btn ghost full', onclick: () => void (async () => { const m = await import('./modules/exporter'); await m.downloadJSON(); })() }, 'Backup JSON');
  const backupZip = h('button', { class: 'btn ghost full', onclick: () => void (async () => { const m = await import('./modules/exporter'); await m.downloadZIP(); })() }, 'Backup ZIP (.zip)');
  const restoreInput = h('input', { type: 'file', accept: '.json,.zip', style: { display: 'none' }, onchange: (e: Event) => void handleRestore(e) }) as HTMLInputElement;
  const restoreBtn = h('button', { class: 'btn ghost full', onclick: () => restoreInput.click() }, 'Pulihkan dari file');
  const resetBtn = h('button', { class: 'btn danger full', onclick: () => void handleReset() }, 'Reset semua data');
  const integrityBtn = h('button', { class: 'btn ghost full', onclick: async () => {
    const r = await store.verifyIntegrity();
    toast(`Integritas: ${r.photosOk}/${r.photosTotal} foto, ${r.videosOk}/${r.videosTotal} video OK${r.photoIssues.length || r.videoIssues.length ? ' (ada masalah)' : ''}`, (r.photoIssues.length || r.videoIssues.length) ? 'warn' : 'ok');
  } }, 'Verifikasi integritas');
  const offlineMapBtn = h('button', { class: 'btn ghost full', onclick: async () => {
    const g = geo.snapshot();
    if (g.lat === null || g.lon === null) { toast('Lokasi belum tersedia', 'warn'); return; }
    toast('Menyimpan cache peta…', 'info');
    const r = await geo.prefetchOffline(g.lat, g.lon);
    toast(`Cache peta selesai: ${r.tiles} ubin`, 'ok');
  } }, 'Cache peta offline');
  const auditBtn = h('button', { class: 'btn ghost full', onclick: async () => {
    const logs = await store.listAudit(20);
    const msg = logs.length ? logs.map((a) => `${new Date(a.createdAt).toLocaleString('id-ID')} · ${a.actor} · ${a.action}: ${a.detail}`).join('\n') : 'Belum ada log audit.';
    alert(msg);
  } }, 'Lihat log audit');
  body.append(backupJson, backupZip, restoreBtn, restoreInput, resetBtn, integrityBtn, offlineMapBtn, auditBtn);

  body.append(sectionTitle('Tentang'));
  const est = h('div', { class: 'muted small', id: 'storageEst' }, 'Menghitung penyimpanan…');
  body.append(est, h('p', { class: 'muted small' }, 'Tanpa akun, iklan, langganan, atau cloud. Semua data tersimpan di perangkat ini.'));
  void store.storageEstimate().then((e) => { est.textContent = `Penyimpanan: ${formatBytes(e.usage)} / ${formatBytes(e.quota)}`; });

  drawer.append(body);
  overlay.append(drawer);
  document.body.append(overlay);
}

function sectionTitle(t: string): HTMLElement { return h('h3', { class: 'drawer-section' }, t); }

function rowSelect(label: string, key: string, options: [string, string][]): HTMLElement {
  const sel = h('select', { class: 'select', onchange: (e: Event) => { void handleSettingChange(key, (e.target as HTMLSelectElement).value); } });
  for (const [v, l] of options) {
    const opt = h('option', { value: v }, l) as HTMLOptionElement;
    if (String((store.settings as unknown as Record<string, unknown>)[key]) === v) opt.selected = true;
    sel.append(opt);
  }
  return h('div', { class: 'setting-row' }, h('span', null, label), sel);
}

function rowSwitch(label: string, key: string): HTMLElement {
  const cb = h('input', { type: 'checkbox', checked: Boolean((store.settings as unknown as Record<string, unknown>)[key]), onchange: (e: Event) => { void handleSettingChange(key, (e.target as HTMLInputElement).checked); } }) as HTMLInputElement;
  return h('label', { class: 'setting-row switch-row' }, h('span', null, label), cb);
}

async function handleSettingChange(key: string, value: unknown): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (key === 'timer') patch.timer = Number(value); else patch[key] = value;
  await store.saveSettings(patch as never);
  if (key === 'grid' || key === 'filter' || key === 'ratio' || key === 'resolution' || key === 'mirrorFront') camScreen?.refreshOverlay();
  if (key === 'highContrast' || key === 'largeTargets' || key === 'oneHandMode' || key === 'voiceShutter') applyAccessibility();
  toast('Pengaturan disimpan', 'ok');
}

async function handleRestore(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const ok = await confirmDialog({ title: 'Pulihkan data?', message: `Pulihkan dari "${file.name}"? Data saat ini akan ditimpa.`, danger: true, confirmText: 'Pulihkan' });
  if (!ok) { input.value = ''; return; }
  const res = await store.restoreFromFile(file);
  if (res.ok) {
    await store.addAudit('restore', `Pulihkan dari ${file.name}`);
    try {
      const r = await store.verifyIntegrity();
      toast(`Pulihkan selesai. Integritas: ${r.photosOk}/${r.photosTotal} foto, ${r.videosOk}/${r.videosTotal} video OK`, (r.photoIssues.length || r.videoIssues.length) ? 'warn' : 'ok');
    } catch { toast(res.message, 'ok'); }
  } else toast(res.message, 'warn');
  input.value = '';
  if (res.ok) location.reload();
}

async function handleReset(): Promise<void> {
  const ok = await confirmDialog({ title: 'Reset semua data?', message: 'Semua foto, video, absensi, checklist, template, dan pengaturan akan dihapus permanen. Lanjutkan?', danger: true, confirmText: 'Ya, hapus semua' });
  if (!ok) return;
  await store.addAudit('reset-all', 'Reset semua data');
  await store.resetAll();
  toast('Data direset', 'ok');
  location.reload();
}

async function refreshGps(): Promise<void> {
  geo.refresh();
  toast('Memperbarui lokasi GPS…', 'info');
}

function formatCoord(v: number | null): string {
  return v === null ? '—' : v.toFixed(6);
}

function openLocationSheet(): void {
  const overlay = h('div', { class: 'sheet-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) overlay.remove(); } });
  const sheet = h('div', { class: 'sheet tall' });
  sheet.append(h('div', { class: 'sheet-handle' }), h('h3', { class: 'sheet-title' }, 'Akurasi Lokasi'));

  const info = h('div', { class: 'loc-info' });
  const updateInfo = () => {
    const s = geo.snapshot();
    info.innerHTML = '';
    info.append(
      h('div', null, `Status: ${s.status}`),
      h('div', null, `Lat: ${formatCoord(s.lat)}  Lon: ${formatCoord(s.lon)}`),
      h('div', null, `Akurasi: ${s.accuracy !== null ? `±${Math.round(s.accuracy)} m` : '—'}`),
      h('div', null, `Alamat: ${s.address || '—'}`),
      s.mockSuspected ? h('div', { style: { color: '#f59e0b' } }, `Peringatan: ${s.mockReason || 'mock suspected'}`) : h('div', null)
    );
  };
  updateInfo();
  const off = () => updateInfo();
  geo.addEventListener('change', off);

  const btnRow = h('div', { class: 'btn-row' });
  const refreshBtn = h('button', { class: 'btn ghost', onclick: () => { void refreshGps(); } }, 'Perbarui GPS');
  const avgBtn = h('button', { class: 'btn ghost', onclick: async () => {
    avgBtn.disabled = true;
    avgBtn.textContent = 'Menghitung…';
    try { await geo.averagePosition(5); toast('Rata-rata pembacaan GPS selesai', 'ok'); }
    catch (e) { toast(`Gagal: ${(e as Error).message}`, 'warn'); }
    avgBtn.disabled = false;
    avgBtn.textContent = 'Rata-rata 5 pembacaan';
  } }, 'Rata-rata 5 pembacaan');
  const pinBtn = h('button', { class: 'btn primary', onclick: () => { overlay.remove(); openMapPickerSheet(); } }, 'Pin manual di peta');
  btnRow.append(refreshBtn, avgBtn, pinBtn);

  const note = h('div', { class: 'muted small' }, 'Rata-rata beberapa pembacaan GPS dapat meningkatkan akurasi. Pin manual dipakai jika geocoder kurang lengkap.');

  sheet.append(info, btnRow, note);
  const closeBtn = h('button', { class: 'btn primary full', onclick: () => overlay.remove(), style: { marginTop: '12px' } }, 'Selesai');
  sheet.append(closeBtn);
  overlay.append(sheet);
  document.body.append(overlay);
}

function pixelToLatLng(x: number, y: number, w: number, h: number, centerLat: number, centerLon: number, zoom: number): { lat: number; lon: number } {
  const n = 2 ** zoom;
  const world = 256 * n;
  const latRad = (centerLat * Math.PI) / 180;
  const cx = ((centerLon + 180) / 360) * world;
  const cy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * world;
  const left = cx - w / 2;
  const top = cy - h / 2;
  const wx = left + x;
  const wy = top + y;
  const lon = (wx / world) * 360 - 180;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - (2 * wy) / world)));
  return { lat, lon };
}

async function renderPickerMap(canvas: HTMLCanvasElement, centerLat: number, centerLon: number, markerLat: number, markerLon: number, zoom: number): Promise<void> {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = canvas.width; const H = canvas.height;
  ctx.fillStyle = '#1f2937'; ctx.fillRect(0, 0, W, H);
  const n = 2 ** zoom;
  const world = 256 * n;
  const latRad = (centerLat * Math.PI) / 180;
  const cx = ((centerLon + 180) / 360) * world;
  const cy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * world;
  const left = cx - W / 2;
  const top = cy - H / 2;
  const tx0 = Math.floor(left / 256);
  const ty0 = Math.floor(top / 256);
  const tx1 = Math.floor((left + W) / 256);
  const ty1 = Math.floor((top + H) / 256);
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      if (ty < 0 || ty >= n) continue;
      const img = await geo.getTile(zoom, tx, ty);
      const dx = tx * 256 - left;
      const dy = ty * 256 - top;
      if (img) ctx.drawImage(img, dx, dy, 256, 256);
      else { ctx.fillStyle = '#334155'; ctx.fillRect(dx, dy, 256, 256); }
    }
  }
  // marker
  const mLatRad = (markerLat * Math.PI) / 180;
  const mx = ((markerLon + 180) / 360) * world;
  const my = ((1 - Math.log(Math.tan(mLatRad) + 1 / Math.cos(mLatRad)) / Math.PI) / 2) * world;
  const px = mx - left; const py = my - top;
  ctx.save();
  ctx.strokeStyle = 'rgba(251,191,36,.6)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.moveTo(0, py); ctx.lineTo(W, py); ctx.stroke();
  ctx.fillStyle = 'rgba(15,23,42,.75)'; ctx.beginPath(); ctx.arc(px, py, 8, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(px, py, 8, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#fbbf24'; ctx.beginPath(); ctx.arc(px, py, 3, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  ctx.font = '10px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,.7)';
  ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  ctx.fillText('© OpenStreetMap contributors', 6, H - 4);
}

function openMapPickerSheet(): void {
  const s0 = geo.snapshot();
  let centerLat = s0.lat ?? -6.2;
  let centerLon = s0.lon ?? 106.816666;
  let markerLat = centerLat;
  let markerLon = centerLon;
  let zoom = 16;

  const overlay = h('div', { class: 'sheet-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) overlay.remove(); } });
  const sheet = h('div', { class: 'sheet tall' });
  sheet.append(h('div', { class: 'sheet-handle' }), h('h3', { class: 'sheet-title' }, 'Pin Manual di Peta'));

  const canvas = h('canvas', { width: 320, height: 320, style: { width: '100%', maxWidth: '360px', height: '320px', borderRadius: '10px', touchAction: 'none', cursor: 'crosshair', background: '#1f2937' } }) as HTMLCanvasElement;
  const coordText = h('div', { class: 'muted small' }, `Lat: ${markerLat.toFixed(6)}, Lon: ${markerLon.toFixed(6)}`);
  const zoomRow = h('div', { class: 'btn-row' });
  const zOut = h('button', { class: 'btn ghost sm', onclick: () => { zoom = Math.max(12, zoom - 1); void renderPickerMap(canvas, centerLat, centerLon, markerLat, markerLon, zoom); } }, '−');
  const zIn = h('button', { class: 'btn ghost sm', onclick: () => { zoom = Math.min(19, zoom + 1); void renderPickerMap(canvas, centerLat, centerLon, markerLat, markerLon, zoom); } }, '+');
  const resetBtn = h('button', { class: 'btn ghost sm', onclick: () => {
    const s = geo.snapshot();
    centerLat = s.lat ?? centerLat; centerLon = s.lon ?? centerLon; markerLat = centerLat; markerLon = centerLon;
    coordText.textContent = `Lat: ${markerLat.toFixed(6)}, Lon: ${markerLon.toFixed(6)}`;
    void renderPickerMap(canvas, centerLat, centerLon, markerLat, markerLon, zoom);
  } }, 'Posisi GPS');
  zoomRow.append(zOut, zIn, resetBtn);

  canvas.addEventListener('click', (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (canvas.width / rect.width);
    const y = (e.clientY - rect.top) * (canvas.height / rect.height);
    const ll = pixelToLatLng(x, y, canvas.width, canvas.height, centerLat, centerLon, zoom);
    centerLat = ll.lat; centerLon = ll.lon; markerLat = ll.lat; markerLon = ll.lon;
    coordText.textContent = `Lat: ${markerLat.toFixed(6)}, Lon: ${markerLon.toFixed(6)}`;
    void renderPickerMap(canvas, centerLat, centerLon, markerLat, markerLon, zoom);
  });

  const btnRow = h('div', { class: 'btn-row' });
  const applyBtn = h('button', { class: 'btn primary', onclick: () => {
    geo.setManualPosition(markerLat, markerLon);
    toast('Posisi manual diterapkan', 'ok');
    overlay.remove();
  } }, 'Gunakan posisi ini');
  const cancelBtn = h('button', { class: 'btn ghost', onclick: () => overlay.remove() }, 'Batal');
  btnRow.append(applyBtn, cancelBtn);

  sheet.append(canvas, coordText, zoomRow, btnRow,
    h('div', { class: 'muted small' }, 'Ketuk peta untuk memilih lokasi. Gunakan tombol +/− untuk zoom.'));
  overlay.append(sheet);
  document.body.append(overlay);
  void renderPickerMap(canvas, centerLat, centerLon, markerLat, markerLon, zoom);
}

// ---------- edit quick ----------
function openEditQuickSheet(): void {
  const overlay = h('div', { class: 'sheet-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) overlay.remove(); } });
  const sheet = h('div', { class: 'sheet' });
  sheet.append(h('div', { class: 'sheet-handle' }), h('h3', { class: 'sheet-title' }, 'Edit Cepat'));
  const tpl = store.template;

  const togStyled = makeToggle('Teks Bergaya', tpl.elements.styledText.enabled, (v) => { tpl.elements.styledText.enabled = v; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); });
  const togTag = makeToggle('Tag / Kode', tpl.elements.tag.enabled, (v) => { tpl.elements.tag.enabled = v; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); });
  const togCompass = makeToggle('Kompas', !!tpl.elements.compass?.enabled, (v) => { tpl.elements.compass = { enabled: v }; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); });
  sheet.append(togStyled, togTag, togCompass);

  const noteInput = h('textarea', { class: 'input', rows: 2, placeholder: 'Catatan singkat untuk foto berikutnya…' }) as HTMLTextAreaElement;
  noteInput.value = store.settings.pendingNote;
  noteInput.addEventListener('input', () => void store.saveSettings({ pendingNote: noteInput.value }));
  sheet.append(h('label', { class: 'field' }, h('span', null, 'Catatan'), noteInput));

  sheet.append(h('div', { class: 'field' }, h('span', null, 'Warna aksen')));
  const colors = ['#fbbf24', '#0f766e', '#3b82f6', '#ef4444', '#a855f7', '#f97316'];
  const swatchRow = h('div', { class: 'swatch-row' });
  for (const c of colors) {
    const sw = h('button', { class: 'swatch', style: { background: c }, onclick: () => { tpl.accent = c; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); updateSwatch(); } });
    swatchRow.append(sw);
  }
  const custom = h('input', { type: 'color', value: tpl.accent, oninput: (e: Event) => { tpl.accent = (e.target as HTMLInputElement).value; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }) as HTMLInputElement;
  swatchRow.append(custom);
  sheet.append(swatchRow);
  function updateSwatch(): void {
    swatchRow.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', (s as HTMLElement).style.background === tpl.accent));
  }
  updateSwatch();

  const btnRow = h('div', { class: 'btn-row' });
  const doneBtn = h('button', { class: 'btn primary', onclick: () => overlay.remove() }, 'Selesai');
  const tplBtn = h('button', { class: 'btn ghost', onclick: () => { overlay.remove(); openEditTemplateSheet(); } }, 'Edit template');
  btnRow.append(doneBtn, tplBtn);
  sheet.append(btnRow);

  overlay.append(sheet);
  document.body.append(overlay);
}

function makeToggle(label: string, initial: boolean, onChange: (v: boolean) => void): HTMLElement {
  const cb = h('input', { type: 'checkbox', checked: initial, onchange: (e: Event) => onChange((e.target as HTMLInputElement).checked) }) as HTMLInputElement;
  return h('label', { class: 'setting-row switch-row' }, h('span', null, label), cb);
}

// ---------- edit template ----------
function openEditTemplateSheet(): void {
  const overlay = h('div', { class: 'sheet-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) overlay.remove(); } });
  const sheet = h('div', { class: 'sheet tall' });
  sheet.append(h('div', { class: 'sheet-handle' }), h('h3', { class: 'sheet-title' }, 'Edit Template'));

  const tpl = store.template;

  const presetRow = h('div', { class: 'preset-row' });
  const presetSel = h('select', { class: 'select' }) as HTMLSelectElement;
  const refreshPresets = () => {
    presetSel.innerHTML = '';
    presetSel.append(h('option', { value: '' }, '— Pilih preset —'));
    for (const p of store.presets) presetSel.append(h('option', { value: p.name }, p.name));
  };
  refreshPresets();
  presetSel.addEventListener('change', () => { if (presetSel.value) void store.applyPreset(presetSel.value).then(() => { camScreen?.refreshOverlay(); rebuild(); }); });
  const savePresetBtn = h('button', { class: 'btn ghost sm', onclick: async () => {
    const name = await promptDialog('Simpan preset', 'Nama preset', tpl.name, 'Nama preset');
    if (!name) return;
    await store.savePreset(name);
    refreshPresets();
    toast('Preset disimpan', 'ok');
  } }, 'Simpan preset');
  const delPresetBtn = h('button', { class: 'btn ghost sm danger', onclick: async () => {
    if (!presetSel.value) return;
    await store.deletePreset(presetSel.value);
    refreshPresets();
    toast('Preset dihapus', 'ok');
  } }, 'Hapus');
  const exportBtn = h('button', { class: 'btn ghost sm', onclick: () => {
    const blob = new Blob([JSON.stringify(tpl, null, 2)], { type: 'application/json' });
    downloadBlob(blob, `fototime-template-${tpl.name}.json`);
  } }, 'Ekspor JSON');
  const importInput = h('input', { type: 'file', accept: 'application/json', style: { display: 'none' }, onchange: async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      store.template = { ...store.template, ...data, elements: { ...store.template.elements, ...data.elements } };
      await store.saveTemplate();
      rebuild();
      toast('Template diimpor', 'ok');
    } catch { toast('Gagal impor template', 'warn'); }
  } }) as HTMLInputElement;
  const importBtn = h('button', { class: 'btn ghost sm', onclick: () => importInput.click() }, 'Impor JSON');
  const versionSel = h('select', { class: 'select' }) as HTMLSelectElement;
  const refreshVersions = async () => {
    versionSel.innerHTML = '';
    versionSel.append(h('option', { value: '' }, '— Versi template —'));
    for (const v of await store.listTemplateVersions()) versionSel.append(h('option', { value: v.id }, `${v.name} (${new Date(v.createdAt).toLocaleString('id-ID')})`));
  };
  void refreshVersions();
  const saveVersionBtn = h('button', { class: 'btn ghost sm', onclick: async () => {
    const name = await promptDialog('Simpan versi template', 'Nama versi', tpl.name, 'Nama versi');
    if (!name) return;
    await store.saveTemplateVersion(name);
    await refreshVersions();
    toast('Versi template disimpan', 'ok');
  } }, 'Simpan versi');
  const restoreVersionBtn = h('button', { class: 'btn ghost sm', onclick: async () => {
    if (!versionSel.value) return;
    await store.restoreTemplateVersion(versionSel.value);
    rebuild();
    camScreen?.refreshOverlay();
    toast('Versi template dipulihkan', 'ok');
  } }, 'Pulihkan versi');
  const deleteVersionBtn = h('button', { class: 'btn ghost sm danger', onclick: async () => {
    if (!versionSel.value) return;
    await store.deleteTemplateVersion(versionSel.value);
    await refreshVersions();
    toast('Versi dihapus', 'ok');
  } }, 'Hapus versi');

  // CSV / QR import
  const csvInput = h('input', { type: 'file', accept: '.csv,text/csv', style: { display: 'none' }, onchange: async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const text = await f.text();
      applyCsvToTemplate(tpl, text);
      await store.saveTemplate(tpl);
      rebuild();
      camScreen?.refreshOverlay();
      toast('Field watermark diimpor dari CSV', 'ok');
    } catch { toast('Gagal impor CSV', 'warn'); }
  } }) as HTMLInputElement;
  const csvBtn = h('button', { class: 'btn ghost sm', onclick: () => csvInput.click() }, 'Impor CSV');
  const qrInput = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' }, onchange: async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const BD = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => { detect: (img: ImageBitmap) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
      if (!BD) { toast('Peramban tidak mendukung scan QR', 'warn'); return; }
      const det = new BD({ formats: ['qr_code'] });
      const bmp = await createImageBitmap(f);
      const res = await det.detect(bmp);
      bmp.close();
      if (!res.length) { toast('QR tidak ditemukan', 'warn'); return; }
      applyQrToTemplate(tpl, res[0].rawValue);
      await store.saveTemplate(tpl);
      rebuild();
      camScreen?.refreshOverlay();
      toast('Field watermark diimpor dari QR', 'ok');
    } catch { toast('Gagal scan QR', 'warn'); }
  } }) as HTMLInputElement;
  const qrBtn = h('button', { class: 'btn ghost sm', onclick: () => qrInput.click() }, 'Scan QR');

  presetRow.append(presetSel, savePresetBtn, delPresetBtn, exportBtn, importBtn, importInput, versionSel, saveVersionBtn, restoreVersionBtn, deleteVersionBtn, csvBtn, csvInput, qrBtn, qrInput);
  sheet.append(presetRow);

  sheet.append(h('div', { class: 'field' }, h('span', null, 'Warna aksen')));
  const swatchRow = h('div', { class: 'swatch-row' });
  const colors = ['#fbbf24', '#0f766e', '#3b82f6', '#ef4444', '#a855f7', '#f97316', '#22d3ee', '#f472b6'];
  for (const c of colors) {
    const sw = h('button', { class: 'swatch', style: { background: c }, onclick: () => { tpl.accent = c; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); updateSwatch(); } });
    swatchRow.append(sw);
  }
  const custom = h('input', { type: 'color', value: tpl.accent, oninput: (e: Event) => { tpl.accent = (e.target as HTMLInputElement).value; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); updateSwatch(); } }) as HTMLInputElement;
  swatchRow.append(custom);
  sheet.append(swatchRow);
  function updateSwatch(): void {
    swatchRow.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', (s as HTMLElement).style.background === tpl.accent));
  }
  updateSwatch();

  const nameInput = h('input', { class: 'input', value: tpl.name, oninput: (e: Event) => { tpl.name = (e.target as HTMLInputElement).value; void store.saveTemplate(tpl); } }) as HTMLInputElement;
  sheet.append(h('label', { class: 'field' }, h('span', null, 'Nama template'), nameInput));

  const els = h('div', { class: 'template-elements' });
  sheet.append(els);

  function rebuild(): void {
    els.innerHTML = '';
    const E = tpl.elements;
    if (!E.compass) E.compass = { enabled: true };
    const item = (key: string, label: string, fields: HTMLElement | HTMLElement[] | null) => {
      const row = h('div', { class: 'tpl-element' });
      const head = h('div', { class: 'tpl-element-head' });
      const cb = h('input', { type: 'checkbox', checked: (E as Record<string, { enabled: boolean }>)[key].enabled, onchange: (e: Event) => {
        (E as Record<string, { enabled: boolean }>)[key].enabled = (e.target as HTMLInputElement).checked;
        void store.saveTemplate(tpl); camScreen?.refreshOverlay();
      } }) as HTMLInputElement;
      head.append(cb, h('strong', null, label));
      row.append(head);
      if (fields) {
        const arr = Array.isArray(fields) ? fields : [fields];
        const body = h('div', { class: 'tpl-element-body' });
        for (const f of arr) body.append(f);
        row.append(body);
      }
      els.append(row);
    };

    const logoFields: HTMLElement[] = [];
    const logoPreview = h('img', { class: 'thumb-sm', src: E.logo.dataUrl || '' }) as HTMLImageElement;
    const logoUpload = h('input', { type: 'file', accept: 'image/*', onchange: (e: Event) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => { E.logo.dataUrl = String(reader.result); logoPreview.src = E.logo.dataUrl; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); };
      reader.readAsDataURL(f);
    } });
    const logoRemove = h('button', { class: 'btn ghost sm', onclick: () => { E.logo.dataUrl = null; logoPreview.src = ''; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }, 'Hapus logo');
    logoFields.push(h('div', { class: 'field-row' }, logoPreview, logoUpload, logoRemove));
    item('logo', 'Logo', logoFields);

    const namePhoto = h('img', { class: 'thumb-sm', src: E.nameCard.photo || '' }) as HTMLImageElement;
    const nameUpload = h('input', { type: 'file', accept: 'image/*', onchange: (e: Event) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => { E.nameCard.photo = String(reader.result); namePhoto.src = E.nameCard.photo; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); };
      reader.readAsDataURL(f);
    } });
    const nameInput2 = h('input', { class: 'input', value: E.nameCard.name, oninput: (e: Event) => { E.nameCard.name = (e.target as HTMLInputElement).value; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }) as HTMLInputElement;
    const roleInput = h('input', { class: 'input', value: E.nameCard.role, oninput: (e: Event) => { E.nameCard.role = (e.target as HTMLInputElement).value; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }) as HTMLInputElement;
    item('nameCard', 'Kartu Nama / Profil', [
      h('div', { class: 'field-row' }, namePhoto, nameUpload),
      h('label', { class: 'field' }, h('span', null, 'Nama'), nameInput2),
      h('label', { class: 'field' }, h('span', null, 'Peran / keterangan'), roleInput),
    ]);

    const titleInput = h('input', { class: 'input', value: E.styledText.title, oninput: (e: Event) => { E.styledText.title = (e.target as HTMLInputElement).value; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }) as HTMLInputElement;
    const subInput = h('input', { class: 'input', value: E.styledText.subtitle, oninput: (e: Event) => { E.styledText.subtitle = (e.target as HTMLInputElement).value; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }) as HTMLInputElement;
    item('styledText', 'Teks Bergaya', [
      h('label', { class: 'field' }, h('span', null, 'Judul / instansi utama'), titleInput),
      h('label', { class: 'field' }, h('span', null, 'Subjudul'), subInput),
    ]);

    const tagInput = h('input', { class: 'input', value: E.tag.text, oninput: (e: Event) => { E.tag.text = (e.target as HTMLInputElement).value; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }) as HTMLInputElement;
    item('tag', 'Tag / Kode instansi', [h('label', { class: 'field' }, h('span', null, 'Teks tag'), tagInput)]);

    // Custom fields
    const cfWrap = h('div', { class: 'custom-fields' });
    const renderCf = () => {
      cfWrap.innerHTML = '';
      for (const cf of (tpl.customFields ?? [])) {
        const row = h('div', { class: 'field-row' });
        const cb = h('input', { type: 'checkbox', checked: cf.enabled, onchange: (e: Event) => { cf.enabled = (e.target as HTMLInputElement).checked; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }) as HTMLInputElement;
        const label = h('input', { class: 'input', value: cf.label, oninput: (e: Event) => { cf.label = (e.target as HTMLInputElement).value; void store.saveTemplate(tpl); } }) as HTMLInputElement;
        const value = h('input', { class: 'input', value: cf.value, oninput: (e: Event) => { cf.value = (e.target as HTMLInputElement).value; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }) as HTMLInputElement;
        const del = h('button', { class: 'iconbtn sm danger', onclick: () => { tpl.customFields = (tpl.customFields ?? []).filter((x) => x.id !== cf.id); void store.saveTemplate(tpl); renderCf(); camScreen?.refreshOverlay(); } }, icon('trash', 14));
        row.append(cb, label, value, del);
        cfWrap.append(row);
      }
      const add = h('button', { class: 'btn ghost sm', onclick: () => {
        if (!tpl.customFields) tpl.customFields = [];
        tpl.customFields.push({ id: `cf_${Date.now()}`, label: 'Field baru', value: '', enabled: true });
        void store.saveTemplate(tpl);
        renderCf();
      } }, 'Tambah field kustom');
      cfWrap.append(add);
    };
    renderCf();
    const cfSection = h('div', { class: 'tpl-element' });
    cfSection.append(h('div', { class: 'tpl-element-head' }, h('strong', null, 'Field Kustom')));
    cfSection.append(cfWrap);
    els.append(cfSection);

    item('time', 'Waktu', null);

    const addrInput = h('textarea', { class: 'input', rows: 2, oninput: (e: Event) => { E.address.manual = (e.target as HTMLTextAreaElement).value; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }) as HTMLTextAreaElement;
    addrInput.value = E.address.manual;
    const prefCb = h('input', { type: 'checkbox', checked: E.address.preferManual, onchange: (e: Event) => { E.address.preferManual = (e.target as HTMLInputElement).checked; void store.saveTemplate(tpl); camScreen?.refreshOverlay(); } }) as HTMLInputElement;
    item('address', 'Alamat', [
      h('label', { class: 'field' }, h('span', null, 'Alamat manual (fallback/offline)'), addrInput),
      h('label', { class: 'switch-row' }, h('span', null, 'Utamakan alamat manual'), prefCb),
    ]);

    item('coords', 'Koordinat GPS', null);
    item('weather', 'Cuaca', null);
    item('map', 'Peta mini', null);
    item('compass', 'Kompas arah', null);
    item('altitude', 'Ketinggian / elevasi', null);
    item('photoCode', 'Kode Foto / stempel verifikasi', null);
  }

  rebuild();

  const closeBtn = h('button', { class: 'btn primary full', onclick: () => overlay.remove(), style: { marginTop: '12px' } }, 'Selesai');
  sheet.append(closeBtn);

  overlay.append(sheet);
  document.body.append(overlay);
}

// ---------- template picker ----------
function openTemplatePickerSheet(): void {
  const overlay = h('div', { class: 'sheet-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) overlay.remove(); } });
  const sheet = h('div', { class: 'sheet' });
  sheet.append(h('div', { class: 'sheet-handle' }), h('h3', { class: 'sheet-title' }, 'Pilih Templat'));
  sheet.append(h('div', { class: 'sheet-subtitle' }, 'Paket siap pakai'));
  const builtinList = h('div', { class: 'preset-list' });
  for (const b of BUILTIN_TEMPLATES) {
    const card = h('div', { class: 'preset-card builtin', onclick: async () => {
      const tpl = JSON.parse(JSON.stringify(b.template)) as TemplateConfig;
      await store.saveTemplate(tpl);
      await store.addAudit('template-preset', `Paket template "${b.name}" diterapkan`);
      camScreen?.refreshOverlay();
      overlay.remove();
      toast(`Paket "${b.name}" diterapkan`, 'ok');
    } }, h('div', { class: 'preset-name' }, b.name), h('div', { class: 'muted small' }, b.description));
    builtinList.append(card);
  }
  sheet.append(builtinList);
  sheet.append(h('div', { class: 'sheet-subtitle' }, 'Preset lokal'));
  const list = h('div', { class: 'preset-list' });
  const activeCard = h('div', { class: 'preset-card active' }, h('div', { class: 'preset-name' }, store.template.name), h('div', { class: 'muted small' }, 'Template aktif'));
  list.append(activeCard);
  for (const p of store.presets) {
    const card = h('div', { class: 'preset-card', onclick: async () => {
      await store.applyPreset(p.name);
      camScreen?.refreshOverlay();
      overlay.remove();
      toast(`Template "${p.name}" diterapkan`, 'ok');
    } }, h('div', { class: 'preset-name' }, p.name), h('div', { class: 'muted small' }, 'Preset lokal'));
    list.append(card);
  }
  const editBtn = h('button', { class: 'btn primary full', onclick: () => { overlay.remove(); openEditTemplateSheet(); } }, 'Edit template');
  sheet.append(list, editBtn);
  overlay.append(sheet);
  document.body.append(overlay);
}

// ---------- riwayat foto ----------
const historyState = { query: '', date: '' };

function buildHistoryScreen(): HTMLElement {
  const root = h('section', { class: 'screen', id: 'screen-riwayat' });
  const bar = h('div', { class: 'history-bar' });
  const searchInput = h('input', { class: 'input', id: 'histSearch', type: 'search', placeholder: 'Cari kode, tag, alamat, catatan…', value: historyState.query, oninput: (e: Event) => { historyState.query = (e.target as HTMLInputElement).value; void refreshHistory(); } }) as HTMLInputElement;
  const dateInput = h('input', { class: 'input', id: 'histDate', type: 'date', value: historyState.date, onchange: (e: Event) => { historyState.date = (e.target as HTMLInputElement).value; void refreshHistory(); } }) as HTMLInputElement;
  const resetBtn = h('button', { class: 'btn ghost sm', onclick: () => { historyState.query = ''; historyState.date = ''; searchInput.value = ''; dateInput.value = ''; void refreshHistory(); } }, 'Reset');
  const dateRow = h('div', { class: 'history-actions' }, h('span', { class: 'muted small' }, 'Tanggal'), dateInput, resetBtn);
  bar.append(searchInput, dateRow);
  const count = h('div', { class: 'stats', id: 'histCount' }, '');
  const list = h('div', { class: 'photo-grid', id: 'histList' });
  root.append(bar, count, list);
  return root;
}

async function refreshHistory(): Promise<void> {
  const list = document.getElementById('histList');
  const count = document.getElementById('histCount');
  if (!list || !count) return;
  const photos = await store.listPhotos();
  const q = historyState.query.trim().toLowerCase();
  const d = historyState.date;
  const tokens = q.split(/\s+/).filter(Boolean);
  const filtered = photos.filter((p) => {
    if (d && dateKey(p.createdAt) !== d) return false;
    if (!tokens.length) return true;
    const hay = [p.code, p.tag ?? '', p.templateName, p.note, p.address, p.createdBy, p.syncMarker].join(' ').toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
  count.textContent = filtered.length === photos.length ? `${photos.length} foto` : `${filtered.length} dari ${photos.length} foto`;
  list.innerHTML = '';
  if (!filtered.length) {
    list.append(h('div', { class: 'empty', style: { gridColumn: '1 / -1' } }, photos.length ? 'Tidak ada foto yang cocok.' : 'Belum ada foto. Ambil foto dari tab Foto.'));
    return;
  }
  for (const p of filtered) {
    const card = h('div', { class: 'photo-card', onclick: () => openPhotoViewer(p), style: { cursor: 'pointer' } },
      h('img', { src: p.thumb, alt: p.code, loading: 'lazy' }),
      h('div', { class: 'photo-meta' },
        h('strong', null, p.code),
        h('div', { class: 'muted small' }, new Date(p.createdAt).toLocaleString('id-ID')),
        p.tag ? h('span', { class: 'tag-chip' }, p.tag) : null,
        h('div', { class: 'muted small' }, p.templateName),
        h('div', { class: 'muted small' }, p.address || '—'),
        p.note ? h('div', { class: 'note' }, p.note) : null
      )
    );
    list.append(card);
  }
}

// ---------- verifikasi keaslian file ----------
const VERIFY_LABEL: Record<VerifyStatus, string> = {
  asli: 'Asli / Terverifikasi',
  diubah: 'Tidak cocok — foto diubah',
  'tanpa-tag': 'Tanpa tag FotoTime',
  'tag-lama': 'Tidak dapat dipastikan',
  error: 'Gagal memeriksa',
};

function renderVerifyResult(container: HTMLElement, res: VerifyResult): void {
  container.innerHTML = '';
  const cls = res.status === 'asli' ? 'ok' : res.status === 'diubah' || res.status === 'error' ? 'bad' : 'warn';
  container.append(
    h('div', { class: `verify-badge ${cls}` }, VERIFY_LABEL[res.status]),
    h('div', { class: 'verify-msg' }, res.message)
  );
  if (res.fileName) container.append(h('div', { class: 'muted small' }, `File: ${res.fileName}`));
  if (res.detail.length) {
    container.append(h('div', { class: 'verify-detail' }, ...res.detail.map((line) => h('div', { class: 'muted small' }, line))));
  }
}

function openVerifySheet(): void {
  const overlay = h('div', { class: 'sheet-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) overlay.remove(); } });
  const sheet = h('div', { class: 'sheet tall' });
  sheet.append(h('div', { class: 'sheet-handle' }), h('h3', { class: 'sheet-title' }, 'Verifikasi Keaslian Foto'));
  sheet.append(h('p', { class: 'muted small' }, 'Pilih foto JPEG dari galeri HP, misalnya file dari Pictures/FotoTime. Aplikasi memeriksa tag EXIF keaslian dan hash SHA-256. Semua diperiksa di HP ini, tanpa internet.'));
  const result = h('div', { class: 'verify-result' });
  const run = async (file: File): Promise<void> => {
    result.innerHTML = '';
    result.append(h('div', { class: 'muted' }, 'Memeriksa…'));
    const res = await verifyJpegFile(file);
    renderVerifyResult(result, res);
    await store.addAudit('photo-verify', `Verifikasi file ${file.name}: ${res.status}`);
  };
  const input = h('input', { type: 'file', accept: 'image/jpeg,.jpg,.jpeg', style: { display: 'none' }, onchange: (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) void run(f);
    (e.target as HTMLInputElement).value = '';
  } }) as HTMLInputElement;
  const pickBtn = h('button', { class: 'btn primary full', onclick: () => input.click() }, 'Pilih foto dari galeri');
  const closeBtn = h('button', { class: 'btn ghost full', onclick: () => overlay.remove() }, 'Tutup');
  sheet.append(pickBtn, input, result, closeBtn);
  overlay.append(sheet);
  document.body.append(overlay);
}

// ---------- preview foto terakhir ----------
async function openLastPhotoPreview(): Promise<void> {
  const photos = await store.listPhotos();
  if (!photos.length) {
    toast('Belum ada foto tersimpan.', 'info');
    return;
  }
  openPhotoViewer(photos[0]);
}

function openPhotoViewer(p: import('./types').PhotoRecord): void {
  const overlay = h('div', { class: 'modal-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) overlay.remove(); } });
  const card = h('div', { class: 'viewer-card' });
  void (async () => {
    const wmBlob = await store.getPhotoBlob(p, 'wm');
    const origBlob = p.hasOriginal ? await store.getPhotoBlob(p, 'orig') : null;
    let currentUrl = wmBlob ? URL.createObjectURL(wmBlob) : '';
    const img = h('img', { src: currentUrl, alt: p.code, class: 'viewer-img' }) as HTMLImageElement;
    const meta = h('div', { class: 'viewer-meta' },
      h('h3', null, p.code),
      h('div', null, new Date(p.createdAt).toLocaleString('id-ID')),
      h('div', null, p.address || '—'),
      p.lat !== null ? h('div', null, `Lat ${p.lat.toFixed(6)}, Lon ${p.lon?.toFixed(6)} (±${Math.round(p.accuracy ?? 0)} m)`) : null,
      p.altitude !== null ? h('div', null, `Ketinggian ${Math.round(p.altitude)} m`) : null,
      p.note ? h('div', null, `Catatan: ${p.note}`) : null,
      h('div', { class: 'muted small' }, `SHA-256 ${p.hash}`),
      h('div', { class: 'muted small' }, `Sinkron: ${p.syncMarker} · ${p.mockSuspected ? 'Mock terdeteksi' : 'Non-mock'}`)
    );
    const verifyInfo = h('div', { class: 'verify-inline' });
    const exifBox = h('div', { class: 'verify-box' },
      h('strong', null, 'Tag EXIF keaslian'),
      h('div', { class: 'muted small' }, `Kode: ${p.code} · Template: ${p.templateName}`),
      h('div', { class: 'muted small' }, `Waktu: ${new Date(p.createdAt).toLocaleString('id-ID')}`),
      h('div', { class: 'muted small' }, `Operator: ${p.createdBy}`),
      p.lat !== null ? h('div', { class: 'muted small' }, `GPS: ${p.lat.toFixed(6)}, ${p.lon?.toFixed(6)}`) : null,
      h('div', { class: 'muted small' }, `Status verifikasi: ${p.verified ? 'aktif' : 'nonaktif'}`),
      verifyInfo
    );
    const verifyAppBtn = h('button', { class: 'btn ghost', onclick: async () => {
      verifyInfo.innerHTML = '';
      if (!wmBlob) { verifyInfo.append(h('div', { class: 'verify-badge bad' }, 'File foto tidak ditemukan')); return; }
      const ok = await verifyRecordBlob(p, wmBlob);
      verifyInfo.append(h('div', { class: `verify-badge ${ok ? 'ok' : 'bad'}` }, ok ? 'Asli · hash data aplikasi cocok' : 'Tidak cocok · data aplikasi berubah'));
      await store.addAudit('photo-verify', `Verifikasi data ${p.code}: ${ok ? 'cocok' : 'tidak cocok'}`);
    } }, 'Verifikasi data aplikasi');
    const verifyGalBtn = h('button', { class: 'btn ghost', onclick: () => { overlay.remove(); openVerifySheet(); } }, 'Cek file galeri');
    const actions = h('div', { class: 'viewer-actions' });
    let currentBlob: Blob | null = wmBlob;
    const dl = h('button', { class: 'btn ghost', onclick: () => { if (currentBlob) downloadBlob(currentBlob, `${p.code}.jpg`); } }, 'Unduh (dengan template)');
    const dlOrig = p.hasOriginal && origBlob ? h('button', { class: 'btn ghost', onclick: () => { if (origBlob) downloadBlob(origBlob, `${p.code}_asli.jpg`); } }, 'Unduh asli (tanpa template)') : null;
    const toggle = p.hasOriginal && origBlob ? h('button', { class: 'btn ghost', onclick: () => {
      if (currentBlob === wmBlob) { currentBlob = origBlob; if (origBlob) img.src = URL.createObjectURL(origBlob); } else { currentBlob = wmBlob; if (wmBlob) img.src = URL.createObjectURL(wmBlob); }
    } }, 'Lihat asli/tanpa template') : null;
    const del = h('button', { class: 'btn danger', onclick: async () => {
      const ok = await confirmDialog({ title: 'Hapus foto?', message: `Hapus ${p.code}?`, danger: true, confirmText: 'Hapus' });
      if (!ok) return;
      await store.deletePhoto(p.id);
      await store.addAudit('photo-delete', `Foto ${p.code} dihapus`);
      overlay.remove();
      toast('Foto dihapus', 'ok');
      if (activeTab === 'laporan') void refreshReports();
    } }, 'Hapus');
    const close = h('button', { class: 'btn ghost', onclick: () => overlay.remove() }, 'Tutup');
    if (dlOrig) actions.append(dlOrig);
    if (toggle) actions.append(toggle);
    actions.append(verifyAppBtn, verifyGalBtn, dl, del, close);
    card.append(img, meta, exifBox, actions);
  })();
  overlay.append(card);
  document.body.append(overlay);
}

// ---------- helpers ----------
function cameraFilterCss(f: string): string {
  const map: Record<string, string> = {
    none: 'none', cerah: 'brightness(1.12) saturate(1.15) contrast(1.02)',
    kontras: 'contrast(1.18) saturate(1.05)', hangat: 'sepia(0.18) saturate(1.2) brightness(1.04)',
    dingin: 'hue-rotate(-10deg) saturate(0.95) brightness(1.03)', kecantikan: 'brightness(1.08) saturate(1.08) contrast(0.96) blur(0.4px)',
  };
  return map[f] ?? 'none';
}

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function applyCsvToTemplate(tpl: import('./types').TemplateConfig, text: string): void {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) return;
  const split = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { q = !q; continue; }
      if (ch === ',' && !q) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const header = split(lines[0]).map((s) => s.toLowerCase());
  const row = lines.length > 1 ? split(lines[1]) : [];
  const get = (name: string): string => {
    const idx = header.findIndex((h) => h.includes(name));
    return idx >= 0 ? (row[idx] ?? '') : '';
  };
  if (get('title') || get('judul')) tpl.elements.styledText.title = get('title') || get('judul') || tpl.elements.styledText.title;
  if (get('subtitle') || get('subjudul')) tpl.elements.styledText.subtitle = get('subtitle') || get('subjudul') || tpl.elements.styledText.subtitle;
  if (get('tag')) tpl.elements.tag.text = get('tag') || tpl.elements.tag.text;
  if (get('name') || get('nama')) tpl.elements.nameCard.name = get('name') || get('nama') || tpl.elements.nameCard.name;
  if (get('role') || get('peran')) tpl.elements.nameCard.role = get('role') || get('peran') || tpl.elements.nameCard.role;
  if (get('address') || get('alamat')) tpl.elements.address.manual = get('address') || get('alamat') || tpl.elements.address.manual;
  // remaining columns -> custom fields
  const known = ['title', 'judul', 'subtitle', 'subjudul', 'tag', 'name', 'nama', 'role', 'peran', 'address', 'alamat'];
  if (!tpl.customFields) tpl.customFields = [];
  header.forEach((hname, idx) => {
    if (known.some((k) => hname.includes(k))) return;
    const value = row[idx] ?? '';
    const existing = tpl.customFields!.find((cf) => cf.label.toLowerCase() === hname);
    if (existing) existing.value = value;
    else tpl.customFields!.push({ id: `cf_${Date.now()}_${idx}`, label: hname, value, enabled: true });
  });
}

function applyQrToTemplate(tpl: import('./types').TemplateConfig, raw: string): void {
  let data: unknown = raw;
  try { data = JSON.parse(raw); } catch { /* treat as plain text tag */ }
  if (typeof data === 'string') {
    tpl.elements.tag.text = data;
    return;
  }
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    if (typeof o.title === 'string') tpl.elements.styledText.title = o.title;
    if (typeof o.subtitle === 'string') tpl.elements.styledText.subtitle = o.subtitle;
    if (typeof o.tag === 'string') tpl.elements.tag.text = o.tag;
    if (typeof o.name === 'string') tpl.elements.nameCard.name = o.name;
    if (typeof o.role === 'string') tpl.elements.nameCard.role = o.role;
    if (typeof o.address === 'string') tpl.elements.address.manual = o.address;
    if (Array.isArray(o.customFields)) {
      if (!tpl.customFields) tpl.customFields = [];
      for (const cf of o.customFields as { label?: string; value?: string }[]) {
        tpl.customFields.push({ id: `cf_${Date.now()}_${Math.random().toString(36).slice(2, 4)}`, label: cf.label || 'Field', value: cf.value || '', enabled: true });
      }
    }
    if (o.custom && typeof o.custom === 'object') {
      if (!tpl.customFields) tpl.customFields = [];
      for (const [k, v] of Object.entries(o.custom as Record<string, unknown>)) {
        tpl.customFields.push({ id: `cf_${Date.now()}_${k}`, label: k, value: String(v ?? ''), enabled: true });
      }
    }
  }
}

// ---------- bootstrap ----------
function applyAccessibility(): void {
  document.body.classList.toggle('high-contrast', store.settings.highContrast);
  document.body.classList.toggle('large-targets', store.settings.largeTargets);
  document.body.classList.toggle('one-hand', store.settings.oneHandMode);
  if (store.settings.voiceShutter) startVoiceShutter(); else stopVoiceShutter();
}

function startVoiceShutter(): void {
  if (voiceRecognition) return;
  const SR = (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any }).SpeechRecognition
    || (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition;
  if (!SR) return;
  try {
    const rec = new SR();
    rec.lang = 'id-ID';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => {
      for (let i = 0; i < e.results.length; i++) {
        const t = String(e.results[i][0]?.transcript || '').toLowerCase();
        if (t.includes('foto') || t.includes('shutter') || t.includes('ambil')) shutterHandler?.();
      }
    };
    rec.onerror = () => { /* ignore */ };
    rec.start();
    voiceRecognition = rec;
  } catch { /* */ }
}

function stopVoiceShutter(): void {
  try { voiceRecognition?.stop(); } catch { /* */ }
  voiceRecognition = null;
}

// Tombol back Android: tutup panel, kembali ke beranda (tab Foto), lalu kecilkan aplikasi.
async function initAndroidBack(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const { App } = await import('@capacitor/app');
    await App.addListener('backButton', () => {
      const overlays = document.querySelectorAll<HTMLElement>('.drawer-backdrop, .sheet-backdrop, .modal-backdrop');
      if (overlays.length) {
        overlays[overlays.length - 1].remove();
        updateShutterVisibility();
        return;
      }
      if (activeTab !== 'foto') {
        window.history.replaceState({ tab: 'foto' }, '', window.location.href);
        switchTab('foto');
        return;
      }
      void App.minimizeApp();
    });
  } catch { /* plugin tidak tersedia */ }
}

async function bootstrap(): Promise<void> {
  await store.init();
  await geo.init();
  try {
    const pending = await store.kvGet<{ id: string; startedAt: number } | null>('capture:pending');
    if (pending) {
      await store.addAudit('capture-interrupted', `Capture ${pending.id} terputus`);
      await store.kvSet('capture:pending', null);
    }
  } catch { /* */ }
  try { await store.recoverStorage(); } catch { /* */ }
  try { const { syncQueue } = await import('./modules/sync-queue'); await syncQueue.init(); } catch { /* */ }
  applyAccessibility();
  verifyOn = store.settings.verifyPhoto;
  camScreen = buildCameraScreen();
  screenEls['foto'] = camScreen.root;
  stage.append(camScreen.root);
  window.history.replaceState({ tab: 'foto' }, '', window.location.href);
  switchTab('foto');
  void initAndroidBack();
  geo.start();
  const enableOri = () => { geo.enableOrientation(); };
  window.addEventListener('click', enableOri, { once: true });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').then((reg) => { try { reg.update(); } catch { /* */ } }).catch(() => { /* opsional */ });
  }
  // switchTab already called above
}

void bootstrap();
