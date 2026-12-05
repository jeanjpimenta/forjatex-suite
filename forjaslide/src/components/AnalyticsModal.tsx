import React from 'react';
import { X } from 'lucide-react';
import { LogicalFrame, SessionData } from '../types';
import { computeInsights, formatClock } from '../analyticsUtils';

interface AnalyticsModalProps {
  open: boolean;
  numPages: number;
  logicalFrames: LogicalFrame[];
  targetMinutes: number;
  session: SessionData;
  prevSession: SessionData | null;
  onGoPage: (page: number) => void;
  onClose: () => void;
}

export const AnalyticsModal: React.FC<AnalyticsModalProps> = ({
  open,
  numPages,
  logicalFrames,
  targetMinutes,
  session,
  prevSession,
  onGoPage,
  onClose,
}) => {
  if (!open) return null;

  const frames: LogicalFrame[] =
    logicalFrames.length > 0
      ? logicalFrames
      : Array.from({ length: numPages }, (_, i) => ({
          index: i + 1,
          firstPage: i + 1,
          lastPage: i + 1,
          title: `Frame ${i + 1}`,
          isBackup: false,
        }));

  const talkFramesCount = frames.filter((f) => !f.isBackup).length || frames.length;
  const insights = computeInsights(session, talkFramesCount, targetMinutes);
  const maxSec = Math.max(
    1,
    ...frames.map((f) => session.perFrame[f.index] || 0)
  );

  return (
    <div className="fs-modal-backdrop" onClick={onClose}>
      <div className="fs-modal fs-analytics-modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>Analytics do Ensaio</strong>
          <button type="button" className="fs-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="fs-analytics-summary">
          <div className="fs-stat-box">
            <span>Tempo Total</span>
            <strong>{formatClock(session.totalSecs)}</strong>
          </div>
          <div className="fs-stat-box">
            <span>Meta</span>
            <strong>{targetMinutes} min</strong>
          </div>
          <div className="fs-stat-box">
            <span>Traços de Tinta</span>
            <strong>{session.inkStrokes}</strong>
          </div>
          <div className="fs-stat-box">
            <span>Dúvidas Marcadas</span>
            <strong>{session.questions.length}</strong>
          </div>
        </div>

        {prevSession && (
          <div className="fs-analytics-prev">
            Ensaio anterior: <strong>{formatClock(prevSession.totalSecs)}</strong> (
            {session.totalSecs - prevSession.totalSecs >= 0 ? '+' : ''}
            {Math.round(session.totalSecs - prevSession.totalSecs)}s vs. anterior)
          </div>
        )}

        <div className="fs-analytics-insights">
          <div className="fs-pane-head" style={{ marginBottom: 4 }}>
            <span>Insights Automáticos</span>
          </div>
          {insights.map((msg, i) => (
            <div key={i} className="fs-insight-item">
              • {msg}
            </div>
          ))}
        </div>

        <div className="fs-analytics-bars">
          <div className="fs-pane-head" style={{ marginBottom: 6 }}>
            <span>Tempo por Frame (clique para ir)</span>
          </div>
          <div className="fs-bars-list">
            {frames.map((f) => {
              const sec = session.perFrame[f.index] || 0;
              const prevSec = prevSession?.perFrame[f.index] || 0;
              const pct = Math.min(100, (sec / maxSec) * 100);
              const hasQ = session.questions.some(
                (q) => q >= f.firstPage && q <= f.lastPage
              );
              return (
                <button
                  key={f.index}
                  type="button"
                  className={`fs-bar-row ${f.isBackup ? 'backup' : ''}`}
                  onClick={() => {
                    onGoPage(f.firstPage);
                    onClose();
                  }}
                >
                  <span className="fs-bar-label">
                    #{f.index} {f.isBackup ? 'B' : ''} {hasQ ? '❓' : ''}
                  </span>
                  <div className="fs-bar-track">
                    <div className="fs-bar-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="fs-bar-time">
                    {formatClock(sec)}
                    {prevSession ? ` (${formatClock(prevSec)})` : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
