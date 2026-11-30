import React, { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';

interface RemoteAppInfo {
  id: string;
  name?: string;
  latestVersion: string;
  installerUrl?: string;
  installerFile?: string;
  msiUrl?: string;
  msiFile?: string;
  debUrl?: string;
  debFile?: string;
  changelog?: string;
}

interface SelfUpdateModalProps {
  appId: 'forjatex' | 'forjatikz' | 'forjabeam' | 'forjaslide' | 'forjabib';
  appName: string;
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export const SelfUpdateModal: React.FC<SelfUpdateModalProps> = ({ appId, appName }) => {
  const [updateInfo, setUpdateInfo] = useState<{
    current: string;
    latest: string;
    url: string;
    fileName: string;
    changelog: string;
  } | null>(null);
  const [updating, setUpdating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const [currentVer, rawManifest] = await Promise.all([
          getVersion(),
          invoke<string>('check_suite_manifest'),
        ]);
        if (cancelled) return;
        const parsed = JSON.parse(rawManifest) as { apps?: RemoteAppInfo[] };
        const remote = parsed.apps?.find((a) => a.id === appId);
        if (!remote || !remote.latestVersion) return;
        if (compareSemver(remote.latestVersion, currentVer) <= 0) return;

        const skipKey = `forjatex_skip_upd_${appId}_${remote.latestVersion}`;
        if (sessionStorage.getItem(skipKey) === '1') return;

        const isLinux = navigator.userAgent.toLowerCase().includes('linux');
        const url = isLinux
          ? remote.debUrl || remote.installerUrl || ''
          : remote.msiUrl || remote.installerUrl || '';
        const fileName = isLinux
          ? remote.debFile || remote.installerFile || `${appId}.deb`
          : remote.msiFile || remote.installerFile || `${appId}.msi`;

        setUpdateInfo({
          current: currentVer,
          latest: remote.latestVersion,
          url,
          fileName,
          changelog: remote.changelog || '',
        });
      } catch {
        // offline or non-Tauri preview
      }
    }, 1800);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [appId]);

  if (!updateInfo) return null;

  const dismiss = () => {
    sessionStorage.setItem(`forjatex_skip_upd_${appId}_${updateInfo.latest}`, '1');
    setUpdateInfo(null);
  };

  const startUpdate = async () => {
    setUpdating(true);
    setErrorMsg(null);
    try {
      await invoke('trigger_self_update', {
        appId,
        installerUrl: updateInfo.url,
        fileName: updateInfo.fileName,
      });
    } catch (e) {
      setErrorMsg(String(e));
      setUpdating(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(0, 0, 0, 0.58)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={() => !updating && dismiss()}
    >
      <div
        style={{
          width: 440,
          maxWidth: '94vw',
          background: '#111a2c',
          color: '#e2e8f0',
          border: '1px solid #2b3c5e',
          borderRadius: 12,
          padding: 18,
          boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          fontFamily: "'Segoe UI', system-ui, sans-serif",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 15 }}>Nova atualização disponível — {appName}</strong>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: 999,
              background: 'rgba(56, 189, 248, 0.16)',
              color: '#38bdf8',
            }}
          >
            v{updateInfo.current} → v{updateInfo.latest}
          </span>
        </div>

        <p style={{ margin: 0, fontSize: 13, color: '#cbd5e1', lineHeight: 1.5 }}>
          Há uma versão mais recente do <strong>{appName}</strong> disponível no GitHub Releases.
          Ao atualizar agora, o aplicativo será fechado automaticamente para concluir a instalação sem erros.
        </p>

        {updateInfo.changelog && (
          <div
            style={{
              fontSize: 12,
              color: '#94a3b8',
              background: '#0b111e',
              border: '1px solid #1e293b',
              borderRadius: 8,
              padding: '8px 10px',
            }}
          >
            {updateInfo.changelog}
          </div>
        )}

        {errorMsg && (
          <div style={{ fontSize: 12, color: '#fb7185' }}>{errorMsg}</div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <button
            type="button"
            disabled={updating}
            onClick={dismiss}
            style={{
              padding: '7px 12px',
              borderRadius: 7,
              border: '1px solid #334155',
              background: '#1e293b',
              color: '#e2e8f0',
              fontSize: 12,
              fontWeight: 600,
              cursor: updating ? 'not-allowed' : 'pointer',
            }}
          >
            Deixar para depois
          </button>
          <button
            type="button"
            disabled={updating}
            onClick={() => void startUpdate()}
            style={{
              padding: '7px 14px',
              borderRadius: 7,
              border: '1px solid #38bdf8',
              background: '#0284c7',
              color: '#ffffff',
              fontSize: 12,
              fontWeight: 700,
              cursor: updating ? 'wait' : 'pointer',
            }}
          >
            {updating ? 'Preparando atualização...' : 'Atualizar agora (fecha o app)'}
          </button>
        </div>
      </div>
    </div>
  );
};
