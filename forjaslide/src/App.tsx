import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { open as openExternal } from '@tauri-apps/plugin-shell';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import QRCode from 'qrcode';
import {
  Accessibility,
  BarChart3,
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Edit3,
  Eraser,
  FileText,
  FolderOpen,
  Heart,
  HelpCircle,
  Highlighter,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  Pause,
  PenTool,
  Play,
  Presentation,
  Radio,
  RotateCcw,
  ScrollText,
  Search,
  Smartphone,
  Snowflake,
  Square,
  Sun,
  Trash2,
  X,
  ZoomOut,
} from 'lucide-react';
import {
  generatePixQrDataUrl,
  getPayPalDonateUrl,
  PAYPAL_EMAIL,
  PIX_KEY,
} from './pixDonate';
import {
  AnimateGroup,
  AnimatePlaybackState,
  BeamerNavInfo,
  CompileTexResult,
  DeckTab,
  DualMode,
  FitMode,
  LogicalFrame,
  MediaOverlay,
  MediaPlaybackState,
  MonitorInfo,
  OutlineSection,
  RemoteCommandPayload,
  RemoteStatus,
  SearchMatch,
  SessionData,
  Stroke,
  SyncPayload,
  SyncTexTarget,
  TexDiagnostic,
  ToolMode,
  ZoomRect,
} from './types';
import {
  parseNoteMd,
  parsePdfpcNotes,
  serializeNoteMd,
  splitNoteLines,
} from './notesUtils';
import {
  computePace,
  createEmptySession,
  formatClock,
} from './analyticsUtils';
import { MarkdownNotes } from './components/MarkdownNotes';
import { TeleprompterModal } from './components/TeleprompterModal';
import { AnalyticsModal } from './components/AnalyticsModal';
import { AccessibilityPanel } from './components/AccessibilityPanel';
import { RemoteControlModal } from './components/RemoteControlModal';
import { SelfUpdateModal } from './components/SelfUpdateModal';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const NOTES_PREFIX = 'forjaslide_notes_v1_';
const SECTION_COLORS = ['#38bdf8', '#22c55e', '#f59e0b', '#a855f7', '#f43f5e', '#14b8a6'];
const INK_COLORS = [
  { id: '#f43f5e', label: 'Vermelho' },
  { id: '#38bdf8', label: 'Azul' },
  { id: '#22c55e', label: 'Verde' },
  { id: '#facc15', label: 'Amarelo' },
];

function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function toSlideCoords(
  nx: number,
  ny: number,
  zoomRect: ZoomRect | null
): { x: number; y: number } {
  if (!zoomRect) return { x: nx, y: ny };
  const [x0, y0, x1, y1] = zoomRect;
  return {
    x: x0 + nx * (x1 - x0),
    y: y0 + ny * (y1 - y0),
  };
}

function toViewCoords(
  sx: number,
  sy: number,
  zoomRect: ZoomRect | null
): { x: number; y: number } {
  if (!zoomRect) return { x: sx, y: sy };
  const [x0, y0, x1, y1] = zoomRect;
  return {
    x: (sx - x0) / Math.max(0.001, x1 - x0),
    y: (sy - y0) / Math.max(0.001, y1 - y0),
  };
}

function computeZoomRect(
  current: ZoomRect | null,
  factor: number,
  anchorX: number,
  anchorY: number
): ZoomRect | null {
  const [x0, y0, x1, y1] = current ?? [0, 0, 1, 1];
  const curSize = x1 - x0;
  const nextSize = Math.max(0.18, Math.min(1, curSize / factor));
  if (nextSize >= 0.995) return null;

  const slideAx = x0 + anchorX * curSize;
  const slideAy = y0 + anchorY * (y1 - y0);

  let nx0 = slideAx - anchorX * nextSize;
  let ny0 = slideAy - anchorY * nextSize;
  nx0 = Math.max(0, Math.min(1 - nextSize, nx0));
  ny0 = Math.max(0, Math.min(1 - nextSize, ny0));
  return [nx0, ny0, nx0 + nextSize, ny0 + nextSize];
}

async function extractPageMediaAndAnimations(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNum: number,
  pdfPath: string,
  isDual: boolean
): Promise<{ media: MediaOverlay[]; animations: AnimateGroup[] }> {
  const media: MediaOverlay[] = [];
  const animMap = new Map<
    string,
    { frames: Array<{ idx: number; id: string }>; rect: [number, number, number, number] }
  >();

  try {
    const page = await doc.getPage(pageNum);
    const vp = page.getViewport({ scale: 1 });
    const sliceW = isDual ? vp.width / 2 : vp.width;
    const annots = await page.getAnnotations();

    for (let i = 0; i < annots.length; i++) {
      const a = annots[i] as {
        subtype?: string;
        url?: string;
        unsafeUrl?: string;
        rect?: number[];
        fieldName?: string;
        id?: string;
      };
      if (!a.rect || a.rect.length < 4) continue;
      const converted = vp.convertToViewportRectangle(a.rect);
      const x0 = Math.min(converted[0], converted[2]) / sliceW;
      const y0 = Math.min(converted[1], converted[3]) / vp.height;
      const x1 = Math.max(converted[0], converted[2]) / sliceW;
      const y1 = Math.max(converted[1], converted[3]) / vp.height;
      if (x0 >= 1) continue; // skip right-hand Beamer notes half
      const normRect: [number, number, number, number] = [
        Math.max(0, x0),
        Math.max(0, y0),
        Math.min(1, x1),
        Math.min(1, y1),
      ];

      if (a.subtype === 'Link') {
        const rawUrl = (a.url || a.unsafeUrl || '').trim();
        if (!rawUrl) continue;
        const isVideoUri =
          rawUrl.startsWith('forjaslide-video:') ||
          /\.(mp4|webm|mov|gif)(\?.*)?$/i.test(rawUrl);
        if (!isVideoUri) continue;

        let src = rawUrl;
        if (!/^https?:\/\//i.test(rawUrl)) {
          try {
            const resolved = await invoke<string>('resolve_media_path', {
              pdfPath,
              rawUri: rawUrl,
            });
            src = convertFileSrc(resolved);
          } catch {
            continue;
          }
        }
        const isGif = /\.gif(\?.*)?$/i.test(rawUrl);
        media.push({
          id: `${pageNum}_media_${i}`,
          src,
          isGif,
          rect: normRect,
        });
      } else if (a.subtype === 'Widget') {
        const key = (a.fieldName || a.id || '').trim();
        const m = key.match(/^(.+)\.(\d+)$/);
        if (m) {
          const animId = m[1];
          const frameIdx = parseInt(m[2], 10);
          const existing = animMap.get(animId);
          if (existing) {
            existing.frames.push({ idx: frameIdx, id: a.id || key });
          } else {
            animMap.set(animId, {
              frames: [{ idx: frameIdx, id: a.id || key }],
              rect: normRect,
            });
          }
        }
      }
    }
  } catch {
    // ignore annotation extraction errors
  }

  const animations: AnimateGroup[] = [];
  animMap.forEach((val, id) => {
    val.frames.sort((a, b) => a.idx - b.idx);
    if (val.frames.length > 1) {
      animations.push({
        id,
        frameIds: val.frames.map((f) => f.id),
        rect: val.rect,
      });
    }
  });

  return { media, animations };
}

function getLogicalFrame(frames: LogicalFrame[], page: number): LogicalFrame | null {
  return frames.find((f) => page >= f.firstPage && page <= f.lastPage) ?? null;
}

async function buildLogicalFrames(
  doc: pdfjsLib.PDFDocumentProxy,
  navInfo: BeamerNavInfo | null
): Promise<LogicalFrame[]> {
  if (navInfo && navInfo.frames.length > 0) {
    return navInfo.frames.map(([firstPage, lastPage], idx) => ({
      index: idx + 1,
      firstPage,
      lastPage,
      title: `Frame ${idx + 1}`,
      isBackup: navInfo.appendix_start !== null && firstPage >= navInfo.appendix_start,
    }));
  }

  try {
    const labels = await doc.getPageLabels();
    if (labels && labels.length === doc.numPages) {
      const grouped: LogicalFrame[] = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const lbl = (labels[p - 1] || '').trim();
        const prev = grouped[grouped.length - 1];
        if (prev && lbl && prev.title === lbl) {
          prev.lastPage = p;
        } else {
          grouped.push({
            index: grouped.length + 1,
            firstPage: p,
            lastPage: p,
            title: lbl || `Frame ${grouped.length + 1}`,
            isBackup: false,
          });
        }
      }
      if (grouped.length > 0) return grouped;
    }
  } catch {
    // fallback below
  }

  return Array.from({ length: doc.numPages }, (_, i) => ({
    index: i + 1,
    firstPage: i + 1,
    lastPage: i + 1,
    title: `Frame ${i + 1}`,
    isBackup: false,
  }));
}

async function extractPdfOutline(doc: pdfjsLib.PDFDocumentProxy): Promise<OutlineSection[]> {
  try {
    const raw = await doc.getOutline();
    if (!raw || raw.length === 0) return [];
    const sections: OutlineSection[] = [];
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      let page = 1;
      try {
        let dest = item.dest;
        if (typeof dest === 'string') {
          dest = await doc.getDestination(dest);
        }
        if (Array.isArray(dest) && dest[0]) {
          const idx = await doc.getPageIndex(dest[0] as Parameters<typeof doc.getPageIndex>[0]);
          page = idx + 1;
        }
      } catch {
        // fallback to page 1
      }
      sections.push({
        title: item.title || `Seção ${i + 1}`,
        page,
        color: SECTION_COLORS[i % SECTION_COLORS.length],
      });
    }
    return sections.sort((a, b) => a.page - b.page);
  } catch {
    return [];
  }
}

async function renderPdfSlice(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNum: number,
  canvas: HTMLCanvasElement,
  baseScale: number,
  slice: 'full' | 'left' | 'right',
  zoomRect: ZoomRect | null = null
): Promise<{ isWideBeamer: boolean }> {
  const page = await doc.getPage(pageNum);
  const zoomBoost = zoomRect ? Math.min(2.8, 1 / Math.max(0.18, zoomRect[2] - zoomRect[0])) : 1;
  const vp = page.getViewport({ scale: baseScale * zoomBoost });
  const isWideBeamer = vp.width / vp.height > 2.2;

  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.floor(vp.width));
  off.height = Math.max(1, Math.floor(vp.height));
  const offCtx = off.getContext('2d');
  if (!offCtx) return { isWideBeamer };

  await page.render({ canvasContext: offCtx, viewport: vp, canvas: off }).promise;

  const ctx = canvas.getContext('2d');
  if (!ctx) return { isWideBeamer };

  const sliceW = slice === 'full' ? off.width : Math.floor(off.width / 2);
  const sliceX = slice === 'right' ? sliceW : 0;
  const sliceH = off.height;

  if (!zoomRect) {
    canvas.width = sliceW;
    canvas.height = sliceH;
    ctx.drawImage(off, sliceX, 0, sliceW, sliceH, 0, 0, sliceW, sliceH);
  } else {
    const [x0, y0, x1, y1] = zoomRect;
    const sx = sliceX + x0 * sliceW;
    const sy = y0 * sliceH;
    const sw = Math.max(1, (x1 - x0) * sliceW);
    const sh = Math.max(1, (y1 - y0) * sliceH);
    canvas.width = Math.max(1, Math.floor(sw));
    canvas.height = Math.max(1, Math.floor(sh));
    ctx.drawImage(off, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  }

  return { isWideBeamer };
}

export default function App() {
  const isAudience = useMemo(() => {
    const flagged = (window as unknown as { __FORJASLIDE_IS_AUDIENCE__?: boolean })
      .__FORJASLIDE_IS_AUDIENCE__;
    return flagged === true || new URLSearchParams(window.location.search).get('view') === 'audience';
  }, []);

  const [themeMode, setThemeMode] = useState<'dark' | 'light'>('dark');

  // Audience-only state
  const [audPdfDoc, setAudPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [audPage, setAudPage] = useState(1);
  const [audDualMode, setAudDualMode] = useState<DualMode>('auto');
  const [audFitMode, setAudFitMode] = useState<FitMode>('fit');
  const [audZoomRect, setAudZoomRect] = useState<ZoomRect | null>(null);
  const [audBlack, setAudBlack] = useState(false);
  const [audWhite, setAudWhite] = useState(false);
  const [audLaser, setAudLaser] = useState<{ x: number; y: number } | null>(null);
  const [audStrokes, setAudStrokes] = useState<Stroke[]>([]);
  const [audMediaOverlays, setAudMediaOverlays] = useState<MediaOverlay[]>([]);
  const [audMediaState, setAudMediaState] = useState<Record<string, MediaPlaybackState>>({});
  const [audAnimateState, setAudAnimateState] = useState<Record<string, number>>({});
  const audVideoRefs = useRef<Record<string, HTMLVideoElement | null>>({});

  // Presenter media & animate state
  const [mediaOverlays, setMediaOverlays] = useState<MediaOverlay[]>([]);
  const [mediaState, setMediaState] = useState<Record<string, MediaPlaybackState>>({});
  const [animateGroups, setAnimateGroups] = useState<AnimateGroup[]>([]);
  const [animatePlayback, setAnimatePlayback] = useState<Record<string, AnimatePlaybackState>>({});
  const presenterVideoRefs = useRef<Record<string, HTMLVideoElement | null>>({});

  // Presenter multi-tab state
  const [tabs, setTabs] = useState<DeckTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const pdfDocsRef = useRef<Record<string, pdfjsLib.PDFDocumentProxy>>({});
  const textCacheRef = useRef<Record<string, Record<number, string>>>({});

  // Presenter shared controls
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [selectedMonitor, setSelectedMonitor] = useState<number>(0);
  const [audienceActive, setAudienceActive] = useState(false);
  const [singleScreenPrompt, setSingleScreenPrompt] = useState(false);
  const [extendingDisplay, setExtendingDisplay] = useState(false);
  const [fitMode, setFitMode] = useState<FitMode>('fit');
  const [isFrozen, setIsFrozen] = useState(false);
  const [frozenPage, setFrozenPage] = useState<number | null>(null);
  const [zoomRect, setZoomRect] = useState<ZoomRect | null>(null);

  const [blackScreen, setBlackScreen] = useState(false);
  const [whiteScreen, setWhiteScreen] = useState(false);
  const [tool, setTool] = useState<ToolMode>('laser');
  const [inkColor, setInkColor] = useState<string>(INK_COLORS[0].id);
  const [laserPos, setLaserPos] = useState<{ x: number; y: number } | null>(null);
  const drawingRef = useRef(false);
  const panningRef = useRef<{ lastX: number; lastY: number } | null>(null);

  const [timerRunning, setTimerRunning] = useState(false);
  const [showThumbs, setShowThumbs] = useState(true);
  const [largeSlide, setLargeSlide] = useState(false);

  // Notes & Reading Guide & Teleprompter
  const [editingNotes, setEditingNotes] = useState(false);
  const [notesFontSize, setNotesFontSize] = useState(14);
  const [noteLineIndex, setNoteLineIndex] = useState<number | null>(0);
  const [notesSavedTag, setNotesSavedTag] = useState<string | null>(null);
  const [teleprompterOpen, setTeleprompterOpen] = useState(false);

  // Search & Analytics & Donate
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchMatch[]>([]);
  const [searching, setSearching] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [a11yOpen, setA11yOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [remoteStatus, setRemoteStatus] = useState<RemoteStatus>({
    running: false,
    port: 0,
    lanIp: '127.0.0.1',
    url: '',
    pin: '',
    clients: 0,
  });
  const [remoteQrUrl, setRemoteQrUrl] = useState('');
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [isMobile, setIsMobile] = useState<boolean>(false);
  const mobileFileInputRef = useRef<HTMLInputElement | null>(null);
  const touchSwipeStartXRef = useRef<number | null>(null);
  const remoteImgVersionRef = useRef(0);
  const lastRemoteSlideKeyRef = useRef('');

  const [donateOpen, setDonateOpen] = useState(false);
  const [compilingTex, setCompilingTex] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [syncTexToast, setSyncTexToast] = useState<string | null>(null);
  const watchedMtimesRef = useRef<{ tex?: number; pdf?: number }>({});
  const [pixQrUrl, setPixQrUrl] = useState('');
  const [pixBrCode, setPixBrCode] = useState('');
  const [copyTag, setCopyTag] = useState<string | null>(null);

  const currentCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasBoxRef = useRef<HTMLDivElement | null>(null);
  const [canvasBoxSize, setCanvasBoxSize] = useState<{ w: number; h: number }>({ w: 900, h: 600 });
  const nextCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const notesCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const audienceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? null,
    [tabs, activeTabId]
  );

  const activeDoc = activeTab ? pdfDocsRef.current[activeTab.id] ?? null : null;
  const isDualActive =
    activeTab !== null &&
    (activeTab.dualMode === 'right' || (activeTab.dualMode === 'auto' && activeTab.detectedWide));

  const updateActiveTab = useCallback(
    (updater: (tab: DeckTab) => DeckTab) => {
      if (!activeTabId) return;
      setTabs((prev) => prev.map((t) => (t.id === activeTabId ? updater(t) : t)));
    },
    [activeTabId]
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', themeMode);
  }, [themeMode]);

  useEffect(() => {
    if (isAudience) return;
    const el = canvasBoxRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 40 && r.height > 40) {
        setCanvasBoxSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isAudience, largeSlide, showThumbs]);

  const loadPdfIntoTab = useCallback(
    async (
      path: string,
      texMeta?: {
        texPath: string;
        engine: string;
        diagnostics: TexDiagnostic[];
      },
      overrideBytes?: Uint8Array
    ) => {
      const existing = tabs.find((t) => t.pdfPath === path);
      if (existing) {
        setActiveTabId(existing.id);
        if (texMeta) {
          setTabs((prev) =>
            prev.map((t) =>
              t.id === existing.id
                ? {
                    ...t,
                    texPath: texMeta.texPath,
                    engine: texMeta.engine,
                    diagnostics: texMeta.diagnostics,
                  }
                : t
            )
          );
        }
        setZoomRect(null);
        return;
      }

      const data = overrideBytes
        ? overrideBytes
        : new Uint8Array(await invoke<number[]>('read_pdf_bytes', { path }));
      const doc = await pdfjsLib.getDocument({ data }).promise;
      const name = path.split(/[\\/]/).pop() || path;
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      pdfDocsRef.current[id] = doc;

      // Load .note.md vs .pdfpc (by newest mtime) -> fallback .tex \note{} -> fallback localStorage
      let customNotes: Record<number, string> = {};
      try {
        const res = await invoke<{ source: string; content: string } | null>(
          'load_notes_with_priority',
          { pdfPath: path }
        );
        if (res) {
          customNotes =
            res.source === 'pdfpc' ? parsePdfpcNotes(res.content) : parseNoteMd(res.content);
        } else {
          const texNotes = await invoke<{ tex_path: string; notes: Record<number, string> } | null>(
            'load_tex_notes',
            { pdfPath: path }
          );
          if (texNotes && Object.keys(texNotes.notes).length > 0) {
            customNotes = texNotes.notes;
          } else {
            const saved = localStorage.getItem(`${NOTES_PREFIX}${name}`);
            if (saved) customNotes = JSON.parse(saved);
          }
        }
      } catch {
        customNotes = {};
      }

      // Load previous rehearsal session if present
      let prevSession: SessionData | null = null;
      try {
        const rawSess = await invoke<string | null>('load_session_analytics', { pdfPath: path });
        if (rawSess) prevSession = JSON.parse(rawSess) as SessionData;
      } catch {
        prevSession = null;
      }

      let navInfo: BeamerNavInfo | null = null;
      try {
        navInfo = await invoke<BeamerNavInfo | null>('read_beamer_nav', { pdfPath: path });
      } catch {
        navInfo = null;
      }
      const logicalFrames = await buildLogicalFrames(doc, navInfo);
      const outline = await extractPdfOutline(doc);
      const session = createEmptySession();
      session.visits[1] = 1;

      const newTab: DeckTab = {
        id,
        pdfPath: path,
        texPath: texMeta?.texPath ?? null,
        engine: texMeta?.engine ?? null,
        diagnostics: texMeta?.diagnostics ?? [],
        pdfName: name,
        numPages: doc.numPages,
        currentPage: 1,
        dualMode: 'auto',
        detectedWide: false,
        strokesByPage: {},
        bookmarks: [],
        customNotes,
        elapsedSec: 0,
        targetMinutes: 20,
        session,
        prevSession,
        outline,
        logicalFrames,
      };

      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(id);
      setZoomRect(null);
      setIsFrozen(false);
      setFrozenPage(null);
      setNoteLineIndex(0);
    },
    [tabs]
  );

  const openDeckFromPath = useCallback(
    async (path: string) => {
      if (path.toLowerCase().endsWith('.tex')) {
        setCompilingTex(true);
        try {
          const res = await invoke<CompileTexResult>('compile_tex_deck', { texPath: path });
          if (res.diagnostics.some((d) => d.severity === 'error')) {
            setDiagnosticsOpen(true);
          }
          if (res.pdf_path) {
            await loadPdfIntoTab(res.pdf_path, {
              texPath: res.tex_root,
              engine: res.engine,
              diagnostics: res.diagnostics,
            });
          }
        } catch (err) {
          setSyncTexToast(`Erro ao compilar .tex: ${String(err)}`);
          window.setTimeout(() => setSyncTexToast(null), 3500);
        } finally {
          setCompilingTex(false);
        }
      } else {
        await loadPdfIntoTab(path);
      }
    },
    [loadPdfIntoTab]
  );

  // Audience PDF loader
  const loadAudiencePdf = useCallback(async (path: string) => {
    const bytes = await invoke<number[]>('read_pdf_bytes', { path });
    const data = new Uint8Array(bytes);
    const doc = await pdfjsLib.getDocument({ data }).promise;
    setAudPdfDoc((prev) => {
      void prev?.destroy();
      return doc;
    });
  }, []);

  // Presenter startup: monitors + hot-plug polling + CLI arg + Pix QR
  useEffect(() => {
    if (isAudience) return;

    const refreshMonitors = (isInitial: boolean) => {
      invoke<MonitorInfo[]>('list_monitors')
        .then((list) => {
          setMonitors((prev) => {
            const external = list.find((m) => !m.is_presenter);
            if (!isInitial && list.length > prev.length && external) {
              setSelectedMonitor(external.index);
            } else if (isInitial && external) {
              setSelectedMonitor(external.index);
            } else if (isInitial && list.length > 1) {
              setSelectedMonitor(1);
            }
            return list;
          });
        })
        .catch(() => {});
    };

    invoke<{ os: string; isMobile: boolean }>('get_platform_info')
      .then((info) => {
        if (info?.isMobile) setIsMobile(true);
      })
      .catch(() => {});

    refreshMonitors(true);
    const pollId = window.setInterval(() => refreshMonitors(false), 4000);

    invoke<string | null>('get_initial_pdf_arg')
      .then((arg) => {
        if (arg) void openDeckFromPath(arg);
      })
      .catch(() => {});

    generatePixQrDataUrl('DoacaoForjaSlide')
      .then(({ brCode, qrUrl }) => {
        setPixBrCode(brCode);
        setPixQrUrl(qrUrl);
      })
      .catch(() => {});

    return () => window.clearInterval(pollId);
  }, [isAudience]);

  // Reload PDF in place preserving currentPage, notes, timer and ink
  const reloadActivePdfInPlace = useCallback(
    async (tabId: string, pdfPathToLoad: string) => {
      try {
        const bytes = await invoke<number[]>('read_pdf_bytes', { path: pdfPathToLoad });
        const doc = await pdfjsLib.getDocument({ data: new Uint8Array(bytes) }).promise;
        const prevDoc = pdfDocsRef.current[tabId];
        pdfDocsRef.current[tabId] = doc;
        void prevDoc?.destroy();
        delete textCacheRef.current[tabId];

        let navInfo: BeamerNavInfo | null = null;
        try {
          navInfo = await invoke<BeamerNavInfo | null>('read_beamer_nav', {
            pdfPath: pdfPathToLoad,
          });
        } catch {
          navInfo = null;
        }
        const logicalFrames = await buildLogicalFrames(doc, navInfo);
        const outline = await extractPdfOutline(doc);

        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  numPages: doc.numPages,
                  currentPage: Math.max(1, Math.min(doc.numPages, t.currentPage)),
                  logicalFrames,
                  outline,
                }
              : t
          )
        );
      } catch {
        // ignore transient read error during write
      }
    },
    []
  );

  // File Watcher (1s mtime polling on .tex and .pdf)
  useEffect(() => {
    if (isAudience || !activeTab) return;
    let cancelled = false;

    const initMtimes = async () => {
      watchedMtimesRef.current = {
        tex: activeTab.texPath
          ? await invoke<number>('get_file_mtime', { path: activeTab.texPath }).catch(() => undefined)
          : undefined,
        pdf: await invoke<number>('get_file_mtime', { path: activeTab.pdfPath }).catch(
          () => undefined
        ),
      };
    };
    void initMtimes();

    const id = window.setInterval(async () => {
      if (cancelled || compilingTex) return;
      if (activeTab.texPath) {
        const texMtime = await invoke<number>('get_file_mtime', {
          path: activeTab.texPath,
        }).catch(() => undefined);
        if (
          texMtime !== undefined &&
          watchedMtimesRef.current.tex !== undefined &&
          texMtime > watchedMtimesRef.current.tex
        ) {
          watchedMtimesRef.current.tex = texMtime;
          setCompilingTex(true);
          try {
            const res = await invoke<CompileTexResult>('compile_tex_deck', {
              texPath: activeTab.texPath,
            });
            setTabs((prev) =>
              prev.map((t) =>
                t.id === activeTab.id
                  ? { ...t, engine: res.engine, diagnostics: res.diagnostics }
                  : t
              )
            );
            if (res.diagnostics.some((d) => d.severity === 'error')) {
              setDiagnosticsOpen(true);
            }
            if (res.pdf_path) {
              await reloadActivePdfInPlace(activeTab.id, res.pdf_path);
              watchedMtimesRef.current.pdf = await invoke<number>('get_file_mtime', {
                path: res.pdf_path,
              }).catch(() => undefined);
            }
          } finally {
            setCompilingTex(false);
          }
          return;
        }
      }

      const pdfMtime = await invoke<number>('get_file_mtime', {
        path: activeTab.pdfPath,
      }).catch(() => undefined);
      if (
        pdfMtime !== undefined &&
        watchedMtimesRef.current.pdf !== undefined &&
        pdfMtime > watchedMtimesRef.current.pdf
      ) {
        watchedMtimesRef.current.pdf = pdfMtime;
        await reloadActivePdfInPlace(activeTab.id, activeTab.pdfPath);
      }
    }, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [isAudience, activeTab?.id, activeTab?.texPath, activeTab?.pdfPath, compilingTex, reloadActivePdfInPlace]);

  // Timer & rehearsal session tick (1s)
  useEffect(() => {
    if (isAudience || !timerRunning || !activeTabId) return;
    const id = window.setInterval(() => {
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== activeTabId) return t;
          const p = t.currentPage;
          const frameIdx = getLogicalFrame(t.logicalFrames, p)?.index ?? p;
          return {
            ...t,
            elapsedSec: t.elapsedSec + 1,
            session: {
              ...t.session,
              totalSecs: t.session.totalSecs + 1,
              perFrame: {
                ...t.session.perFrame,
                [frameIdx]: (t.session.perFrame[frameIdx] || 0) + 1,
              },
            },
          };
        })
      );
    }, 1000);
    return () => window.clearInterval(id);
  }, [isAudience, timerRunning, activeTabId]);

  // Auto-save rehearsal session every 12s while running
  useEffect(() => {
    if (isAudience || !timerRunning || !activeTab) return;
    const id = window.setInterval(() => {
      invoke('save_session_analytics', {
        pdfPath: activeTab.pdfPath,
        json: JSON.stringify(activeTab.session),
      }).catch(() => {});
    }, 12000);
    return () => window.clearInterval(id);
  }, [isAudience, timerRunning, activeTab]);

  // Debounced auto-save .note.md when notes change
  useEffect(() => {
    if (isAudience || !activeTab) return;
    const timer = window.setTimeout(() => {
      const md = serializeNoteMd(activeTab.customNotes);
      invoke('save_sidecar_notes', { pdfPath: activeTab.pdfPath, content: md })
        .then(() => {
          setNotesSavedTag('Salvo em .note.md');
          window.setTimeout(() => setNotesSavedTag(null), 1800);
        })
        .catch(() => {});
      localStorage.setItem(
        `${NOTES_PREFIX}${activeTab.pdfName}`,
        JSON.stringify(activeTab.customNotes)
      );
    }, 700);
    return () => window.clearTimeout(timer);
  }, [isAudience, activeTab?.id, activeTab?.customNotes]);

  // Audience listener + pull initial state + Esc/F5 close
  const audPdfPathRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isAudience) return;

    const applySyncPayload = async (raw: string) => {
      try {
        const payload = JSON.parse(raw) as SyncPayload;
        setAudBlack(payload.blackScreen);
        setAudWhite(payload.whiteScreen);
        setAudFitMode(payload.fitMode);
        setAudDualMode(payload.dualMode);
        if (!payload.frozen) {
          setAudLaser(payload.laserPos);
          setAudStrokes(payload.strokes);
          setAudZoomRect(payload.zoomRect);
          setAudPage(payload.currentPage);
          if (payload.mediaState) setAudMediaState(payload.mediaState);
          if (payload.animateState) setAudAnimateState(payload.animateState);
        }
        if (payload.pdfPath && payload.pdfPath !== audPdfPathRef.current) {
          audPdfPathRef.current = payload.pdfPath;
          await loadAudiencePdf(payload.pdfPath);
          setAudPage(payload.currentPage);
        }
      } catch {
        // ignore
      }
    };

    invoke<string | null>('get_latest_slide_state')
      .then((raw) => {
        if (raw) void applySyncPayload(raw);
      })
      .catch(() => {});

    const unlistenPromise = listen<string>('slide-sync', (ev) => {
      void applySyncPayload(ev.payload);
    });

    void unlistenPromise.then(() => {
      void emit('audience-ready');
    });

    const onAudKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'F5') {
        e.preventDefault();
        void invoke('close_audience_window');
      } else if (
        e.key === 'ArrowRight' ||
        e.key === ' ' ||
        e.key === 'PageDown' ||
        e.key === 'Enter'
      ) {
        e.preventDefault();
        void emit('audience-nav', 'next');
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || e.key === 'Backspace') {
        e.preventDefault();
        void emit('audience-nav', 'prev');
      }
    };
    window.addEventListener('keydown', onAudKey);

    return () => {
      window.removeEventListener('keydown', onAudKey);
      void unlistenPromise.then((fn) => fn());
    };
  }, [isAudience, loadAudiencePdf]);

  // Presenter: listen for audience-ready & audience-closed
  const buildSyncPayload = useCallback((): SyncPayload => {
    const audTargetPage = isFrozen && frozenPage ? frozenPage : activeTab?.currentPage ?? 1;
    const currentStrokes = activeTab ? activeTab.strokesByPage[audTargetPage] ?? [] : [];
    const animOut: Record<string, number> = {};
    Object.entries(animatePlayback).forEach(([id, st]) => {
      animOut[id] = st.frame;
    });
    return {
      pdfPath: activeTab?.pdfPath ?? null,
      currentPage: audTargetPage,
      dualMode: activeTab?.dualMode ?? 'auto',
      fitMode,
      frozen: isFrozen,
      zoomRect: isFrozen ? null : zoomRect,
      blackScreen,
      whiteScreen,
      laserPos: isFrozen ? null : laserPos,
      strokes: currentStrokes,
      mediaState,
      animateState: animOut,
    };
  }, [
    activeTab,
    fitMode,
    isFrozen,
    frozenPage,
    zoomRect,
    blackScreen,
    whiteScreen,
    laserPos,
    mediaState,
    animatePlayback,
  ]);

  useEffect(() => {
    if (isAudience) return;
    const u1 = listen('audience-ready', () => {
      invoke('sync_slide_state', { stateJson: JSON.stringify(buildSyncPayload()) }).catch(() => {});
    });
    const u2 = listen('audience-closed', () => {
      setAudienceActive(false);
    });
    const u3 = listen<string>('audience-nav', (ev) => {
      if (!activeTab) return;
      const delta = ev.payload === 'next' ? 1 : ev.payload === 'prev' ? -1 : 0;
      if (delta === 0) return;
      const clamped = Math.max(1, Math.min(activeTab.numPages, activeTab.currentPage + delta));
      if (clamped !== activeTab.currentPage) {
        updateActiveTab((t) => ({ ...t, currentPage: clamped }));
      }
    });
    return () => {
      void u1.then((fn) => fn());
      void u2.then((fn) => fn());
      void u3.then((fn) => fn());
    };
  }, [isAudience, buildSyncPayload, activeTab, updateActiveTab]);

  // Sync Presenter -> Audience
  useEffect(() => {
    if (isAudience) return;
    invoke('sync_slide_state', { stateJson: JSON.stringify(buildSyncPayload()) }).catch(() => {});
  }, [isAudience, buildSyncPayload, audienceActive]);

  // Render Presenter canvases
  useEffect(() => {
    if (
      isAudience ||
      !activeDoc ||
      !activeTab ||
      activeTab.currentPage < 1 ||
      activeTab.currentPage > activeDoc.numPages
    )
      return;

    let cancelled = false;
    (async () => {
      if (currentCanvasRef.current) {
        const page = await activeDoc.getPage(activeTab.currentPage);
        const vp = page.getViewport({ scale: 1 });
        const wide = vp.width / vp.height > 2.2;
        if (cancelled) return;
        if (wide !== activeTab.detectedWide) {
          updateActiveTab((t) => ({ ...t, detectedWide: wide }));
        }
        const useDual =
          activeTab.dualMode === 'right' || (activeTab.dualMode === 'auto' && wide);
        const baseSliceW = useDual ? vp.width / 2 : vp.width;
        const baseSliceH = vp.height;
        const cssFitScale = Math.min(
          Math.max(100, canvasBoxSize.w - 8) / Math.max(1, baseSliceW),
          Math.max(100, canvasBoxSize.h - 8) / Math.max(1, baseSliceH)
        );
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const renderScale = Math.max(1.2, Math.min(5, cssFitScale * dpr));
        await renderPdfSlice(
          activeDoc,
          activeTab.currentPage,
          currentCanvasRef.current,
          renderScale,
          useDual ? 'left' : 'full',
          zoomRect
        );
        currentCanvasRef.current.style.width = `${Math.floor(baseSliceW * cssFitScale)}px`;
        currentCanvasRef.current.style.height = `${Math.floor(baseSliceH * cssFitScale)}px`;

        const extracted = await extractPageMediaAndAnimations(
          activeDoc,
          activeTab.currentPage,
          activeTab.pdfPath,
          useDual
        );
        if (!cancelled) {
          setMediaOverlays(extracted.media);
          setAnimateGroups(extracted.animations);
          setAnimatePlayback((prev) => {
            const next: Record<string, AnimatePlaybackState> = {};
            for (const g of extracted.animations) {
              next[g.id] = prev[g.id] ?? {
                frame: 0,
                total: g.frameIds.length,
                playing: false,
                mode: 'loop',
                dir: 1,
              };
            }
            return next;
          });
        }
        if (useDual && notesCanvasRef.current) {
          await renderPdfSlice(
            activeDoc,
            activeTab.currentPage,
            notesCanvasRef.current,
            1.3,
            'right'
          );
        }
        if (nextCanvasRef.current) {
          if (activeTab.currentPage < activeDoc.numPages) {
            await renderPdfSlice(
              activeDoc,
              activeTab.currentPage + 1,
              nextCanvasRef.current,
              0.9,
              useDual ? 'left' : 'full'
            );
          } else {
            const ctx = nextCanvasRef.current.getContext('2d');
            if (ctx) {
              ctx.clearRect(0, 0, nextCanvasRef.current.width, nextCanvasRef.current.height);
            }
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isAudience,
    activeDoc,
    activeTab?.id,
    activeTab?.currentPage,
    activeTab?.dualMode,
    zoomRect,
    canvasBoxSize,
  ]);

  // Render Audience canvas
  useEffect(() => {
    if (!isAudience || !audPdfDoc || audPage < 1 || audPage > audPdfDoc.numPages) return;
    let cancelled = false;
    (async () => {
      if (audienceCanvasRef.current) {
        const page = await audPdfDoc.getPage(audPage);
        const vp = page.getViewport({ scale: 1 });
        const wide = vp.width / vp.height > 2.2;
        if (cancelled) return;
        const useDual = audDualMode === 'right' || (audDualMode === 'auto' && wide);
        const baseSliceW = useDual ? vp.width / 2 : vp.width;
        const baseSliceH = vp.height;
        const fitScale = Math.min(
          window.innerWidth / Math.max(1, baseSliceW),
          window.innerHeight / Math.max(1, baseSliceH)
        );
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        await renderPdfSlice(
          audPdfDoc,
          audPage,
          audienceCanvasRef.current,
          Math.max(1.5, Math.min(6, fitScale * dpr)),
          useDual ? 'left' : 'full',
          audZoomRect
        );
        audienceCanvasRef.current.style.width = `${Math.floor(baseSliceW * fitScale)}px`;
        audienceCanvasRef.current.style.height = `${Math.floor(baseSliceH * fitScale)}px`;

        if (audPdfPathRef.current) {
          const extracted = await extractPageMediaAndAnimations(
            audPdfDoc,
            audPage,
            audPdfPathRef.current,
            useDual
          );
          if (!cancelled) {
            setAudMediaOverlays(extracted.media);
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAudience, audPdfDoc, audPage, audDualMode, audZoomRect]);

  const goPage = useCallback(
    (next: number) => {
      if (!activeTab) return;
      const clamped = Math.max(1, Math.min(activeTab.numPages, next));
      if (clamped !== activeTab.currentPage) {
        setZoomRect(null);
        setNoteLineIndex(0);
        const prevFrameIdx = getLogicalFrame(activeTab.logicalFrames, activeTab.currentPage)?.index;
        const nextFrameIdx = getLogicalFrame(activeTab.logicalFrames, clamped)?.index ?? clamped;
        updateActiveTab((t) => ({
          ...t,
          currentPage: clamped,
          session:
            nextFrameIdx !== prevFrameIdx
              ? {
                  ...t.session,
                  visits: {
                    ...t.session.visits,
                    [nextFrameIdx]: (t.session.visits[nextFrameIdx] || 0) + 1,
                  },
                }
              : t.session,
        }));
      }
    },
    [activeTab, updateActiveTab]
  );

  const toggleFreeze = useCallback(() => {
    setIsFrozen((prev) => {
      if (!prev) {
        setFrozenPage(activeTab?.currentPage ?? 1);
        return true;
      }
      setFrozenPage(null);
      return false;
    });
  }, [activeTab?.currentPage]);

  const startRemoteServer = useCallback(async () => {
    setRemoteLoading(true);
    setRemoteError(null);
    try {
      const st = await invoke<RemoteStatus>('start_remote_server');
      setRemoteStatus(st);
      lastRemoteSlideKeyRef.current = '';
      if (st.url) {
        const qr = await QRCode.toDataURL(st.url, { width: 180, margin: 1 });
        setRemoteQrUrl(qr);
      }
    } catch (e) {
      setRemoteError(String(e));
    } finally {
      setRemoteLoading(false);
    }
  }, []);

  const stopRemoteServer = useCallback(async () => {
    setRemoteLoading(true);
    try {
      const st = await invoke<RemoteStatus>('stop_remote_server');
      setRemoteStatus(st);
      setRemoteQrUrl('');
    } catch (e) {
      setRemoteError(String(e));
    } finally {
      setRemoteLoading(false);
    }
  }, []);

  // Listen for Remote Control commands & client count changes
  useEffect(() => {
    if (isAudience) return;
    const uClients = listen<number>('remote-clients-changed', (ev) => {
      setRemoteStatus((prev) => ({ ...prev, clients: ev.payload }));
    });
    const uCmd = listen<RemoteCommandPayload>('remote-command', (ev) => {
      const cmd = ev.payload;
      if (!cmd) return;
      if (cmd.action === 'next' && activeTab) {
        goPage(activeTab.currentPage + 1);
      } else if (cmd.action === 'prev' && activeTab) {
        goPage(activeTab.currentPage - 1);
      } else if (cmd.action === 'goPage' && typeof cmd.page === 'number') {
        goPage(cmd.page);
      } else if (cmd.action === 'blackout') {
        setBlackScreen((v) => !v);
      } else if (cmd.action === 'frozen') {
        toggleFreeze();
      } else if (cmd.action === 'laser' && typeof cmd.x === 'number' && typeof cmd.y === 'number') {
        setLaserPos({ x: cmd.x, y: cmd.y });
      } else if (cmd.action === 'laserClear') {
        setLaserPos(null);
      }
    });
    return () => {
      void uClients.then((fn) => fn());
      void uCmd.then((fn) => fn());
    };
  }, [isAudience, activeTab, goPage, toggleFreeze]);

  // Push Presenter state & JPEG previews to Remote Control clients
  useEffect(() => {
    if (isAudience || !remoteStatus.running) return;
    const handle = window.setTimeout(() => {
      const page = activeTab?.currentPage ?? 1;
      const total = activeTab?.numPages ?? 1;
      const frames = activeTab?.logicalFrames ?? [];
      const curFrameIdx = frames.findIndex((f) => page >= f.firstPage && page <= f.lastPage);
      const curFrame = curFrameIdx >= 0 ? frames[curFrameIdx] : null;
      const slideKey = `${activeTab?.id ?? 'none'}:${page}:${activeTab?.dualMode ?? 'single'}`;
      const needImages = slideKey !== lastRemoteSlideKeyRef.current;

      let currentJpegB64: string | null = null;
      let nextJpegB64: string | null = null;
      if (needImages) {
        lastRemoteSlideKeyRef.current = slideKey;
        remoteImgVersionRef.current += 1;
        if (currentCanvasRef.current && currentCanvasRef.current.width > 0) {
          currentJpegB64 = currentCanvasRef.current.toDataURL('image/jpeg', 0.78);
        }
        if (page < total && nextCanvasRef.current && nextCanvasRef.current.width > 0) {
          nextJpegB64 = nextCanvasRef.current.toDataURL('image/jpeg', 0.7);
        } else {
          nextJpegB64 = '';
        }
      }

      const payload = {
        title: activeTab?.pdfName || 'ForjaSlide',
        page,
        numPages: total,
        frameIndex: curFrameIdx >= 0 ? curFrameIdx + 1 : 0,
        totalFrames: frames.length,
        frameTitle: curFrame?.title || '',
        isBackup: curFrame?.isBackup ?? false,
        notes: activeTab?.customNotes[page] ?? '',
        noteLineIndex,
        blackout: blackScreen,
        frozen: isFrozen,
        clockText: formatClock(activeTab?.elapsedSec ?? 0),
        timerRunning,
        hasNextSlide: page < total,
        version: remoteImgVersionRef.current,
      };

      invoke('update_remote_state', {
        stateJson: JSON.stringify(payload),
        currentJpegB64,
        nextJpegB64,
      }).catch(() => {});
    }, 180);

    return () => window.clearTimeout(handle);
  }, [
    isAudience,
    remoteStatus.running,
    activeTab?.id,
    activeTab?.pdfName,
    activeTab?.currentPage,
    activeTab?.numPages,
    activeTab?.dualMode,
    activeTab?.logicalFrames,
    activeTab?.customNotes,
    activeTab?.elapsedSec,
    noteLineIndex,
    blackScreen,
    isFrozen,
    timerRunning,
  ]);

  const launchAudienceOnMonitor = useCallback(async (monIdx: number) => {
    await invoke('open_audience_window', { monitorIndex: monIdx });
    setAudienceActive(true);
    setTimerRunning(true);
  }, []);

  const toggleAudience = useCallback(async () => {
    if (audienceActive) {
      await invoke('close_audience_window');
      setAudienceActive(false);
    } else {
      if (monitors.length <= 1) {
        setSingleScreenPrompt(true);
        return;
      }
      await launchAudienceOnMonitor(selectedMonitor);
    }
  }, [audienceActive, selectedMonitor, monitors.length, launchAudienceOnMonitor]);

  const toggleBookmark = useCallback(() => {
    if (!activeTab) return;
    const p = activeTab.currentPage;
    updateActiveTab((t) => {
      const exists = t.bookmarks.includes(p);
      return {
        ...t,
        bookmarks: exists ? t.bookmarks.filter((b) => b !== p) : [...t.bookmarks, p],
      };
    });
  }, [activeTab, updateActiveTab]);

  const toggleQuestionFlag = useCallback(() => {
    if (!activeTab) return;
    const p = activeTab.currentPage;
    updateActiveTab((t) => {
      const exists = t.session.questions.includes(p);
      return {
        ...t,
        session: {
          ...t.session,
          questions: exists
            ? t.session.questions.filter((q) => q !== p)
            : [...t.session.questions, p],
        },
      };
    });
  }, [activeTab, updateActiveTab]);

  const runSearch = useCallback(
    async (query: string) => {
      setSearchQuery(query);
      const q = query.trim().toLowerCase();
      if (!q || !activeDoc || !activeTab) {
        setSearchResults([]);
        return;
      }
      setSearching(true);
      try {
        let cache = textCacheRef.current[activeTab.id];
        if (!cache) {
          cache = {};
          for (let p = 1; p <= activeDoc.numPages; p++) {
            const page = await activeDoc.getPage(p);
            const tc = await page.getTextContent();
            cache[p] = tc.items
              .map((it) => ('str' in it ? it.str : ''))
              .join(' ')
              .replace(/\s+/g, ' ');
          }
          textCacheRef.current[activeTab.id] = cache;
        }
        const matches: SearchMatch[] = [];
        for (let p = 1; p <= activeDoc.numPages; p++) {
          const txt = cache[p] || '';
          const idx = txt.toLowerCase().indexOf(q);
          if (idx !== -1) {
            const start = Math.max(0, idx - 28);
            const end = Math.min(txt.length, idx + q.length + 45);
            matches.push({ page: p, snippet: txt.slice(start, end) });
          }
        }
        setSearchResults(matches);
      } finally {
        setSearching(false);
      }
    },
    [activeDoc, activeTab]
  );

  // Keyboard shortcuts
  useEffect(() => {
    if (isAudience) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen((v) => !v);
        setTimeout(() => searchInputRef.current?.focus(), 40);
        return;
      }
      if (teleprompterOpen) return;

      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') {
        if (e.key === 'Escape') {
          (e.target as HTMLElement).blur();
          setEditingNotes(false);
          setSearchOpen(false);
        }
        return;
      }

      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown' || e.key === 'Enter') {
        e.preventDefault();
        if (activeTab) goPage(activeTab.currentPage + 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || e.key === 'Backspace') {
        e.preventDefault();
        if (activeTab) goPage(activeTab.currentPage - 1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const lines = splitNoteLines(activeTab?.customNotes[activeTab.currentPage] || '');
        if (lines.length > 0) {
          setNoteLineIndex((g) => Math.min(lines.length - 1, (g ?? -1) + 1));
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setNoteLineIndex((g) => Math.max(0, (g ?? 1) - 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        goPage(1);
      } else if (e.key === 'End') {
        e.preventDefault();
        if (activeTab) goPage(activeTab.numPages);
      } else if (e.key === 'F5') {
        e.preventDefault();
        void toggleAudience();
      } else if (e.key === 'Escape') {
        if (searchOpen) {
          setSearchOpen(false);
        } else if (blackScreen || whiteScreen) {
          setBlackScreen(false);
          setWhiteScreen(false);
        } else if (audienceActive) {
          void invoke('close_audience_window').then(() => setAudienceActive(false));
        }
      } else if (e.key.toLowerCase() === 'b') {
        setWhiteScreen(false);
        setBlackScreen((v) => !v);
      } else if (e.key.toLowerCase() === 'w') {
        setBlackScreen(false);
        setWhiteScreen((v) => !v);
      } else if (e.key.toLowerCase() === 'f') {
        toggleFreeze();
      } else if (e.key.toLowerCase() === 'l') {
        setTool((t) => (t === 'laser' ? 'none' : 'laser'));
      } else if (e.key.toLowerCase() === 'p') {
        setTool((t) => (t === 'pen' ? 'none' : 'pen'));
      } else if (e.key.toLowerCase() === 'h') {
        setTool((t) => (t === 'highlighter' ? 'none' : 'highlighter'));
      } else if (e.key.toLowerCase() === 'e') {
        setTool((t) => (t === 'eraser' ? 'none' : 'eraser'));
      } else if (e.key.toLowerCase() === 'c') {
        if (activeTab) {
          updateActiveTab((t) => ({
            ...t,
            strokesByPage: { ...t.strokesByPage, [t.currentPage]: [] },
          }));
        }
      } else if (e.key.toLowerCase() === 'k') {
        if (activeTab) setTeleprompterOpen((v) => !v);
      } else if (e.key.toLowerCase() === 'n') {
        setLargeSlide((v) => !v);
      } else if (e.key.toLowerCase() === 'm') {
        toggleBookmark();
      } else if (e.key.toLowerCase() === 'q') {
        toggleQuestionFlag();
      } else if (e.key.toLowerCase() === 'r') {
        updateActiveTab((t) => ({ ...t, elapsedSec: 0 }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isAudience,
    teleprompterOpen,
    activeTab,
    goPage,
    toggleAudience,
    toggleFreeze,
    toggleBookmark,
    toggleQuestionFlag,
    updateActiveTab,
    searchOpen,
    blackScreen,
    whiteScreen,
    audienceActive,
  ]);

  const handleOpenPdf = async () => {
    if (isMobile && mobileFileInputRef.current) {
      mobileFileInputRef.current.click();
      return;
    }
    const selected = await open({
      filters: [{ name: 'Apresentação PDF ou LaTeX', extensions: ['pdf', 'tex'] }],
      multiple: false,
    });
    if (!selected || Array.isArray(selected)) return;
    await openDeckFromPath(selected);
  };

  const handleMobileFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    await loadPdfIntoTab(file.name, undefined, buf);
  };

  const handleImportPdfpc = async () => {
    if (!activeTab) return;
    const selected = await open({
      filters: [{ name: 'Notas pdfpc / Markdown', extensions: ['pdfpc', 'md'] }],
      multiple: false,
    });
    if (!selected || Array.isArray(selected)) return;
    const content = await invoke<string>('read_text_file', { path: selected });
    const parsed = selected.toLowerCase().endsWith('.pdfpc')
      ? parsePdfpcNotes(content)
      : parseNoteMd(content);
    updateActiveTab((t) => ({ ...t, customNotes: { ...t.customNotes, ...parsed } }));
  };

  const eraseNear = useCallback(
    (sx: number, sy: number) => {
      if (!activeTab) return;
      const page = activeTab.currentPage;
      const list = activeTab.strokesByPage[page] || [];
      if (list.length === 0) return;
      const thresh = 0.025;
      const filtered = list.filter((st) => {
        for (let i = 0; i < st.points.length; i++) {
          const p = st.points[i];
          if (i === 0 && st.points.length === 1) {
            if (Math.hypot(sx - p.x, sy - p.y) < thresh) return false;
          } else if (i > 0) {
            const prev = st.points[i - 1];
            if (distToSegment(sx, sy, prev.x, prev.y, p.x, p.y) < thresh) return false;
          }
        }
        return true;
      });
      if (filtered.length !== list.length) {
        updateActiveTab((t) => ({
          ...t,
          strokesByPage: { ...t.strokesByPage, [page]: filtered },
        }));
      }
    },
    [activeTab, updateActiveTab]
  );

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!activeTab) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const { x, y } = toSlideCoords(nx, ny, zoomRect);

    // Ctrl/Cmd+Click: SyncTeX inverse search
    if ((e.ctrlKey || e.metaKey) && activeDoc) {
      e.preventDefault();
      void (async () => {
        try {
          const page = await activeDoc.getPage(activeTab.currentPage);
          const vp = page.getViewport({ scale: 1 });
          const sliceW = isDualActive ? vp.width / 2 : vp.width;
          const xPt = x * sliceW;
          const yPt = y * vp.height;
          const target = await invoke<SyncTexTarget | null>('synctex_inverse', {
            pdfPath: activeTab.pdfPath,
            page: activeTab.currentPage,
            x: xPt,
            y: yPt,
          });
          if (target) {
            setSyncTexToast(`SyncTeX: ${target.file.split(/[\\/]/).pop()}:${target.line}`);
            window.setTimeout(() => setSyncTexToast(null), 3000);
            await invoke('open_tex_at_line', { file: target.file, line: target.line });
          } else {
            setSyncTexToast('SyncTeX: ponto sem correspondência (.synctex.gz ausente?)');
            window.setTimeout(() => setSyncTexToast(null), 2600);
          }
        } catch (err) {
          setSyncTexToast(`SyncTeX erro: ${String(err)}`);
          window.setTimeout(() => setSyncTexToast(null), 3000);
        }
      })();
      return;
    }

    if (tool === 'none' && zoomRect) {
      panningRef.current = { lastX: e.clientX, lastY: e.clientY };
      return;
    }

    if (tool === 'pen' || tool === 'highlighter') {
      drawingRef.current = true;
      const kind = tool;
      const newStroke: Stroke = {
        kind,
        color: inkColor,
        width: kind === 'highlighter' ? 18 : 4,
        points: [{ x, y }],
      };
      const page = activeTab.currentPage;
      updateActiveTab((t) => ({
        ...t,
        strokesByPage: {
          ...t.strokesByPage,
          [page]: [...(t.strokesByPage[page] || []), newStroke],
        },
        session: {
          ...t.session,
          inkStrokes: t.session.inkStrokes + 1,
        },
      }));
    } else if (tool === 'eraser') {
      drawingRef.current = true;
      eraseNear(x, y);
    }
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!activeTab) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const { x, y } = toSlideCoords(nx, ny, zoomRect);

    if (panningRef.current && zoomRect) {
      const dx = (e.clientX - panningRef.current.lastX) / rect.width;
      const dy = (e.clientY - panningRef.current.lastY) / rect.height;
      panningRef.current = { lastX: e.clientX, lastY: e.clientY };
      const size = zoomRect[2] - zoomRect[0];
      const nx0 = Math.max(0, Math.min(1 - size, zoomRect[0] - dx * size));
      const ny0 = Math.max(0, Math.min(1 - size, zoomRect[1] - dy * size));
      setZoomRect([nx0, ny0, nx0 + size, ny0 + size]);
      return;
    }

    if (tool === 'laser') {
      setLaserPos({ x, y });
    } else if ((tool === 'pen' || tool === 'highlighter') && drawingRef.current) {
      const page = activeTab.currentPage;
      updateActiveTab((t) => {
        const curList = t.strokesByPage[page] || [];
        if (curList.length === 0) return t;
        const copy = [...curList];
        const last = copy[copy.length - 1];
        copy[copy.length - 1] = { ...last, points: [...last.points, { x, y }] };
        return {
          ...t,
          strokesByPage: { ...t.strokesByPage, [page]: copy },
        };
      });
    } else if (tool === 'eraser' && drawingRef.current) {
      eraseNear(x, y);
    }
  };

  const handleCanvasWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!activeTab) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const factor = Math.exp(-e.deltaY * 0.0018);
    setZoomRect((prev) => computeZoomRect(prev, factor, nx, ny));
  };

  const closeTab = (tabId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const doc = pdfDocsRef.current[tabId];
    if (doc) {
      void doc.destroy();
      delete pdfDocsRef.current[tabId];
    }
    delete textCacheRef.current[tabId];
    setTabs((prev) => {
      const remaining = prev.filter((t) => t.id !== tabId);
      if (activeTabId === tabId) {
        setActiveTabId(remaining[0]?.id ?? null);
      }
      return remaining;
    });
  };

  // Sync Audience <video> elements with audMediaState
  useEffect(() => {
    if (!isAudience) return;
    audMediaOverlays.forEach((m) => {
      if (m.isGif) return;
      const vid = audVideoRefs.current[m.id];
      const st = audMediaState[m.id];
      if (!vid || !st) return;
      if (Math.abs(vid.currentTime - st.time) > 0.4) {
        vid.currentTime = st.time;
      }
      if (st.playing && vid.paused) {
        void vid.play().catch(() => {});
      } else if (!st.playing && !vid.paused) {
        vid.pause();
      }
    });
  }, [isAudience, audMediaOverlays, audMediaState]);

  // Animate widget playback loop (Presenter)
  useEffect(() => {
    if (isAudience) return;
    const anyPlaying = Object.values(animatePlayback).some((a) => a.playing);
    if (!anyPlaying) return;
    const id = window.setInterval(() => {
      setAnimatePlayback((prev) => {
        const next: Record<string, AnimatePlaybackState> = {};
        for (const [k, st] of Object.entries(prev)) {
          if (!st.playing || st.total <= 1) {
            next[k] = st;
            continue;
          }
          if (st.mode === 'loop') {
            next[k] = { ...st, frame: (st.frame + 1) % st.total };
          } else {
            let nf = st.frame + st.dir;
            let nd = st.dir;
            if (nf >= st.total) {
              nf = Math.max(0, st.total - 2);
              nd = -1;
            } else if (nf < 0) {
              nf = Math.min(st.total - 1, 1);
              nd = 1;
            }
            next[k] = { ...st, frame: nf, dir: nd };
          }
        }
        return next;
      });
    }, 125);
    return () => window.clearInterval(id);
  }, [isAudience, animatePlayback]);

  // ==================== AUDIENCE WINDOW RENDER ====================
  if (isAudience) {
    const stackClass = `fs-canvas-stack aud-${audFitMode}`;
    return (
      <div className="fs-audience-root">
        {(audBlack || audWhite) && (
          <div
            className="fs-screen-curtain"
            style={{ background: audWhite ? '#ffffff' : '#000000' }}
          />
        )}
        <div className={stackClass}>
          <canvas ref={audienceCanvasRef} className="fs-slide-canvas" />
          {audMediaOverlays.map((m) => {
            const p0 = toViewCoords(m.rect[0], m.rect[1], audZoomRect);
            const p1 = toViewCoords(m.rect[2], m.rect[3], audZoomRect);
            const style: React.CSSProperties = {
              left: `${p0.x * 100}%`,
              top: `${p0.y * 100}%`,
              width: `${Math.max(0, p1.x - p0.x) * 100}%`,
              height: `${Math.max(0, p1.y - p0.y) * 100}%`,
            };
            return m.isGif ? (
              <img key={m.id} src={m.src} alt="" className="fs-media-overlay" style={style} />
            ) : (
              <video
                key={m.id}
                ref={(el) => {
                  audVideoRefs.current[m.id] = el;
                }}
                src={m.src}
                className="fs-media-overlay"
                style={style}
                playsInline
              />
            );
          })}
          {Object.keys(audAnimateState).length > 0 && (
            <div className="fs-anim-aud-badge">
              {Object.entries(audAnimateState)
                .map(([id, f]) => `${id}: ${f + 1}`)
                .join(' · ')}
            </div>
          )}
          <svg className="fs-overlay-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none">
            {audStrokes.map((st, idx) => (
              <polyline
                key={idx}
                fill="none"
                stroke={st.color}
                strokeOpacity={st.kind === 'highlighter' ? 0.38 : 1}
                strokeWidth={st.width}
                strokeLinecap="round"
                strokeLinejoin="round"
                points={st.points
                  .map((p) => {
                    const v = toViewCoords(p.x, p.y, audZoomRect);
                    return `${v.x * 1000},${v.y * 1000}`;
                  })
                  .join(' ')}
              />
            ))}
            {audLaser &&
              (() => {
                const v = toViewCoords(audLaser.x, audLaser.y, audZoomRect);
                return (
                  <circle
                    cx={v.x * 1000}
                    cy={v.y * 1000}
                    r="10"
                    fill="#ef4444"
                    stroke="#ffffff"
                    strokeWidth="3"
                  />
                );
              })()}
          </svg>
        </div>
      </div>
    );
  }

  // ==================== PRESENTER WINDOW RENDER ====================
  const currentPage = activeTab?.currentPage ?? 0;
  const numPages = activeTab?.numPages ?? 0;
  const elapsedSec = activeTab?.elapsedSec ?? 0;
  const targetMinutes = activeTab?.targetMinutes ?? 20;
  const currentStrokes = activeTab ? activeTab.strokesByPage[currentPage] ?? [] : [];
  const targetSec = targetMinutes * 60;
  const timerClass =
    elapsedSec >= targetSec
      ? 'fs-timer-val over'
      : elapsedSec >= targetSec * 0.85
      ? 'fs-timer-val warn'
      : 'fs-timer-val';

  const currentFrame = activeTab
    ? getLogicalFrame(activeTab.logicalFrames, currentPage)
    : null;
  const talkFramesCount = activeTab
    ? activeTab.logicalFrames.filter((f) => !f.isBackup).length || activeTab.logicalFrames.length
    : 0;

  const pace = activeTab
    ? computePace(
        elapsedSec,
        targetMinutes,
        currentFrame?.index ?? currentPage,
        talkFramesCount || numPages
      )
    : null;

  const isBookmarked = activeTab ? activeTab.bookmarks.includes(currentPage) : false;
  const isQuestion = activeTab ? activeTab.session.questions.includes(currentPage) : false;

  return (
    <div className={`fs-shell ${isMobile ? 'fs-mobile' : ''}`}>
      <input
        ref={mobileFileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        style={{ display: 'none' }}
        onChange={handleMobileFileChange}
      />
      <header className="fs-header">
        <div className="fs-brand">
          <img src="/logo.png" alt="ForjaSlide" className="fs-logo" />
          <div>
            <h1>ForjaSlide</h1>
            <span>
              {activeTab ? activeTab.pdfName : 'Nenhum PDF aberto'}{' '}
              {isDualActive ? '· Beamer 2ª Tela' : ''}
            </span>
          </div>
        </div>

        <div className="fs-toolbar">
          <button type="button" className="fs-btn" onClick={handleOpenPdf}>
            <FolderOpen size={14} />{' '}
            {compilingTex ? 'Compilando...' : isMobile ? 'Abrir PDF' : 'Abrir PDF / .tex'}
          </button>

          {!isMobile && (
            <select
              className="fs-select"
              value={selectedMonitor}
              onChange={(e) => setSelectedMonitor(Number(e.target.value))}
              title="Monitor para a Janela do Público"
            >
              {monitors.length === 0 ? (
                <option value={0}>Monitor Padrão</option>
              ) : (
                monitors.map((m) => (
                  <option key={m.index} value={m.index}>
                    Tela {m.index + 1} ({m.is_presenter ? 'Atual' : 'Projetor/Externo'}): {m.width}×{m.height}
                  </option>
                ))
              )}
            </select>
          )}

          <select
            className="fs-select"
            value={activeTab?.dualMode ?? 'auto'}
            onChange={(e) =>
              updateActiveTab((t) => ({ ...t, dualMode: e.target.value as DualMode }))
            }
            title="Modo de Notas Beamer (pgfpages)"
          >
            <option value="auto">Beamer: Auto</option>
            <option value="right">Beamer 2ª Tela</option>
            <option value="off">PDF Normal</option>
          </select>

          <select
            className="fs-select"
            value={fitMode}
            onChange={(e) => setFitMode(e.target.value as FitMode)}
            title="Escala na Tela do Público"
          >
            <option value="fit">Escala: Fit</option>
            <option value="fill">Escala: Fill</option>
            <option value="stretch">Escala: Stretch</option>
          </select>

          {!isMobile && (
            <button
              type="button"
              className={`fs-btn ${audienceActive ? 'danger' : 'primary'}`}
              onClick={toggleAudience}
              title="Abrir/Fechar Janela do Público (F5 / Esc)"
            >
              <Presentation size={14} /> {audienceActive ? 'Encerrar' : 'Apresentar (F5)'}
            </button>
          )}

          <button
            type="button"
            className={`fs-btn ${isFrozen ? 'active' : ''}`}
            onClick={toggleFreeze}
            title="Congelar Tela do Público (F)"
          >
            <Snowflake size={13} /> F
          </button>

          <button
            type="button"
            className={`fs-btn ${blackScreen ? 'active' : ''}`}
            onClick={() => {
              setWhiteScreen(false);
              setBlackScreen((v) => !v);
            }}
            title="Tela Preta (B)"
          >
            <Square size={12} fill="#000" /> B
          </button>
          <button
            type="button"
            className={`fs-btn ${whiteScreen ? 'active' : ''}`}
            onClick={() => {
              setBlackScreen(false);
              setWhiteScreen((v) => !v);
            }}
            title="Tela Branca (W)"
          >
            <Square size={12} fill="#fff" /> W
          </button>

          <button
            type="button"
            className={`fs-btn ${tool === 'laser' ? 'active' : ''}`}
            onClick={() => setTool((t) => (t === 'laser' ? 'none' : 'laser'))}
            title="Ponteiro Laser (L)"
          >
            <Radio size={14} />
          </button>
          <button
            type="button"
            className={`fs-btn ${tool === 'pen' ? 'active' : ''}`}
            onClick={() => setTool((t) => (t === 'pen' ? 'none' : 'pen'))}
            title="Caneta (P)"
          >
            <PenTool size={14} />
          </button>
          <button
            type="button"
            className={`fs-btn ${tool === 'highlighter' ? 'active' : ''}`}
            onClick={() => setTool((t) => (t === 'highlighter' ? 'none' : 'highlighter'))}
            title="Marca-texto (H)"
          >
            <Highlighter size={14} />
          </button>
          <button
            type="button"
            className={`fs-btn ${tool === 'eraser' ? 'active' : ''}`}
            onClick={() => setTool((t) => (t === 'eraser' ? 'none' : 'eraser'))}
            title="Borracha (E)"
          >
            <Eraser size={14} />
          </button>

          <div className="fs-color-dots" title="Cor da tinta">
            {INK_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`fs-color-dot ${inkColor === c.id ? 'active' : ''}`}
                style={{ background: c.id }}
                onClick={() => setInkColor(c.id)}
                title={c.label}
              />
            ))}
          </div>

          <button
            type="button"
            className="fs-btn"
            onClick={() =>
              activeTab &&
              updateActiveTab((t) => ({
                ...t,
                strokesByPage: { ...t.strokesByPage, [t.currentPage]: [] },
              }))
            }
            title="Limpar tinta deste slide (C)"
          >
            <Trash2 size={14} />
          </button>

          <button
            type="button"
            className={`fs-btn ${teleprompterOpen ? 'active' : ''}`}
            disabled={!activeTab}
            onClick={() => setTeleprompterOpen(true)}
            title="Teleprompter (K)"
          >
            <ScrollText size={14} />
          </button>
          <button
            type="button"
            className={`fs-btn ${searchOpen ? 'active' : ''}`}
            disabled={!activeTab}
            onClick={() => {
              setSearchOpen((v) => !v);
              setTimeout(() => searchInputRef.current?.focus(), 40);
            }}
            title="Buscar no PDF (Ctrl+F)"
          >
            <Search size={14} />
          </button>
          <button
            type="button"
            className="fs-btn"
            disabled={!activeTab}
            onClick={() => setAnalyticsOpen(true)}
            title="Analytics do Ensaio"
          >
            <BarChart3 size={14} />
          </button>
          <button
            type="button"
            className={`fs-btn ${a11yOpen ? 'active' : ''}`}
            disabled={!activeTab}
            onClick={() => setA11yOpen((v) => !v)}
            title="Acessibilidade (WCAG 2.2)"
          >
            <Accessibility size={14} />
          </button>
          <button
            type="button"
            className={`fs-btn ${remoteStatus.running ? 'active' : ''}`}
            onClick={() => setRemoteOpen(true)}
            title="Controle Remoto (Tablet / Celular)"
          >
            <Smartphone size={14} />
            {remoteStatus.running && remoteStatus.clients > 0 && (
              <span style={{ fontSize: 10, fontWeight: 700, color: '#22c55e' }}>
                {remoteStatus.clients}
              </span>
            )}
          </button>
          <button
            type="button"
            className={`fs-btn ${largeSlide ? 'active' : ''}`}
            onClick={() => setLargeSlide((v) => !v)}
            title="Expandir Slide Atual (N)"
          >
            {largeSlide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>

          <button
            type="button"
            className="fs-btn"
            onClick={async () => {
              const isPt = (navigator.language || '').toLowerCase().startsWith('pt');
              const url = isPt ? '/manuals/manual-pt-BR.pdf' : '/manuals/manual-en-US.pdf';
              const fileName = isPt ? 'manual-forjaslide-pt-BR.pdf' : 'manual-forjaslide-en-US.pdf';
              try {
                const resp = await fetch(url);
                const buf = await resp.arrayBuffer();
                await invoke('open_manual_pdf', {
                  fileName,
                  bytes: Array.from(new Uint8Array(buf)),
                });
              } catch {
                window.open(url, '_blank');
              }
            }}
            title="Abrir Manual (PDF)"
          >
            Manual
          </button>
          <button type="button" className="fs-btn" onClick={() => setDonateOpen(true)}>
            <Heart size={14} color="#f43f5e" />
          </button>
          <button
            type="button"
            className="fs-btn"
            onClick={() => setThemeMode((m) => (m === 'dark' ? 'light' : 'dark'))}
          >
            {themeMode === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
      </header>

      {/* Multi-presentation Tabs */}
      {tabs.length > 0 && (
        <div className="fs-tabs-bar">
          {tabs.map((t) => (
            <div
              key={t.id}
              className={`fs-tab ${t.id === activeTabId ? 'active' : ''}`}
              onClick={() => {
                setActiveTabId(t.id);
                setZoomRect(null);
              }}
            >
              <span className="fs-tab-name" title={t.pdfPath}>
                {t.pdfName} ({t.currentPage}/{t.numPages})
              </span>
              <button
                type="button"
                className="fs-tab-close"
                onClick={(e) => closeTab(t.id, e)}
                title="Fechar aba"
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      <main className={`fs-main ${largeSlide ? 'large-slide' : ''}`}>
        {/* Left/Center: Current Slide */}
        <section className="fs-current-pane">
          <div className="fs-pane-head">
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {currentFrame && activeTab && activeTab.logicalFrames.length > 0
                ? `Frame ${currentFrame.index} / ${talkFramesCount} (Slide ${currentPage}/${numPages})`
                : `Slide Atual ${numPages > 0 ? `(${currentPage} / ${numPages})` : ''}`}
              {currentFrame?.isBackup && (
                <span className="fs-badge-backup">BACKUP</span>
              )}
              {isFrozen && (
                <span className="fs-badge-frozen">
                  <Snowflake size={10} /> CONGELADO (Slide {frozenPage})
                </span>
              )}
              {blackScreen && ' · [TELA PRETA]'}
              {whiteScreen && ' · [TELA BRANCA]'}
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {zoomRect && (
                <button
                  type="button"
                  className="fs-btn"
                  style={{ padding: '2px 7px', fontSize: 10 }}
                  onClick={() => setZoomRect(null)}
                >
                  <ZoomOut size={12} /> Resetar Zoom
                </button>
              )}
              {activeTab && (
                <>
                  <button
                    type="button"
                    className={`fs-btn ${isBookmarked ? 'active' : ''}`}
                    style={{ padding: '2px 7px', fontSize: 10 }}
                    onClick={toggleBookmark}
                    title="Marcar Favorito (M)"
                  >
                    <Bookmark size={12} />
                  </button>
                  <button
                    type="button"
                    className={`fs-btn ${isQuestion ? 'active' : ''}`}
                    style={{ padding: '2px 7px', fontSize: 10 }}
                    onClick={toggleQuestionFlag}
                    title="Marcar Dúvida no Slide (Q)"
                  >
                    <HelpCircle size={12} />
                  </button>
                </>
              )}
            </span>
          </div>

          {searchOpen && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="fs-search-bar">
                <Search size={14} color="var(--muted)" />
                <input
                  ref={searchInputRef}
                  className="fs-search-input"
                  placeholder="Buscar texto no PDF..."
                  value={searchQuery}
                  onChange={(e) => void runSearch(e.target.value)}
                />
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                  {searching ? 'Buscando...' : `${searchResults.length} resultado(s)`}
                </span>
                <button type="button" className="fs-btn" onClick={() => setSearchOpen(false)}>
                  <X size={12} />
                </button>
              </div>
              {searchResults.length > 0 && (
                <div className="fs-search-results">
                  {searchResults.map((m, idx) => (
                    <button
                      key={`${m.page}_${idx}`}
                      type="button"
                      className="fs-search-item"
                      onClick={() => goPage(m.page)}
                    >
                      <strong style={{ color: 'var(--accent)' }}>Slide {m.page}</strong>
                      <span style={{ color: 'var(--muted)' }}>...{m.snippet}...</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div
            className="fs-canvas-box"
            ref={canvasBoxRef}
            onTouchStart={(e) => {
              if (!isMobile || e.touches.length !== 1) return;
              touchSwipeStartXRef.current = e.touches[0].clientX;
            }}
            onTouchEnd={(e) => {
              if (!isMobile || touchSwipeStartXRef.current === null || !activeTab || zoomRect) return;
              if (tool !== 'laser') {
                touchSwipeStartXRef.current = null;
                return;
              }
              const endX = e.changedTouches[0]?.clientX;
              const dx = typeof endX === 'number' ? endX - touchSwipeStartXRef.current : 0;
              touchSwipeStartXRef.current = null;
              if (dx < -60) goPage(activeTab.currentPage + 1);
              else if (dx > 60) goPage(activeTab.currentPage - 1);
            }}
          >
            {!activeTab ? (
              <div style={{ textAlign: 'center', color: 'var(--muted)', padding: 24 }}>
                <Monitor size={42} style={{ opacity: 0.45, marginBottom: 10 }} />
                <p style={{ marginBottom: 12 }}>
                  Abra um PDF gerado pelo <strong>ForjaBeam</strong> ou <strong>ForjaTeX IDE</strong> para apresentar.
                </p>
                <button type="button" className="fs-btn primary" onClick={handleOpenPdf}>
                  <FolderOpen size={14} /> Selecionar PDF
                </button>
              </div>
            ) : (
              <div
                className="fs-canvas-stack"
                style={{
                  cursor:
                    tool === 'laser'
                      ? 'crosshair'
                      : tool === 'pen' || tool === 'highlighter'
                      ? 'cell'
                      : tool === 'eraser'
                      ? 'not-allowed'
                      : zoomRect
                      ? 'grab'
                      : 'default',
                }}
                onMouseDown={handleCanvasMouseDown}
                onMouseMove={handleCanvasMouseMove}
                onMouseUp={() => {
                  drawingRef.current = false;
                  panningRef.current = null;
                }}
                onMouseLeave={() => {
                  drawingRef.current = false;
                  panningRef.current = null;
                  setLaserPos(null);
                }}
                onWheel={handleCanvasWheel}
                onDoubleClick={() => setZoomRect(null)}
              >
                <canvas ref={currentCanvasRef} className="fs-slide-canvas" />
                {mediaOverlays.map((m) => {
                  const p0 = toViewCoords(m.rect[0], m.rect[1], zoomRect);
                  const p1 = toViewCoords(m.rect[2], m.rect[3], zoomRect);
                  const st = mediaState[m.id] || { playing: false, time: 0 };
                  const style: React.CSSProperties = {
                    left: `${p0.x * 100}%`,
                    top: `${p0.y * 100}%`,
                    width: `${Math.max(0, p1.x - p0.x) * 100}%`,
                    height: `${Math.max(0, p1.y - p0.y) * 100}%`,
                  };
                  return (
                    <div
                      key={m.id}
                      className="fs-media-overlay-wrap"
                      style={style}
                      onMouseDown={(e) => e.stopPropagation()}
                    >
                      {m.isGif ? (
                        <img src={m.src} alt="" className="fs-media-overlay" />
                      ) : (
                        <>
                          <video
                            ref={(el) => {
                              presenterVideoRefs.current[m.id] = el;
                            }}
                            src={m.src}
                            className="fs-media-overlay"
                            playsInline
                            onTimeUpdate={(e) => {
                              const cur = e.currentTarget.currentTime;
                              setMediaState((prev) => ({
                                ...prev,
                                [m.id]: {
                                  playing: !e.currentTarget.paused,
                                  time: cur,
                                },
                              }));
                            }}
                          />
                          <div className="fs-media-controls">
                            <button
                              type="button"
                              className="fs-btn"
                              style={{ padding: '2px 6px', fontSize: 10 }}
                              onClick={() => {
                                const vid = presenterVideoRefs.current[m.id];
                                if (!vid) return;
                                if (vid.paused) {
                                  void vid.play();
                                  setMediaState((prev) => ({
                                    ...prev,
                                    [m.id]: { playing: true, time: vid.currentTime },
                                  }));
                                } else {
                                  vid.pause();
                                  setMediaState((prev) => ({
                                    ...prev,
                                    [m.id]: { playing: false, time: vid.currentTime },
                                  }));
                                }
                              }}
                            >
                              {st.playing ? 'Pause' : 'Play'}
                            </button>
                            <input
                              type="range"
                              min={0}
                              max={presenterVideoRefs.current[m.id]?.duration || 100}
                              step={0.1}
                              value={st.time}
                              onChange={(e) => {
                                const t = Number(e.target.value);
                                const vid = presenterVideoRefs.current[m.id];
                                if (vid) vid.currentTime = t;
                                setMediaState((prev) => ({
                                  ...prev,
                                  [m.id]: { playing: st.playing, time: t },
                                }));
                              }}
                              style={{ flex: 1 }}
                            />
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
                {animateGroups.length > 0 && (
                  <div
                    className="fs-anim-controls"
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    {animateGroups.map((g) => {
                      const st = animatePlayback[g.id] || {
                        frame: 0,
                        total: g.frameIds.length,
                        playing: false,
                        mode: 'loop' as const,
                        dir: 1 as const,
                      };
                      return (
                        <div key={g.id} className="fs-anim-bar">
                          <span>
                            Anim {g.id}: {st.frame + 1}/{st.total}
                          </span>
                          <button
                            type="button"
                            className="fs-btn"
                            style={{ padding: '2px 6px', fontSize: 10 }}
                            onClick={() =>
                              setAnimatePlayback((prev) => ({
                                ...prev,
                                [g.id]: {
                                  ...st,
                                  playing: false,
                                  frame: Math.max(0, st.frame - 1),
                                },
                              }))
                            }
                          >
                            ◀
                          </button>
                          <button
                            type="button"
                            className={`fs-btn ${st.playing ? 'primary' : ''}`}
                            style={{ padding: '2px 6px', fontSize: 10 }}
                            onClick={() =>
                              setAnimatePlayback((prev) => ({
                                ...prev,
                                [g.id]: { ...st, playing: !st.playing },
                              }))
                            }
                          >
                            {st.playing ? 'Pause' : 'Play'}
                          </button>
                          <button
                            type="button"
                            className="fs-btn"
                            style={{ padding: '2px 6px', fontSize: 10 }}
                            onClick={() =>
                              setAnimatePlayback((prev) => ({
                                ...prev,
                                [g.id]: {
                                  ...st,
                                  playing: false,
                                  frame: Math.min(st.total - 1, st.frame + 1),
                                },
                              }))
                            }
                          >
                            ▶
                          </button>
                          <button
                            type="button"
                            className="fs-btn"
                            style={{ padding: '2px 6px', fontSize: 10 }}
                            onClick={() =>
                              setAnimatePlayback((prev) => ({
                                ...prev,
                                [g.id]: {
                                  ...st,
                                  mode: st.mode === 'loop' ? 'bounce' : 'loop',
                                },
                              }))
                            }
                          >
                            {st.mode === 'loop' ? 'Loop' : 'Bounce'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
                <svg className="fs-overlay-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none">
                  {currentStrokes.map((st, idx) => (
                    <polyline
                      key={idx}
                      fill="none"
                      stroke={st.color}
                      strokeOpacity={st.kind === 'highlighter' ? 0.38 : 1}
                      strokeWidth={st.width}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={st.points
                        .map((p) => {
                          const v = toViewCoords(p.x, p.y, zoomRect);
                          return `${v.x * 1000},${v.y * 1000}`;
                        })
                        .join(' ')}
                    />
                  ))}
                  {laserPos &&
                    (() => {
                      const v = toViewCoords(laserPos.x, laserPos.y, zoomRect);
                      return (
                        <circle
                          cx={v.x * 1000}
                          cy={v.y * 1000}
                          r="10"
                          fill="#ef4444"
                          stroke="#ffffff"
                          strokeWidth="3"
                        />
                      );
                    })()}
                </svg>
              </div>
            )}
          </div>

          <div className="fs-nav-row">
            <button
              type="button"
              className="fs-btn"
              disabled={!activeTab || currentPage <= 1}
              onClick={() => goPage(currentPage - 1)}
            >
              <ChevronLeft size={15} /> Anterior
            </button>
            <button
              type="button"
              className="fs-btn"
              onClick={() => setShowThumbs((v) => !v)}
            >
              {showThumbs ? 'Ocultar Miniaturas' : 'Mostrar Miniaturas'}
            </button>
            <button
              type="button"
              className="fs-btn primary"
              disabled={!activeTab || currentPage >= numPages}
              onClick={() => goPage(currentPage + 1)}
            >
              Próximo <ChevronRight size={15} />
            </button>
          </div>
        </section>

        {/* Right: Next Slide + Notes + Timer */}
        <aside className="fs-side-col">
          <div className="fs-timer-row">
            <div>
              <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>
                Cronômetro (Meta: {targetMinutes} min)
              </div>
              <div className={timerClass}>{formatClock(elapsedSec)}</div>
              {pace && (
                <div className={`fs-pace-badge ${pace.status}`}>
                  {pace.label}
                  {pace.suggestedSkipSlides > 0
                    ? ` · pular ${pace.suggestedSkipSlides}`
                    : ''}
                </div>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <input
                type="number"
                min={1}
                max={180}
                value={targetMinutes}
                disabled={!activeTab}
                onChange={(e) =>
                  updateActiveTab((t) => ({
                    ...t,
                    targetMinutes: Math.max(1, Number(e.target.value)),
                  }))
                }
                style={{
                  width: 46,
                  padding: '4px 6px',
                  borderRadius: 5,
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  color: 'var(--text)',
                  fontSize: 12,
                }}
                title="Tempo alvo em minutos"
              />
              <button
                type="button"
                className="fs-btn"
                onClick={() => setTimerRunning((v) => !v)}
              >
                {timerRunning ? <Pause size={13} /> : <Play size={13} />}
              </button>
              <button
                type="button"
                className="fs-btn"
                onClick={() => updateActiveTab((t) => ({ ...t, elapsedSec: 0 }))}
                title="Reiniciar (R)"
              >
                <RotateCcw size={13} />
              </button>
            </div>
          </div>

          <div className="fs-card">
            <div className="fs-pane-head">
              <span>Próximo Slide</span>
              <span>{currentPage < numPages ? `#${currentPage + 1}` : 'Fim'}</span>
            </div>
            <div className="fs-next-box">
              <canvas ref={nextCanvasRef} className="fs-slide-canvas" />
            </div>
          </div>

          <div className="fs-card" style={{ flex: 1 }}>
            <div className="fs-pane-head">
              <span>
                {isDualActive ? 'Notas do Beamer' : 'Notas (.note.md)'}
                {notesSavedTag && (
                  <small style={{ color: '#22c55e', marginLeft: 6, textTransform: 'none' }}>
                    {notesSavedTag}
                  </small>
                )}
              </span>
              {!isDualActive && activeTab && (
                <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button
                    type="button"
                    className="fs-btn"
                    style={{ padding: '2px 5px', fontSize: 10 }}
                    onClick={() => setNotesFontSize((s) => Math.max(11, s - 1))}
                    title="Diminuir fonte"
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    className="fs-btn"
                    style={{ padding: '2px 5px', fontSize: 10 }}
                    onClick={() => setNotesFontSize((s) => Math.min(26, s + 1))}
                    title="Aumentar fonte"
                  >
                    A+
                  </button>
                  {!editingNotes && (
                    <>
                      <button
                        type="button"
                        className="fs-btn"
                        style={{ padding: '2px 5px' }}
                        onClick={() => setNoteLineIndex((g) => Math.max(0, (g ?? 1) - 1))}
                        title="Guia de Leitura: Linha Anterior (↑)"
                      >
                        <ChevronUp size={11} />
                      </button>
                      <button
                        type="button"
                        className="fs-btn"
                        style={{ padding: '2px 5px' }}
                        onClick={() => {
                          const lines = splitNoteLines(
                            activeTab.customNotes[currentPage] || ''
                          );
                          if (lines.length > 0) {
                            setNoteLineIndex((g) => Math.min(lines.length - 1, (g ?? -1) + 1));
                          }
                        }}
                        title="Guia de Leitura: Próxima Linha (↓)"
                      >
                        <ChevronDown size={11} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="fs-btn"
                    style={{ padding: '2px 6px', fontSize: 10 }}
                    onClick={handleImportPdfpc}
                    title="Importar .pdfpc ou .note.md"
                  >
                    <FileText size={11} />
                  </button>
                  <button
                    type="button"
                    className="fs-btn"
                    style={{ padding: '2px 6px', fontSize: 10 }}
                    onClick={async () => {
                      if (!activeTab) return;
                      try {
                        await invoke<string>('save_tex_notes', {
                          pdfPath: activeTab.pdfPath,
                          notes: activeTab.customNotes,
                        });
                        setNotesSavedTag('Salvo no .tex');
                        window.setTimeout(() => setNotesSavedTag(null), 2200);
                      } catch {
                        const md = serializeNoteMd(activeTab.customNotes);
                        await invoke('save_sidecar_notes', {
                          pdfPath: activeTab.pdfPath,
                          content: md,
                        }).catch(() => {});
                        setNotesSavedTag('Salvo em .note.md');
                        window.setTimeout(() => setNotesSavedTag(null), 2200);
                      }
                    }}
                    title="Gravar alterações de \\note{} no .tex (fallback .note.md)"
                  >
                    .tex
                  </button>
                  <button
                    type="button"
                    className={`fs-btn ${editingNotes ? 'active' : ''}`}
                    style={{ padding: '2px 6px', fontSize: 10 }}
                    onClick={() => setEditingNotes((v) => !v)}
                    title="Alternar Edição / Visualização Markdown"
                  >
                    <Edit3 size={11} />
                  </button>
                </span>
              )}
            </div>

            {isDualActive ? (
              <div className="fs-canvas-box" style={{ background: '#fff' }}>
                <canvas ref={notesCanvasRef} className="fs-slide-canvas" />
              </div>
            ) : (
              <div className="fs-notes-box">
                {editingNotes ? (
                  <textarea
                    className="fs-notes-textarea"
                    style={{ fontSize: notesFontSize }}
                    placeholder="Escreva notas em Markdown (# Título, **negrito**, - lista)..."
                    value={activeTab?.customNotes[currentPage] || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      updateActiveTab((t) => ({
                        ...t,
                        customNotes: { ...t.customNotes, [currentPage]: val },
                      }));
                    }}
                  />
                ) : (
                  <MarkdownNotes
                    text={activeTab?.customNotes[currentPage] || ''}
                    activeLine={noteLineIndex}
                    fontSize={notesFontSize}
                    onSelectLine={(idx) => setNoteLineIndex(idx)}
                  />
                )}
              </div>
            )}
          </div>
        </aside>
      </main>

      {/* Collapsible LaTeX Diagnostics Bar */}
      {activeTab && (activeTab.texPath || (activeTab.diagnostics?.length ?? 0) > 0) && (
        <div className="fs-diag-bar">
          <div
            className="fs-diag-summary"
            onClick={() => setDiagnosticsOpen((v) => !v)}
          >
            <span>
              LaTeX ({activeTab.engine || 'pdflatex'}) ·{' '}
              {(activeTab.diagnostics || []).filter((d) => d.severity === 'error').length} erro(s),{' '}
              {(activeTab.diagnostics || []).filter((d) => d.severity === 'warning').length}{' '}
              aviso(s)
              {syncTexToast ? ` · ${syncTexToast}` : ''}
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {activeTab.texPath && (
                <button
                  type="button"
                  className="fs-btn"
                  style={{ padding: '2px 7px', fontSize: 10 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    void openDeckFromPath(activeTab.texPath!);
                  }}
                >
                  {compilingTex ? 'Compilando...' : 'Recompilar'}
                </button>
              )}
              <span>{diagnosticsOpen ? '▼' : '▲'}</span>
            </span>
          </div>
          {diagnosticsOpen && (
            <div className="fs-diag-list">
              {(activeTab.diagnostics || []).length === 0 ? (
                <div className="fs-diag-item">Nenhum erro ou aviso no .log.</div>
              ) : (
                (activeTab.diagnostics || []).map((d, idx) => (
                  <div key={idx} className={`fs-diag-item ${d.severity}`}>
                    <strong>[{d.severity.toUpperCase()}]</strong> {d.file}
                    {d.line ? `:${d.line}` : ''} — {d.message}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Sections Bar from PDF Outline */}
      {activeTab && activeTab.outline.length > 0 && (
        <div className="fs-sections-bar">
          {activeTab.outline.map((sec, idx) => {
            const nextPage = activeTab.outline[idx + 1]?.page ?? numPages + 1;
            const span = Math.max(1, nextPage - sec.page);
            const isActive = currentPage >= sec.page && currentPage < nextPage;
            return (
              <button
                key={`${sec.title}_${idx}`}
                type="button"
                className={`fs-section-seg ${isActive ? 'active' : ''}`}
                style={{ flex: span, borderTopColor: sec.color }}
                onClick={() => goPage(sec.page)}
                title={`${sec.title} (Slide ${sec.page})`}
              >
                {sec.title}
              </button>
            );
          })}
        </div>
      )}

      {/* Bottom Logical Frames / Overview Strip */}
      {showThumbs && numPages > 0 && activeTab && (
        <div className="fs-thumbs-bar">
          {activeTab.logicalFrames.map((fr) => {
            const isActive = currentPage >= fr.firstPage && currentPage <= fr.lastPage;
            const bm = activeTab.bookmarks.some(
              (b) => b >= fr.firstPage && b <= fr.lastPage
            );
            const qm = activeTab.session.questions.some(
              (q) => q >= fr.firstPage && q <= fr.lastPage
            );
            let hasInk = false;
            for (let p = fr.firstPage; p <= fr.lastPage; p++) {
              if ((activeTab.strokesByPage[p]?.length ?? 0) > 0) {
                hasInk = true;
                break;
              }
            }
            const rangeLabel =
              fr.firstPage === fr.lastPage
                ? `${fr.firstPage}`
                : `${fr.firstPage}–${fr.lastPage}`;
            return (
              <button
                key={fr.index}
                type="button"
                className={`fs-thumb-item ${isActive ? 'active' : ''} ${
                  fr.isBackup ? 'backup' : ''
                }`}
                onClick={() => goPage(fr.firstPage)}
                title={
                  fr.isBackup
                    ? `Backup Frame ${fr.index} (págs. ${rangeLabel})`
                    : `Frame ${fr.index} (págs. ${rangeLabel})`
                }
              >
                <span>
                  {fr.isBackup ? 'Backup ' : 'Frame '}
                  {fr.index}
                  {fr.firstPage !== fr.lastPage ? ` (${rangeLabel})` : ''}
                  {bm ? ' ★' : ''}
                  {qm ? ' ❓' : ''}
                  {hasInk ? ' ✎' : ''}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {activeTab && (
        <>
          <TeleprompterModal
            open={teleprompterOpen}
            numPages={numPages}
            currentPage={currentPage}
            notes={activeTab.customNotes}
            logicalFrames={activeTab.logicalFrames}
            outline={activeTab.outline}
            onGoPage={goPage}
            onClose={() => setTeleprompterOpen(false)}
          />
          <AnalyticsModal
            open={analyticsOpen}
            numPages={numPages}
            logicalFrames={activeTab.logicalFrames}
            targetMinutes={targetMinutes}
            session={activeTab.session}
            prevSession={activeTab.prevSession}
            onGoPage={goPage}
            onClose={() => setAnalyticsOpen(false)}
          />
          <AccessibilityPanel
            open={a11yOpen}
            pdfDoc={activeDoc}
            pdfPath={activeTab.pdfPath}
            texPath={activeTab.texPath}
            onGoPage={goPage}
            onClose={() => setA11yOpen(false)}
          />
        </>
      )}

      <RemoteControlModal
        open={remoteOpen}
        status={remoteStatus}
        qrDataUrl={remoteQrUrl}
        loading={remoteLoading}
        error={remoteError}
        onStart={startRemoteServer}
        onStop={stopRemoteServer}
        onClose={() => setRemoteOpen(false)}
      />

      {donateOpen && (
        <div className="fs-modal-backdrop" onClick={() => setDonateOpen(false)}>
          <div className="fs-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Apoiar o ForjaSlide (Ecossistema ForjaTeX)</strong>
              <button type="button" className="fs-btn" onClick={() => setDonateOpen(false)}>
                <X size={13} />
              </button>
            </div>
            <div className="fs-donate-grid">
              <div className="fs-donate-box">
                <strong>Pix</strong>
                {pixQrUrl && <img src={pixQrUrl} alt="QR Pix" className="fs-qr" />}
                <code style={{ fontSize: 10, wordBreak: 'break-all' }}>{PIX_KEY}</code>
                <button
                  type="button"
                  className="fs-btn primary"
                  onClick={async () => {
                    await navigator.clipboard.writeText(pixBrCode || PIX_KEY);
                    setCopyTag('pix');
                    setTimeout(() => setCopyTag(null), 2000);
                  }}
                >
                  {copyTag === 'pix' ? <Check size={12} /> : <Copy size={12} />}{' '}
                  {copyTag === 'pix' ? 'Copiado!' : 'Copiar Pix'}
                </button>
              </div>
              <div className="fs-donate-box">
                <strong>PayPal</strong>
                <code style={{ fontSize: 10 }}>{PAYPAL_EMAIL}</code>
                <button
                  type="button"
                  className="fs-btn primary"
                  onClick={() => openExternal(getPayPalDonateUrl('DoacaoForjaSlide'))}
                >
                  Abrir PayPal
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {singleScreenPrompt && (
        <div
          className="fs-modal-backdrop"
          onClick={() => !extendingDisplay && setSingleScreenPrompt(false)}
        >
          <div
            className="fs-modal"
            style={{ maxWidth: 480 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Apenas 1 tela detectada (Modo Duplicar?)</strong>
              <button
                type="button"
                className="fs-btn"
                disabled={extendingDisplay}
                onClick={() => setSingleScreenPrompt(false)}
              >
                <X size={13} />
              </button>
            </div>
            <p style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--muted)' }}>
              Se você conectou um projetor via HDMI, o Windows pode estar no modo{' '}
              <strong>Duplicar</strong> (<code>Win + P</code>), exibindo a mesma imagem nas duas
              telas. Ative o modo <strong>Estender</strong> para usar a Visão do Apresentador no
              laptop e a apresentação em tela cheia no projetor.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="fs-btn"
                disabled={extendingDisplay}
                onClick={() => setSingleScreenPrompt(false)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="fs-btn"
                disabled={extendingDisplay}
                onClick={async () => {
                  setSingleScreenPrompt(false);
                  await launchAudienceOnMonitor(0);
                }}
              >
                Apresentar nesta tela (Tela Cheia)
              </button>
              <button
                type="button"
                className="fs-btn primary"
                disabled={extendingDisplay}
                onClick={async () => {
                  setExtendingDisplay(true);
                  try {
                    const updated = await invoke<MonitorInfo[]>('enable_extend_display_mode');
                    setMonitors(updated);
                    const ext = updated.find((m) => !m.is_presenter);
                    if (ext) {
                      setSelectedMonitor(ext.index);
                      setSingleScreenPrompt(false);
                      await launchAudienceOnMonitor(ext.index);
                    }
                  } finally {
                    setExtendingDisplay(false);
                  }
                }}
              >
                {extendingDisplay ? 'Ativando Estender...' : 'Ativar Modo Estender (Projetor)'}
              </button>
            </div>
          </div>
        </div>
      )}
      {!isAudience && <SelfUpdateModal appId="forjaslide" appName="ForjaSlide" />}
    </div>
  );
}
