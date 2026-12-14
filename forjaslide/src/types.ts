export interface MonitorInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
  is_presenter: boolean;
  is_primary: boolean;
}

export type InkKind = 'pen' | 'highlighter';

export type ToolMode = 'none' | 'laser' | 'pen' | 'highlighter' | 'eraser';

export type FitMode = 'fit' | 'fill' | 'stretch';

export type DualMode = 'auto' | 'right' | 'off';

/** Normalized crop rectangle [x0, y0, x1, y1] in [0, 1] */
export type ZoomRect = [number, number, number, number];

export interface Stroke {
  kind: InkKind;
  color: string;
  width: number;
  points: Array<{ x: number; y: number }>;
}

export interface MediaOverlay {
  id: string;
  src: string;
  isGif: boolean;
  rect: [number, number, number, number]; // normalized [x0, y0, x1, y1]
}

export interface MediaPlaybackState {
  playing: boolean;
  time: number;
}

export interface AnimateGroup {
  id: string;
  frameIds: string[]; // annotation ids sorted by frame index
  rect: [number, number, number, number];
}

export interface AnimatePlaybackState {
  frame: number;
  total: number;
  playing: boolean;
  mode: 'loop' | 'bounce';
  dir: 1 | -1;
}

export interface SyncPayload {
  pdfPath: string | null;
  currentPage: number;
  dualMode: DualMode;
  fitMode: FitMode;
  frozen: boolean;
  zoomRect: ZoomRect | null;
  blackScreen: boolean;
  whiteScreen: boolean;
  laserPos: { x: number; y: number } | null;
  strokes: Stroke[];
  mediaState?: Record<string, MediaPlaybackState>;
  animateState?: Record<string, number>;
}

export interface OutlineSection {
  title: string;
  page: number; // 1-based
  color: string;
}

export interface SearchMatch {
  page: number; // 1-based
  snippet: string;
}

export interface SessionData {
  startedUnix: number;
  totalSecs: number;
  perFrame: Record<number, number>; // 1-based page -> seconds
  visits: Record<number, number>;   // 1-based page -> visit count
  questions: number[];              // 1-based pages flagged with ?
  inkStrokes: number;
}

export interface BeamerNavInfo {
  frames: Array<[number, number]>;
  appendix_start: number | null;
}

export interface LogicalFrame {
  index: number; // 1-based logical frame number
  firstPage: number; // 1-based PDF page
  lastPage: number;  // 1-based PDF page
  title: string;
  isBackup: boolean;
}

export interface TexDiagnostic {
  severity: 'error' | 'warning';
  file: string;
  line: number | null;
  message: string;
}

export interface CompileTexResult {
  success: boolean;
  pdf_path: string;
  tex_root: string;
  engine: string;
  diagnostics: TexDiagnostic[];
  log: string;
}

export interface PdfAccessibilityRawAudit {
  has_struct_tree: boolean;
  is_marked: boolean;
  has_lang: boolean;
  has_title: boolean;
  figures_total: number;
  figures_missing_alt: number;
  has_to_unicode: boolean;
  blocks_screen_readers: boolean;
}

export type WcagPrinciple = 'Perceptível' | 'Operável' | 'Compreensível' | 'Robusto';

export interface AccessibilityIssue {
  id: string;
  principle: WcagPrinciple;
  severity: 'error' | 'warning';
  source: 'PDF' | 'TeX';
  page: number | null;
  message: string;
}

export interface SyncTexTarget {
  file: string;
  line: number;
}

export interface DeckTab {
  id: string;
  pdfPath: string;
  texPath?: string | null;
  engine?: string | null;
  diagnostics?: TexDiagnostic[];
  pdfName: string;
  numPages: number;
  currentPage: number;
  dualMode: DualMode;
  detectedWide: boolean;
  strokesByPage: Record<number, Stroke[]>;
  bookmarks: number[];
  customNotes: Record<number, string>;
  elapsedSec: number;
  targetMinutes: number;
  session: SessionData;
  prevSession: SessionData | null;
  outline: OutlineSection[];
  logicalFrames: LogicalFrame[];
}

export interface RemoteStatus {
  running: boolean;
  port: number;
  lanIp: string;
  url: string;
  pin: string;
  clients: number;
}

export interface RemoteCommandPayload {
  action: 'next' | 'prev' | 'goPage' | 'blackout' | 'frozen' | 'laser' | 'laserClear' | 'noteLineDelta';
  page?: number;
  x?: number;
  y?: number;
}
