/**
 * Réglages › Général : adresse du serveur, nom de l'appareil, « Qui écoute ? » au démarrage, démarrage avec Windows,
 * fermer = réduire (valeur effective tenue par le processus principal, clé `app.closeToTray`), mises à jour
 * (bridge.updater, flux `<serveur>/updates/`).
 */
import { useEffect, useState } from 'react';
import { CircleCheck, Download, RefreshCw, RotateCw } from 'lucide-react';
import type { UpdateStatus } from '../../../../../shared/bridge';
import { Button } from '../../../components/Button';
import { LogoMark } from '../../../components/LogoMark';
import { Switch } from '../../../components/Field';
import { displayServerUrl } from '../../../lib/api';
import { deviceName } from '../../../lib/device';
import { appVersion, bridge, DEFAULT_SERVER_URL } from '../../../lib/env';
import { errorMessage } from '../../../lib/errors';
import { formatPercent, NNBSP, quote } from '../../../lib/format';
import { getSettingOr, useSetting } from '../../../lib/storage';
import { useConnection } from '../../../state/connection';
import { currentProfile } from '../../../state/profiles';
import { toast } from '../../../state/ui';
import { isNewerVersion } from '../../../app/updateNotice';
import { SettingGroup, SettingRow, TextSetting } from '../parts';

function ServerAddress() {
  const serverUrl = useConnection((s) => s.serverUrl);
  const status = useConnection((s) => s.status);
  const [draft, setDraft] = useState(serverUrl);
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => setDraft(serverUrl), [serverUrl]);

  if (!bridge) {
    return (
      <SettingRow label="Adresse du serveur" help="La version web utilise toujours le serveur qui l'a servie.">
        <code className="eu-settings__mono">{displayServerUrl()}</code>
      </SettingRow>
    );
  }
  const test = async () => {
    setBusy('test');
    setResult(null);
    try {
      const info = await useConnection.getState().test(draft);
      setResult({ ok: true, text: `Serveur ${info.name} ${info.version} joignable.` });
    } catch (err) {
      setResult({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    setBusy('save');
    setResult(null);
    try {
      await useConnection.getState().connectTo(draft);
      toast({ message: 'Adresse du serveur enregistrée', kind: 'success' });
    } catch (err) {
      setResult({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <SettingRow
      label="Adresse du serveur"
      htmlFor="eu-set-server"
      stack
      help={
        result ? (
          <span data-tone={result.ok ? 'success' : 'danger'} role={result.ok ? 'status' : 'alert'}>
            {result.text}
          </span>
        ) : status === 'online' ? (
          'Connecté.'
        ) : (
          "Serveur injoignable pour l'instant."
        )
      }
    >
      <div className="eu-settings__inline-field">
        <input
          id="eu-set-server"
          className="eu-input"
          data-mono
          type="url"
          inputMode="url"
          spellCheck={false}
          value={draft}
          placeholder={DEFAULT_SERVER_URL}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && draft.trim() !== serverUrl && void save()}
        />
        <Button size="sm" loading={busy === 'test'} onClick={() => void test()}>
          Tester
        </Button>
        {draft.trim() !== serverUrl && (
          <Button size="sm" variant="accent" loading={busy === 'save'} onClick={() => void save()}>
            Enregistrer
          </Button>
        )}
      </div>
    </SettingRow>
  );
}

function DeviceName() {
  const [name, setName] = useSetting('device.name', '');
  return (
    <SettingRow label="Nom de cet appareil" htmlFor="eu-set-device" help={`Visible des autres dans la présence du Salon. Vide${NNBSP}: automatique.`}>
      <TextSetting
        id="eu-set-device"
        value={name}
        maxLength={60}
        placeholder={deviceName(currentProfile()?.name ?? null)}
        onSave={(v) => {
          setName(v.trim());
          toast({ message: "Nom de l'appareil enregistré", kind: 'success', description: 'Pris en compte à la prochaine connexion.' });
        }}
      />
    </SettingRow>
  );
}

function DesktopRows() {
  const [openAtLogin, setOpenAtLogin] = useState<boolean | null>(null);
  const [closeToTray, setCloseToTray] = useState(() => getSettingOr('app.closeToTray', true));
  useEffect(() => {
    if (!bridge) return;
    void bridge.app.getOpenAtLogin().then(setOpenAtLogin, () => setOpenAtLogin(false));
    void bridge.settings.getAll().then(
      (all) => typeof all['app.closeToTray'] === 'boolean' && setCloseToTray(all['app.closeToTray'] as boolean),
      () => undefined,
    );
  }, []);
  if (!bridge) return null;
  const b = bridge;
  return (
    <>
      <SettingRow label="Lancer au démarrage de Windows" help="Eundem démarre réduit dans la zone de notification.">
        <Switch
          label="Lancer au démarrage de Windows"
          checked={!!openAtLogin}
          disabled={openAtLogin === null}
          onChange={async (on) => {
            setOpenAtLogin(on);
            try {
              await b.app.setOpenAtLogin(on);
            } catch (err) {
              setOpenAtLogin(!on);
              toast({ message: errorMessage(err), kind: 'error' });
            }
          }}
        />
      </SettingRow>
      <SettingRow label="Fermer réduit dans la zone de notification" help={`La musique continue${NNBSP}; quitte depuis l'icône de notification.`}>
        <Switch
          label="Fermer réduit dans la zone de notification"
          checked={closeToTray}
          onChange={async (on) => {
            setCloseToTray(on);
            try {
              await b.app.setCloseToTray(on);
            } catch (err) {
              setCloseToTray(!on);
              toast({ message: errorMessage(err), kind: 'error' });
            }
          }}
        />
      </SettingRow>
    </>
  );
}

function Updates() {
  const serverUrl = useConnection((s) => s.serverUrl);
  const latest = useConnection((s) => s.info?.desktop.latestVersion ?? null);
  const [status, setStatus] = useState<UpdateStatus>({ state: 'idle' });
  useEffect(() => bridge?.updater.onStatus(setStatus), []);
  const feed = `${serverUrl || location.origin}/updates/`;
  const newer = isNewerVersion(latest, appVersion);
  // Une version plus récente est annoncée par le serveur : vérification lancée d'office à l'ouverture.
  useEffect(() => {
    if (bridge && newer) void check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newer, feed]);
  if (!bridge) return null;
  const b = bridge;
  async function check() {
    if (!bridge) return;
    setStatus({ state: 'checking' });
    try {
      setStatus(await bridge.updater.check(feed));
    } catch (err) {
      setStatus({ state: 'error', error: errorMessage(err) });
    }
  }
  let help: string;
  let control: React.ReactNode;
  switch (status.state) {
    case 'checking':
      help = "Recherche d'une mise à jour…";
      control = <Button size="sm" loading>Vérifier</Button>;
      break;
    case 'available':
      help = `Eundem ${status.version ?? ''} est disponible.`;
      control = (
        <Button size="sm" variant="accent" icon={Download} onClick={() => void b.updater.download().catch((e: unknown) => setStatus({ state: 'error', error: errorMessage(e) }))}>
          Télécharger
        </Button>
      );
      break;
    case 'downloading':
      help = `Téléchargement… ${formatPercent((status.percent ?? 0) / 100)}`;
      control = <Button size="sm" loading>Télécharger</Button>;
      break;
    case 'downloaded':
      help = `Eundem ${status.version ?? ''} est prêt.`;
      control = (
        <Button size="sm" variant="accent" icon={RotateCw} onClick={() => b.updater.quitAndInstall()}>
          Installer et redémarrer
        </Button>
      );
      break;
    case 'not-available':
      help = `Eundem ${appVersion} est à jour.`;
      control = (
        <Button size="sm" icon={CircleCheck} onClick={() => void check()}>
          Vérifier
        </Button>
      );
      break;
    case 'error':
      help = `Vérification impossible${NNBSP}: ${status.error ?? 'erreur inconnue'}`;
      control = (
        <Button size="sm" icon={RefreshCw} onClick={() => void check()}>
          Réessayer
        </Button>
      );
      break;
    default:
      help = newer ? `Eundem ${latest} est publiée sur le serveur (tu as ${appVersion}).` : `Version installée${NNBSP}: ${appVersion}. Les mises à jour viennent de ton serveur, sans limite.`;
      control = (
        <Button size="sm" icon={RefreshCw} onClick={() => void check()}>
          Vérifier
        </Button>
      );
  }
  const busy = status.state === 'checking' || status.state === 'downloading';
  const percent = status.state === 'downloading' && typeof status.percent === 'number' ? Math.min(100, Math.max(0, status.percent)) : null;
  const versionName = status.version ? `Eundem ${status.version}` : 'la mise à jour';
  return (
    <>
      {(busy || status.state === 'downloaded') && (
        <div className="eu-update-card">
          <LogoMark size={64} mode={busy ? 'loop' : 'static'} />
          <div className="eu-update-card__text">
            <span className="eu-update-card__title">
              {status.state === 'checking' ? "Recherche d'une mise à jour" : status.state === 'downloading' ? `Téléchargement de ${versionName}` : status.version ? `Eundem ${status.version} est prêt` : 'La mise à jour est prête'}
            </span>
            <span className="eu-update-card__detail">
              {status.state === 'checking'
                ? 'Interrogation de ton serveur…'
                : status.state === 'downloading'
                  ? 'Depuis ton serveur'
                  : "Clique sur « Installer et redémarrer » pour l'appliquer."}
            </span>
            {busy && (
              <span className="eu-update-card__bar" data-indeterminate={percent === null || undefined} style={{ ['--_p' as string]: (percent ?? 0) / 100 }}>
                <i />
              </span>
            )}
          </div>
        </div>
      )}
      <SettingRow label={`Eundem ${appVersion}`} help={help}>
        {control}
      </SettingRow>
    </>
  );
}

const ASK_LABEL = `Demander ${quote(`Qui écoute${NNBSP}?`)} au démarrage`;

export function GeneralSection() {
  const [askOnStartup, setAskOnStartup] = useSetting('profile.askOnStartup', false);
  return (
    <>
      {bridge && (
        <SettingGroup title="Mises à jour">
          <Updates />
        </SettingGroup>
      )}
      <SettingGroup title="Connexion">
        <ServerAddress />
        <DeviceName />
      </SettingGroup>
      <SettingGroup title="Démarrage">
        <SettingRow label={ASK_LABEL} help="Utile sur un PC partagé par toute la maison.">
          <Switch label={ASK_LABEL} checked={askOnStartup} onChange={setAskOnStartup} />
        </SettingRow>
        <DesktopRows />
      </SettingGroup>
    </>
  );
}
