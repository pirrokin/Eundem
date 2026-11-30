/**
 * Réglages › Salon et permissions (admin, DESIGN §6.15, §7.5) : matrice `.eu-permission-matrix` (un contrôle segmenté
 * par droit de SessionPermissions), vote pour passer (interrupteur + seuil 10–100 %), file équitable, lecture
 * automatique, fondu enchaîné du Salon 0–12 s. Tout passe par la commande « settings » du Salon (un admin peut tout).
 */
import { useEffect, useState } from 'react';
import type { SessionPermissions, SessionSettingsPatch, Who, WhoOwn } from '@eundem/shared';
import { Segmented, Switch } from '../../../components/Field';
import { Slider } from '../../../components/Slider';
import { formatPercent, NNBSP } from '../../../lib/format';
import { salonCommand } from '../../../state/player';
import { useIsAdmin } from '../../../state/profiles';
import { useSalon } from '../../../state/salon';
import { ADMIN_REASON, AdminNotice, Notice, SettingGroup, SettingRow } from '../parts';

type PermKey = keyof SessionPermissions;

const ROWS: ReadonlyArray<{ key: PermKey; label: string; help?: string; own?: boolean }> = [
  { key: 'enqueue', label: 'Ajouter à la file' },
  { key: 'reorder', label: 'Réordonner la file', own: true },
  { key: 'remove', label: 'Retirer de la file', own: true },
  { key: 'playback', label: 'Lecture, pause, passer, précédent, progression, volume' },
  { key: 'playNow', label: 'Lire maintenant (interrompre)' },
  { key: 'clear', label: 'Vider la file' },
  { key: 'output', label: "Changer l'enceinte du Salon" },
];

function send(patch: SessionSettingsPatch): void {
  void salonCommand({ type: 'settings', patch });
}

function seconds(ms: number): string {
  return ms === 0 ? 'Désactivé' : `${(ms / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s`;
}

export function SalonSection() {
  const admin = useIsAdmin();
  const settings = useSalon((s) => s.session?.settings ?? null);
  const [threshold, setThreshold] = useState(settings?.voteSkip.threshold ?? 0.5);
  const [crossfade, setCrossfade] = useState(settings?.crossfadeMs ?? 0);
  useEffect(() => {
    if (settings) {
      setThreshold(settings.voteSkip.threshold);
      setCrossfade(settings.crossfadeMs);
    }
  }, [settings]);

  if (!settings) return <Notice kind="warning">Le Salon n'est pas joignable pour l'instant.</Notice>;
  const reason = admin ? undefined : ADMIN_REASON;

  return (
    <>
      <AdminNotice what="les permissions du Salon" />
      <SettingGroup title="Permissions" description={`Qui peut faire quoi dans le Salon. Un admin peut toujours tout${NNBSP}; une action non autorisée reste visible, désactivée, avec la raison.`}>
        <div className="eu-permission-matrix" role="table" aria-label="Permissions du Salon">
          {ROWS.map((r) => {
            const value = settings.permissions[r.key];
            return (
              <div key={r.key} className="eu-permission-matrix__row" role="row" data-perm={r.key}>
                <span className="eu-permission-matrix__label" role="rowheader">
                  {r.label}
                </span>
                <span className="eu-permission-matrix__control" role="cell">
                  <Segmented<string>
                    label={r.label}
                    size="sm"
                    value={value}
                    onChange={(v) => send({ permissions: { [r.key]: v as Who & WhoOwn } })}
                    options={[
                      { value: 'everyone', label: 'Tout le monde', disabled: !admin, disabledReason: reason },
                      ...(r.own ? [{ value: 'own', label: 'Ses propres ajouts', disabled: !admin, disabledReason: reason }] : []),
                      { value: 'admins', label: 'Admins', disabled: !admin, disabledReason: reason },
                    ]}
                  />
                </span>
              </div>
            );
          })}
          <div className="eu-permission-matrix__row" role="row" data-perm="voteSkip">
            <span className="eu-permission-matrix__label" role="rowheader">
              Vote pour passer
            </span>
            <span className="eu-permission-matrix__control" role="cell">
              <Segmented
                label="Vote pour passer"
                size="sm"
                value={settings.voteSkip.enabled ? 'on' : 'off'}
                onChange={(v) => send({ voteSkip: { enabled: v === 'on' } })}
                options={[
                  { value: 'off', label: 'Désactivé', disabled: !admin, disabledReason: reason },
                  { value: 'on', label: 'Activé', disabled: !admin, disabledReason: reason },
                ]}
              />
            </span>
          </div>
        </div>
        {settings.voteSkip.enabled && (
          <SettingRow label="Seuil du vote" help={`${formatPercent(threshold)} des personnes à l'écoute doivent voter pour passer le morceau.`} stack>
            <Slider
              label="Seuil du vote pour passer"
              min={0.1}
              max={1}
              step={0.05}
              value={threshold}
              disabled={!admin}
              disabledReason={reason}
              valueText={formatPercent}
              bubble={formatPercent}
              onChange={(v) => setThreshold(Math.round(v * 20) / 20)}
              onCommit={(v) => send({ voteSkip: { threshold: Math.round(v * 20) / 20 } })}
            />
          </SettingRow>
        )}
      </SettingGroup>
      <SettingGroup title="File et enchaînement">
        <SettingRow label="File équitable" help="Les ajouts en fin de file alternent entre les personnes, tour par tour.">
          <Switch label="File équitable" checked={settings.fairQueue} disabled={!admin} disabledReason={reason} onChange={(on) => send({ fairQueue: on })} />
        </SettingRow>
        <SettingRow label="Lecture automatique quand la file est vide" help="Continue avec des morceaux proches de la bibliothèque.">
          <Switch label="Lecture automatique quand la file est vide" checked={settings.autoplay} disabled={!admin} disabledReason={reason} onChange={(on) => send({ autoplay: on })} />
        </SettingRow>
        <SettingRow label="Fondu enchaîné du Salon" help={seconds(crossfade)} stack>
          <Slider
            label="Fondu enchaîné du Salon"
            min={0}
            max={12000}
            step={500}
            value={crossfade}
            disabled={!admin}
            disabledReason={reason}
            valueText={seconds}
            bubble={seconds}
            onChange={(v) => setCrossfade(Math.round(v / 500) * 500)}
            onCommit={(v) => send({ crossfadeMs: Math.round(v / 500) * 500 })}
          />
        </SettingRow>
        <SettingRow label="Confirmer avant d'interrompre" help="Toujours demandé quand quelqu'un d'autre écoute (verrouillé sur oui).">
          <Switch label="Confirmer avant d'interrompre" checked disabled disabledReason="Toujours actif" onChange={() => undefined} />
        </SettingRow>
      </SettingGroup>
    </>
  );
}
