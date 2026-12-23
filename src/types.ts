export type PhotoRatio = '3:4' | '4:3' | '1:1' | '9:16' | '16:9';
export type CamFilter = 'none' | 'cerah' | 'kontras' | 'hangat' | 'dingin' | 'kecantikan';
export type TemplateOrientation = 'auto' | 'portrait' | 'landscape';
export type PhotoResolution = '720' | '1080' | '1440';
export type PhotoDest = 'app' | 'gallery';

export interface AppSettings {
  ratio: PhotoRatio;
  timer: 0 | 3 | 5 | 10;
  filter: CamFilter;
  resolution: PhotoResolution;
  photoDest: PhotoDest;
  mirrorFront: boolean;
  grid: boolean;
  shutterSound: boolean;
  templateOrientation: TemplateOrientation;
  saveOriginal: boolean;
  showVerification: boolean;
  verifyPhoto: boolean;
  pendingNote: string;
  sessionId: string;
  sessionDate: string;
  deviceId: string;
  syncMarker: string;
  operatorName: string;
  operatorRole: string;
  projectName: string;
  syncEndpoint: string;
  highContrast: boolean;
  largeTargets: boolean;
  oneHandMode: boolean;
  voiceShutter: boolean;
}

export interface CustomField {
  id: string;
  label: string;
  value: string;
  enabled: boolean;
}

export interface TemplateConfig {
  name: string;
  accent: string;
  version: number;
  customFields: CustomField[];
  elements: {
    logo: { enabled: boolean; dataUrl: string | null };
    nameCard: { enabled: boolean; photo: string | null; name: string; role: string };
    styledText: { enabled: boolean; title: string; subtitle: string };
    tag: { enabled: boolean; text: string };
    time: { enabled: boolean };
    address: { enabled: boolean; manual: string; preferManual: boolean };
    coords: { enabled: boolean };
    weather: { enabled: boolean };
    map: { enabled: boolean };
    compass: { enabled: boolean };
    altitude: { enabled: boolean };
    photoCode: { enabled: boolean };
  };
}

export interface TemplatePreset {
  name: string;
  project: string;
  createdAt: number;
  template: TemplateConfig;
}

export interface TemplateVersion {
  id: string;
  name: string;
  createdAt: number;
  template: TemplateConfig;
}

export interface WeatherInfo {
  temp: number;
  code: number;
  text: string;
}

export interface GeoState {
  status: 'idle' | 'locating' | 'ok' | 'error' | 'unavailable';
  lat: number | null;
  lon: number | null;
  altitude: number | null;
  accuracy: number | null;
  address: string;
  addressSource: 'none' | 'geocode' | 'cache';
  mockSuspected: boolean;
  mockReason: string;
  weather: WeatherInfo | null;
  weatherStale: boolean;
  mapImage: HTMLCanvasElement | null;
  mapUpdatedAt: number;
  updatedAt: number;
  error: string;
}

export interface AuditEntry {
  id: string;
  createdAt: number;
  actor: string;
  action: string;
  detail: string;
}

export interface IntegrityReport {
  checkedAt: number;
  photosTotal: number;
  photosOk: number;
  photoIssues: string[];
  videosTotal: number;
  videosOk: number;
  videoIssues: string[];
}

export interface SyncJob {
  id: string;
  createdAt: number;
  type: 'backup' | 'photo-meta';
  payload: string;
  attempts: number;
  status: 'pending' | 'done' | 'failed';
  lastError: string;
}

export interface PhotoRecord {
  id: string;
  code: string;
  kind: 'foto' | 'absensi';
  createdAt: number;
  sessionId: string;
  width: number;
  height: number;
  mime: string;
  size: number;
  hasOriginal: boolean;
  origSize: number;
  hash: string;
  origHash: string;
  lat: number | null;
  lon: number | null;
  accuracy: number | null;
  altitude: number | null;
  address: string;
  mockSuspected: boolean;
  mockReason: string;
  syncMarker: string;
  note: string;
  templateName: string;
  /** Teks tag template saat foto diambil (untuk pencarian riwayat). */
  tag?: string;
  verified: boolean;
  thumb: string;
  ratio: string;
  createdBy: string;
  syncStatus: 'local' | 'queued' | 'synced';
}

export interface VideoRecord {
  id: string;
  code: string;
  createdAt: number;
  durationMs: number;
  size: number;
  mime: string;
  width: number;
  height: number;
  hasOverlay: boolean;
  thumb: string;
  sessionId: string;
  createdBy: string;
  syncStatus: 'local' | 'queued' | 'synced';
}

export interface AttendanceRecord {
  id: string;
  type: 'in' | 'out';
  createdAt: number;
  lat: number | null;
  lon: number | null;
  accuracy: number | null;
  address: string;
  photoId: string | null;
  note: string;
  createdBy: string;
}

export interface ChecklistItem {
  id: string;
  label: string;
  done: boolean;
  note: string;
}

export interface ChecklistRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  sessionId: string;
  items: ChecklistItem[];
  createdBy: string;
}

export interface OverlayData {
  time: Date;
  address: string;
  addressIsManual: boolean;
  lat: number | null;
  lon: number | null;
  altitude: number | null;
  accuracy: number | null;
  weather: WeatherInfo | null;
  mapImage: CanvasImageSource | null;
  logoImg: HTMLImageElement | null;
  avatarImg: HTMLImageElement | null;
  photoCode: string;
  hash: string;
  syncMarker: string;
  mockSuspected: boolean;
  heading: number | null;
}
