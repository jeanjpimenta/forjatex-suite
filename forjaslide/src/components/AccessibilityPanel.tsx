import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import * as pdfjsLib from 'pdfjs-dist';
import { Accessibility, RefreshCw, X } from 'lucide-react';
import {
  AccessibilityIssue,
  PdfAccessibilityRawAudit,
  WcagPrinciple,
} from '../types';

interface AccessibilityPanelProps {
  open: boolean;
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  pdfPath: string | null;
  texPath?: string | null;
  onGoPage: (page: number) => void;
  onClose: () => void;
}

const PRINCIPLES: WcagPrinciple[] = [
  'Perceptível',
  'Operável',
  'Compreensível',
  'Robusto',
];

export const AccessibilityPanel: React.FC<AccessibilityPanelProps> = ({
  open,
  pdfDoc,
  pdfPath,
  texPath,
  onGoPage,
  onClose,
}) => {
  const [loading, setLoading] = useState(false);
  const [issues, setIssues] = useState<AccessibilityIssue[]>([]);

  const runAudit = async () => {
    if (!pdfDoc || !pdfPath) return;
    setLoading(true);
    const found: AccessibilityIssue[] = [];
    try {
      const [rawPdf, texIssues, meta] = await Promise.all([
        invoke<PdfAccessibilityRawAudit>('audit_pdf_accessibility', { pdfPath }),
        invoke<AccessibilityIssue[]>('audit_tex_accessibility', {
          pdfPath,
          texPath: texPath || null,
        }).catch(() => [] as AccessibilityIssue[]),
        pdfDoc.getMetadata().catch(() => null),
      ]);

      // 1. Robusto
      if (!rawPdf.has_struct_tree || !rawPdf.is_marked) {
        found.push({
          id: 'pdf_untagged',
          principle: 'Robusto',
          severity: 'error',
          source: 'PDF',
          page: null,
          message:
            'PDF não é Tagged (/StructTreeRoot ou /Marked true ausente). Leitores de tela não conseguem navegar na estrutura.',
        });
      }
      if (!rawPdf.has_to_unicode) {
        found.push({
          id: 'pdf_tounicode',
          principle: 'Robusto',
          severity: 'warning',
          source: 'PDF',
          page: null,
          message: 'Tabelas /ToUnicode ausentes nas fontes (cópia/leitura de texto pode falhar).',
        });
      }
      if (rawPdf.blocks_screen_readers) {
        found.push({
          id: 'pdf_perm',
          principle: 'Robusto',
          severity: 'error',
          source: 'PDF',
          page: null,
          message: 'Permissões/criptografia do PDF podem bloquear leitores de tela.',
        });
      }

      // 2. Compreensível
      if (!rawPdf.has_lang) {
        found.push({
          id: 'pdf_lang',
          principle: 'Compreensível',
          severity: 'error',
          source: 'PDF',
          page: null,
          message: 'Idioma do documento (/Lang) não definido nos metadados do PDF.',
        });
      }
      const metaInfo = meta?.info as { Title?: string } | undefined;
      if (!rawPdf.has_title && !metaInfo?.Title) {
        found.push({
          id: 'pdf_title',
          principle: 'Compreensível',
          severity: 'warning',
          source: 'PDF',
          page: null,
          message: 'Título do documento (/Title) ausente nos metadados do PDF.',
        });
      }

      // 3. Perceptível (figuras sem /Alt)
      if (rawPdf.figures_missing_alt > 0) {
        found.push({
          id: 'pdf_fig_alt',
          principle: 'Perceptível',
          severity: 'error',
          source: 'PDF',
          page: null,
          message: `${rawPdf.figures_missing_alt} de ${rawPdf.figures_total} figura(s) (/S/Figure) sem texto alternativo (/Alt).`,
        });
      }

      // 4. Operável (links sem descrição via pdfjs-dist)
      for (let p = 1; p <= pdfDoc.numPages; p++) {
        const page = await pdfDoc.getPage(p);
        const annots = await page.getAnnotations();
        let undescribedLinks = 0;
        for (const a of annots as Array<{
          subtype?: string;
          alternativeText?: string;
          title?: string;
          contentsObj?: { str?: string };
        }>) {
          if (a.subtype === 'Link') {
            const hasDesc = Boolean(
              a.alternativeText?.trim() || a.title?.trim() || a.contentsObj?.str?.trim()
            );
            if (!hasDesc) undescribedLinks++;
          }
        }
        if (undescribedLinks > 0) {
          found.push({
            id: `pdf_links_p${p}`,
            principle: 'Operável',
            severity: 'warning',
            source: 'PDF',
            page: p,
            message: `Slide ${p}: ${undescribedLinks} link(s) sem descrição acessível.`,
          });
        }
      }

      found.push(...texIssues);
      setIssues(found);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void runAudit();
    }
  }, [open, pdfPath]);

  if (!open) return null;

  const errorsCount = issues.filter((i) => i.severity === 'error').length;
  const warningsCount = issues.filter((i) => i.severity === 'warning').length;

  return (
    <aside className="fs-a11y-drawer">
      <div className="fs-pane-head" style={{ paddingBottom: 6, borderBottom: '1px solid var(--border)' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Accessibility size={14} /> Acessibilidade (WCAG 2.2)
        </span>
        <span style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="fs-btn"
            style={{ padding: '2px 6px', fontSize: 10 }}
            onClick={() => void runAudit()}
            disabled={loading}
          >
            <RefreshCw size={11} />
          </button>
          <button
            type="button"
            className="fs-btn"
            style={{ padding: '2px 6px', fontSize: 10 }}
            onClick={onClose}
          >
            <X size={11} />
          </button>
        </span>
      </div>

      <div className="fs-a11y-summary">
        <span className="fs-a11y-pill err">{errorsCount} erro(s)</span>
        <span className="fs-a11y-pill warn">{warningsCount} aviso(s)</span>
      </div>

      <div className="fs-a11y-scroll">
        {loading ? (
          <div style={{ fontSize: 12, color: 'var(--muted)', padding: 12 }}>
            Auditando PDF e código .tex...
          </div>
        ) : issues.length === 0 ? (
          <div style={{ fontSize: 12, color: '#22c55e', padding: 12 }}>
            Nenhum problema de acessibilidade detectado!
          </div>
        ) : (
          PRINCIPLES.map((principle) => {
            const list = issues.filter((i) => i.principle === principle);
            if (list.length === 0) return null;
            return (
              <div key={principle} className="fs-a11y-group">
                <div className="fs-a11y-group-title">
                  {principle} ({list.length})
                </div>
                {list.map((it) => (
                  <div key={it.id} className={`fs-a11y-item ${it.severity}`}>
                    <div style={{ flex: 1 }}>
                      <span className="fs-a11y-src">[{it.source}]</span> {it.message}
                    </div>
                    {it.page !== null && (
                      <button
                        type="button"
                        className="fs-btn"
                        style={{ padding: '2px 6px', fontSize: 10, flexShrink: 0 }}
                        onClick={() => onGoPage(it.page!)}
                      >
                        Pág. {it.page}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
