/**
 * Réglages › Serveur (admin) : informations (GET /api/info), réglages du serveur (PATCH /api/settings : nom, URL
 * publique, intervalle du scan automatique, envois réservés aux admins, taille max. d'un fichier), lien de
 * téléchargement de l'appli Windows (pour les PC de la maison).
 */
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Copy, Download, ExternalLink } from 'lucide-react';
import type { ServerSettings } from '@eundem/shared';
import { Button } from '../../../components/Button';
import { Switch } from '../../../components/Field';
import { QrCode } from '../../../components/QrCode';
import { Slider } from '../../../components/Slider';
import { api, displayServerUrl, serverUrl } from '../../../lib/api';
import { copyText } from '../../../lib/dom';
import { bridge } from '../../../lib/env';
import { errorMessage } from '../../../lib/errors';
import { formatBytes, formatDurationText, formatNumber, NNBSP, quote } from '../../../lib/format';
import { qk, useLibraryStats, useServerInfoQuery, useServerSettings } from '../../../lib/queries';
import { useConnection } from '../../../state/connection';
import { useIsAdmin } from '../../../state/profiles';
import { toast } from '../../../state/ui';
import { ADMIN_REASON, AdminNotice, SettingGroup, SettingRow, TextSetting } from '../parts';

function scanLabel(min: number): string {
  if (min === 0) return 'Désactivée';
  if (min < 60) return `Toutes les ${min} min`;
  const h = min / 60;
  return h === 1 ? 'Toutes les heures' : `Toutes les ${h.toLocaleString('fr-FR')} h`;
}

const SCAN_STEPS = [0, 5, 10, 15, 30, 60, 120, 360, 720, 1440];

export function ServerSection() {
  const qc = useQueryClient();
  const admin = useIsAdmin();
  const { data: info } = useServerInfoQuery();
  const { data: settings } = useServerSettings();
  const { data: stats } = useLibraryStats();
  const [scanIndex, setScanIndex] = useState(2);
  useEffect(() => {
    if (!settings) return;
    const i = SCAN_STEPS.findIndex((s) => s >= settings.scanIntervalMinutes);
    setScanIndex(i < 0 ? SCAN_STEPS.length - 1 : i);
  }, [settings]);
  const reason = admin ? undefined : ADMIN_REASON;

  const patch = async (body: Partial<ServerSettings>, ok = 'Réglage du serveur enregistré') => {
    try {
      const res = await api.settings.patch(body);
      qc.setQueryData(qk.serverSettings(), res);
      void qc.invalidateQueries({ queryKey: qk.info() });
      void useConnection.getState().refresh();
      toast({ message: ok, kind: 'success' });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    }
  };

  const download = info?.desktop.downloadUrl ? serverUrl(info.desktop.downloadUrl) : null;
  const joinUrl = info?.publicUrl || displayServerUrl();

  return (
    <>
      <AdminNotice what="les réglages du serveur" />
      <SettingGroup title="Serveur">
        <SettingRow label="Version" help={info ? `Protocole ${info.protocol}` : undefined}>
          <span className="eu-settings__value">{info ? `${info.name} ${info.version}` : '—'}</span>
        </SettingRow>
        <SettingRow label="Bibliothèque" help={stats ? `${formatNumber(stats.albums)} albums · ${formatNumber(stats.artists)} artistes · ${formatNumber(stats.playlists)} playlists` : undefined}>
          <span className="eu-settings__value">{stats ? `${formatNumber(stats.tracks)} morceaux · ${formatDurationText(stats.durationMs)} · ${formatBytes(stats.sizeBytes)}` : '—'}</span>
        </SettingRow>
        <SettingRow label="Nom du serveur" htmlFor="eu-set-srv-name">
          <TextSetting id="eu-set-srv-name" value={settings?.serverName ?? ''} maxLength={60} disabled={!admin || !settings} disabledReason={reason} onSave={(v) => patch({ serverName: v.trim() || 'Eundem' })} />
        </SettingRow>
        <SettingRow label="URL publique" htmlFor="eu-set-srv-url" help={`Sert aux enceintes Cast et au QR code ${quote('Rejoindre le Salon')}. Elle doit être joignable depuis le réseau local.`} stack>
          <TextSetting id="eu-set-srv-url" mono type="url" inputMode="url" value={settings?.publicUrl ?? ''} placeholder="http://192.168.1.67:4747" disabled={!admin || !settings} disabledReason={reason} onSave={(v) => patch({ publicUrl: v.trim() })} />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Bibliothèque et envois">
        <SettingRow label="Analyse automatique" help={scanLabel(SCAN_STEPS[scanIndex]!)} stack>
          <Slider
            label="Analyse automatique"
            min={0}
            max={SCAN_STEPS.length - 1}
            step={1}
            value={scanIndex}
            disabled={!admin || !settings}
            disabledReason={reason}
            valueText={(v) => scanLabel(SCAN_STEPS[Math.round(v)]!)}
            bubble={(v) => scanLabel(SCAN_STEPS[Math.round(v)]!)}
            onChange={(v) => setScanIndex(Math.round(v))}
            onCommit={(v) => void patch({ scanIntervalMinutes: SCAN_STEPS[Math.round(v)]! })}
          />
        </SettingRow>
        <SettingRow label="Seuls les admins peuvent envoyer des fichiers" help="Sinon, tout le monde peut déposer de la musique dans la fenêtre.">
          <Switch
            label="Seuls les admins peuvent envoyer des fichiers"
            checked={!!settings?.uploadsRequireAdmin}
            disabled={!admin || !settings}
            disabledReason={reason}
            onChange={(on) => void patch({ uploadsRequireAdmin: on })}
          />
        </SettingRow>
        <SettingRow label="Taille max. d'un fichier" htmlFor="eu-set-srv-max" help="En Mo (1024 Mo = 1 Go).">
          <TextSetting
            id="eu-set-srv-max"
            type="number"
            inputMode="numeric"
            value={settings ? String(settings.maxUploadMb) : ''}
            disabled={!admin || !settings}
            disabledReason={reason}
            onSave={(v) => {
              const n = Math.round(Number(v));
              if (!Number.isFinite(n) || n < 1) {
                toast({ message: 'Indique une taille en Mo (au moins 1).', kind: 'error' });
                return;
              }
              return patch({ maxUploadMb: n });
            }}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Appli Windows" description="Installe Eundem sur les PC de la maison depuis ce serveur.">
        {download ? (
          <SettingRow label={`Eundem ${info?.desktop.latestVersion ?? ''} pour Windows`} help={<code className="eu-settings__mono">{download}</code>}>
            <div className="eu-settings__inline-field">
              <Button size="sm" variant="ghost" icon={Copy} onClick={async () => (await copyText(download)) && toast({ message: 'Lien copié', kind: 'success' })}>
                Copier le lien
              </Button>
              {bridge ? (
                <Button size="sm" icon={ExternalLink} onClick={() => bridge!.app.openExternal(download)}>
                  Ouvrir
                </Button>
              ) : (
                <a className="eu-btn" data-variant="accent" data-size="sm" href={download} download>
                  <Download size={14} strokeWidth={2} aria-hidden="true" />
                  <span className="eu-btn__label">Télécharger</span>
                </a>
              )}
            </div>
          </SettingRow>
        ) : (
          <SettingRow label="Aucune version publiée" help={`Dépose l'installateur et latest.yml dans le dossier des mises à jour du serveur${NNBSP}: ils seront servis sur /updates/.`} />
        )}
        <SettingRow label="Ouvrir Eundem sur un téléphone" help={<code className="eu-settings__mono">{joinUrl}</code>}>
          <QrCode value={joinUrl} size={96} label={`QR code vers ${joinUrl}`} />
        </SettingRow>
      </SettingGroup>
    </>
  );
}
