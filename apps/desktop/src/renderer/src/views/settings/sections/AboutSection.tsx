/**
 * Réglages › À propos : version de l'appli et du serveur, adresse, plateforme, appareil, journal récent du Salon,
 * informations de diagnostic à copier (sans jeton).
 */
import { Copy } from 'lucide-react';
import { Button } from '../../../components/Button';
import { Logo } from '../../../layout/Logo';
import { displayServerUrl } from '../../../lib/api';
import { getDeviceId } from '../../../lib/device';
import { copyText } from '../../../lib/dom';
import { appVersion, bridge, clientPlatform } from '../../../lib/env';
import { formatTimeOfDay } from '../../../lib/format';
import { dumpSettings } from '../../../lib/storage';
import { useConnection } from '../../../state/connection';
import { useSalon } from '../../../state/salon';
import { toast } from '../../../state/ui';
import { SettingGroup, SettingRow } from '../parts';

function diagnostics(): string {
  const s = useConnection.getState();
  const settings = dumpSettings();
  delete settings['admin.token'];
  delete settings['mods.storage'];
  const theme = settings['theme.user'];
  return JSON.stringify(
    {
      app: appVersion,
      platform: clientPlatform(),
      userAgent: navigator.userAgent,
      server: displayServerUrl(),
      serverVersion: s.info?.version ?? null,
      protocol: s.info?.protocol ?? null,
      ws: s.ws.status,
      settings: { ...settings, 'theme.user': theme && typeof theme === 'object' ? { ...theme, backgroundImage: undefined } : theme },
    },
    null,
    2,
  );
}

export function AboutSection() {
  const info = useConnection((s) => s.info);
  const wsStatus = useConnection((s) => s.ws.status);
  const events = useSalon((s) => s.events);
  const recent = events.slice(-8).reverse();
  return (
    <>
      <SettingGroup kind="bare">
        <div className="eu-settings__about">
          <Logo size={48} />
          <div>
            <p className="eu-settings__about-name">Eundem {appVersion}</p>
            <p className="eu-settings__about-text">La musique de la maison, en perso ou dans le Salon.</p>
          </div>
        </div>
      </SettingGroup>
      <SettingGroup title="Informations">
        <SettingRow label="Appli">
          <span className="eu-settings__value">{bridge ? `Windows · ${appVersion}` : `Web · ${appVersion}`}</span>
        </SettingRow>
        <SettingRow label="Serveur" help={<code className="eu-settings__mono">{displayServerUrl()}</code>}>
          <span className="eu-settings__value">{info ? `${info.name} ${info.version}` : 'Injoignable'}</span>
        </SettingRow>
        <SettingRow label="Connexion en direct">
          <span className="eu-settings__value" data-tone={wsStatus === 'open' ? 'success' : 'warning'}>
            {wsStatus === 'open' ? 'Connectée' : 'Reconnexion…'}
          </span>
        </SettingRow>
        <SettingRow label="Identifiant de l'appareil" help="Sert d'identifiant de sortie en Mode Enceinte.">
          <code className="eu-settings__mono">{getDeviceId()}</code>
        </SettingRow>
        <SettingRow label="Diagnostic" help="Versions, connexion et réglages (sans jeton admin) à joindre à un signalement.">
          <Button size="sm" icon={Copy} onClick={async () => (await copyText(diagnostics())) && toast({ message: 'Diagnostic copié', kind: 'success' })}>
            Copier
          </Button>
        </SettingRow>
      </SettingGroup>
      {recent.length > 0 && (
        <SettingGroup title="Journal du Salon">
          <ul className="eu-settings__log">
            {recent.map((e) => (
              <li key={e.id}>
                <time>{formatTimeOfDay(e.at)}</time>
                <span>{e.text}</span>
              </li>
            ))}
          </ul>
        </SettingGroup>
      )}
      <SettingGroup title="Crédits">
        <SettingRow label="Polices" help="Inter et Bricolage Grotesque, sous licence SIL Open Font License." />
        <SettingRow label="Icônes" help="Lucide, sous licence ISC." />
      </SettingGroup>
    </>
  );
}
