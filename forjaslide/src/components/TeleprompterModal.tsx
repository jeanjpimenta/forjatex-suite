import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LocateFixed, Pause, Play, X } from 'lucide-react';
import { LogicalFrame, OutlineSection } from '../types';

interface TeleprompterModalProps {
  open: boolean;
  numPages: number;
  currentPage: number;
  notes: Record<number, string>;
  logicalFrames?: LogicalFrame[];
  outline?: OutlineSection[];
  onGoPage: (page: number) => void;
  onClose: () => void;
}

export const TeleprompterModal: React.FC<TeleprompterModalProps> = ({
  open,
  numPages,
  currentPage,
  notes,
  logicalFrames = [],
  outline = [],
  onGoPage,
  onClose,
}) => {
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4); // 1..10
  const [followSlides, setFollowSlides] = useState(true);
  const [excludeBackup, setExcludeBackup] = useState(true);
  const [fontSize, setFontSize] = useState(26);
  const [palette, setPalette] = useState<'dark' | 'light' | 'contrast'>('dark');

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const slideRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const lastFollowedRef = useRef<number>(currentPage);
  const scrollAccRef = useRef<number>(0);

  const visibleSlides = useMemo(() => {
    const items: Array<{ page: number; title: string; isBackup: boolean }> = [];
    for (let p = 1; p <= numPages; p++) {
      const frame = logicalFrames.find((f) => p >= f.firstPage && p <= f.lastPage);
      const isBackup = frame?.isBackup ?? false;
      if (excludeBackup && isBackup) continue;

      let sectionTitle = '';
      for (const sec of outline) {
        if (sec.page <= p) sectionTitle = sec.title;
        else break;
      }
      const title = sectionTitle || frame?.title || '';
      items.push({ page: p, title, isBackup });
    }
    return items;
  }, [numPages, logicalFrames, outline, excludeBackup]);

  const scrollToSlide = useCallback((page: number, smooth = true) => {
    const container = scrollRef.current;
    const el = slideRefs.current[page];
    if (!container || !el) return;
    const bandOffset = container.clientHeight * 0.24;
    const targetTop = Math.max(0, el.offsetTop - bandOffset);
    scrollAccRef.current = targetTop;
    container.scrollTo({ top: targetTop, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  // Scroll to current slide when opening
  useEffect(() => {
    if (!open) return;
    lastFollowedRef.current = currentPage;
    const id = window.setTimeout(() => scrollToSlide(currentPage, false), 20);
    return () => window.clearTimeout(id);
  }, [open, currentPage, scrollToSlide]);

  const syncSlideAtReadingBand = useCallback(() => {
    if (!followSlides) return;
    const container = scrollRef.current;
    if (!container) return;
    const bandY = container.scrollTop + container.clientHeight * 0.28;
    let activeSlide = lastFollowedRef.current;
    for (const item of visibleSlides) {
      const el = slideRefs.current[item.page];
      if (el && el.offsetTop <= bandY) {
        activeSlide = item.page;
      }
    }
    if (activeSlide !== lastFollowedRef.current) {
      lastFollowedRef.current = activeSlide;
      onGoPage(activeSlide);
    }
  }, [followSlides, visibleSlides, onGoPage]);

  // Smooth RAF auto-scroll with sub-pixel accumulator
  useEffect(() => {
    if (!open || !playing) return;
    let rafId = 0;
    let lastTime = performance.now();
    if (scrollRef.current) {
      scrollAccRef.current = scrollRef.current.scrollTop;
    }

    const step = (now: number) => {
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;
      const container = scrollRef.current;
      if (container) {
        const pxPerSec = 14 + speed * 14; // 28..154 px/s
        scrollAccRef.current += pxPerSec * dt;
        container.scrollTop = scrollAccRef.current;
        syncSlideAtReadingBand();
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [open, playing, speed, syncSlideAtReadingBand]);

  // Keyboard shortcuts inside Teleprompter
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key.toLowerCase() === 'k' || e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === '[') {
        e.preventDefault();
        setSpeed((s) => Math.max(1, s - 1));
      } else if (e.key === ']') {
        e.preventDefault();
        setSpeed((s) => Math.min(10, s + 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const paletteStyle =
    palette === 'contrast'
      ? { background: '#000000', color: '#facc15' }
      : palette === 'light'
      ? { background: '#f8fafc', color: '#0f172a' }
      : { background: '#070b14', color: '#f1f5f9' };

  return (
    <div className="fs-teleprompter-backdrop">
      <div className="fs-teleprompter-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong>Teleprompter</strong>
          <button
            type="button"
            className={`fs-btn ${playing ? 'primary' : ''}`}
            onClick={() => setPlaying((p) => !p)}
            title="Play/Pause (K ou Espaço)"
          >
            {playing ? <Pause size={14} /> : <Play size={14} />}
            {playing ? 'Pausar (K)' : 'Iniciar (K)'}
          </button>
          <button
            type="button"
            className="fs-btn"
            onClick={() => {
              lastFollowedRef.current = currentPage;
              scrollToSlide(currentPage, true);
            }}
            title="Centralizar roteiro no slide atual"
          >
            <LocateFixed size={14} /> Ir para slide atual
          </button>
          <label className="fs-tp-label">
            Velocidade: <strong>{speed}</strong>
            <input
              type="range"
              min={1}
              max={10}
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
            />
          </label>
          <label className="fs-tp-label">
            Fonte: <strong>{fontSize}px</strong>
            <input
              type="range"
              min={16}
              max={48}
              value={fontSize}
              onChange={(e) => setFontSize(Number(e.target.value))}
            />
          </label>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <label className="fs-tp-check">
            <input
              type="checkbox"
              checked={followSlides}
              onChange={(e) => setFollowSlides(e.target.checked)}
            />
            Seguir slides (`followSlides`)
          </label>
          <label className="fs-tp-check">
            <input
              type="checkbox"
              checked={excludeBackup}
              onChange={(e) => setExcludeBackup(e.target.checked)}
            />
            Excluir backup slides
          </label>
          <select
            className="fs-select"
            value={palette}
            onChange={(e) => setPalette(e.target.value as 'dark' | 'light' | 'contrast')}
            title="Tema do Teleprompter"
          >
            <option value="dark">Escuro</option>
            <option value="light">Claro</option>
            <option value="contrast">Alto Contraste</option>
          </select>
          <button type="button" className="fs-btn" onClick={onClose} title="Fechar (Esc)">
            <X size={14} /> Fechar
          </button>
        </div>
      </div>

      <div className="fs-teleprompter-stage" style={paletteStyle}>
        <div className="fs-teleprompter-band" />
        <div
          className="fs-teleprompter-scroll"
          ref={scrollRef}
          onScroll={() => {
            if (!playing) {
              scrollAccRef.current = scrollRef.current?.scrollTop ?? 0;
              syncSlideAtReadingBand();
            }
          }}
        >
          <div style={{ height: '24vh' }} />
          {visibleSlides.map((item) => {
            const text = (notes[item.page] || '').trim();
            return (
              <div
                key={item.page}
                ref={(el) => {
                  slideRefs.current[item.page] = el;
                }}
                className={`fs-tp-block ${item.page === currentPage ? 'current' : ''}`}
              >
                <div
                  className="fs-tp-slide-tag"
                  onClick={() => {
                    lastFollowedRef.current = item.page;
                    onGoPage(item.page);
                  }}
                >
                  — Slide {item.page}
                  {item.title ? `: ${item.title}` : ''} —
                  {item.page === currentPage ? ' · ATUAL' : ''}
                  {item.isBackup ? ' · BACKUP' : ''}
                </div>
                <div className="fs-tp-text" style={{ fontSize }} dir="auto">
                  {text || '(Sem anotações neste slide)'}
                </div>
              </div>
            );
          })}
          <div style={{ height: '55vh' }} />
        </div>
      </div>
    </div>
  );
};
