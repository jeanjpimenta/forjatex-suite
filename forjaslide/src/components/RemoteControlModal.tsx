import React, { useState } from 'react';
import { Check, Copy, Play, Smartphone, Square, Wifi, X } from 'lucide-react';
import { RemoteStatus } from '../types';

export const RemoteControlModal: React.FC<{
  open: boolean;
  status: RemoteStatus;
  qrDataUrl: string;
  loading: boolean;
  error: string | null;
  onStart: () => void;
  onStop: () => void;
  onClose: () => void;
}> = ({ open, status, qrDataUrl, loading, error, onStart, onStop, onClose }) => {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const copyUrl = async () => {
    if (!status.url) return;
    try {
      await navigator.clipboard.writeText(status.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard failures
    }
  };

  return (
    <div className="fs-modal-backdrop" onClick={onClose}>
      <div className="fs-modal fs-remote-modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Smartphone size={16} color="#38bdf8" />
            <strong>Controle Remoto (Tablet / Celular)</strong>
          </div>
          <button type="button" className="fs-btn" onClick={onClose}>
            <X size={13} />
          </button>
        </div>

        <div className="fs-remote-status-bar">
          <span className={`fs-remote-badge ${status.running ? 'on' : 'off'}`}>
            <Wifi size={12} />
            {status.running ? `Ativo na porta ${status.port}` : 'Desligado'}
          </span>
          {status.running && (
            <span className="fs-remote-clients">
              {status.clients === 1
                ? '1 dispositivo conectado'
                : `${status.clients} dispositivos conectados`}
            </span>
          )}
        </div>

        {error && (
          <div style={{ fontSize: 12, color: '#fca5a5', background: 'rgba(239,68,68,0.12)', padding: '8px 10px', borderRadius: 6, border: '1px solid rgba(239,68,68,0.35)' }}>
            {error}
          </div>
        )}

        {status.running ? (
          <div className="fs-remote-grid">
            <div className="fs-remote-qr-box">
              {qrDataUrl ? (
                <img src={qrDataUrl} alt="QR Code Controle Remoto" className="fs-qr" />
              ) : (
                <span style={{ fontSize: 11, color: '#94a3b8' }}>Gerando QR...</span>
              )}
              <span style={{ fontSize: 11, color: '#94a3b8', textAlign: 'center' }}>
                Aponte a câmera do tablet/celular para abrir direto no navegador
              </span>
            </div>

            <div className="fs-remote-info">
              <div className="fs-remote-field">
                <span className="fs-remote-label">Endereço na rede local</span>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <code className="fs-remote-code" style={{ flex: 1 }}>
                    {status.url}
                  </code>
                  <button type="button" className="fs-btn" onClick={copyUrl} title="Copiar URL">
                    {copied ? <Check size={13} color="#22c55e" /> : <Copy size={13} />}
                  </button>
                </div>
              </div>

              <div className="fs-remote-field">
                <span className="fs-remote-label">PIN de Sessão</span>
                <div className="fs-remote-pin">{status.pin}</div>
              </div>

              <button
                type="button"
                className="fs-btn"
                disabled={loading}
                onClick={onStop}
                style={{ justifyContent: 'center', borderColor: '#ef4444', color: '#fca5a5', marginTop: 'auto' }}
              >
                <Square size={13} /> Parar Controle Remoto
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <p style={{ margin: 0, fontSize: 12.5, color: '#cbd5e1', lineHeight: 1.5 }}>
              Use seu tablet ou celular Android como a <strong>tela do apresentador na mão</strong> (slide atual, próximo slide, notas do orador, timer, laser por toque e troca de slides) sem instalar nada — direto pelo navegador na mesma rede Wi-Fi.
            </p>
            <button
              type="button"
              className="fs-btn primary"
              disabled={loading}
              onClick={onStart}
              style={{ justifyContent: 'center', padding: '8px 14px' }}
            >
              <Play size={14} /> Iniciar Servidor de Controle Remoto
            </button>
          </div>
        )}

        <div className="fs-remote-tip">
          <strong>Dica para auditórios:</strong> Se o Wi-Fi do local bloquear comunicação entre dispositivos (<em>Client Isolation</em>), ative o <strong>Hotspot</strong> do celular/tablet e conecte o notebook nele. No Windows, libere a porta no Firewall se solicitado.
        </div>
      </div>
    </div>
  );
};
