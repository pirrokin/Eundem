/**
 * Présence, invitation et menu du Salon :
 *  - `PresenceButton` : pile d'avatars (`.eu-avatar-stack`) qui ouvre le popover `.eu-presence` (DESIGN §5.11) :
 *    « À l'écoute dans le Salon (4) » (avatar 32, nom, appareils, « a ajouté 4 morceaux », badge de l'hôte) puis
 *    « EN LIGNE AILLEURS » (« Hugo · écoute perso », sans autre détail), d'après `Listener.context` ;
 *  - `openInvite()` : QR code « Rejoindre depuis un téléphone » sur `ServerInfo.publicUrl` ;
 *  - `salonMenu()` : ⋯ de la vue Salon (§8.1, objet « Salon »).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { CircleStop, Copy, ListX, MonitorSpeaker, QrCode as QrIcon, Repeat, Save, Settings, Shuffle, Speaker } from 'lucide-react';
import type { ProfileRef } from '@eundem/shared';
import { Avatar, AvatarStack } from '../../components/Avatar';
import { Button } from '../../components/Button';
import { QrCode } from '../../components/QrCode';
import { api, displayServerUrl } from '../../lib/api';
import { copyText } from '../../lib/dom';
import { bridge } from '../../lib/env';
import { count } from '../../lib/format';
import { navigate } from '../../lib/navigation';
import { queryClient, qk } from '../../lib/queries';
import { rectOf, SEPARATOR, type AnchorRect, type MenuItem } from '../../lib/ui-types';
import { salonCommand } from '../../state/player';
import { isAdminNow, useProfiles } from '../../state/profiles';
import { ADMIN_ONLY_REASON, presenceOf, salonCan, usePresence, useSalon } from '../../state/salon';
import { useSpeaker } from '../../state/speaker';
import { confirmDialog, customDialog, toast, useUi } from '../../state/ui';
import { saveEveningAsPlaylist } from './HistoryList';

/* ---------------------------------------------------------------------------------- Présence */

function PresencePopover({ anchor, onClose }: { anchor: AnchorRect; onClose: () => void }) {
  const presence = usePresence();
  const session = useSalon((s) => s.session);
  const devices = useSalon((s) => s.devices);
  const me = useProfiles((s) => s.currentId);
  const allProfiles = useProfiles((s) => s.profiles);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({
    left: anchor.left,
    top: anchor.top + anchor.height + 8,
  });
  useLayoutEffect(() => {
    const w = ref.current?.offsetWidth ?? 300;
    setPos({
      left: Math.max(8, Math.min(anchor.left + anchor.width - w, window.innerWidth - w - 8)),
      top: anchor.top + anchor.height + 8,
    });
  }, [anchor]);
  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (ref.current?.contains(t)) return;
      // Le bouton déclencheur referme lui-même (sinon fermé ici puis rouvert par son clic).
      if (t.closest?.('.eu-salon__presence, .eu-salon__presence-empty')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
      if (returnTo?.isConnected && (document.activeElement === document.body || ref.current?.contains(document.activeElement))) returnTo.focus();
    };
  }, [onClose]);
  const added = new Map<string, number>();
  for (const e of session?.queue ?? []) if (e.addedBy && e.origin === 'user') added.set(e.addedBy.id, (added.get(e.addedBy.id) ?? 0) + 1);
  const taglines = new Map(allProfiles.map((pr) => [pr.id, pr.tagline]));
  const hostOwner = devices.find((d) => d.id === session?.outputId)?.owner?.id ?? null;
  const deviceLabel = (p: ProfileRef) => {
    const ls = (session?.listeners ?? []).filter((l) => l.profile?.id === p.id && l.context === 'salon' && !l.isOutput);
    const kinds = [...new Set(ls.map((l) => (l.platform === 'mobile' ? 'Téléphone' : l.platform === 'web' ? 'Navigateur' : 'PC')))];
    return kinds.join(' · ');
  };
  return createPortal(
    <div ref={ref} className="eu-presence" role="dialog" aria-label="Présence" tabIndex={-1} style={pos}>
      <p className="eu-presence__label">À l'écoute dans le Salon ({presence.people.length + presence.anonymous})</p>
      {presence.people.length === 0 && presence.anonymous === 0 && <p className="eu-presence__empty">Personne pour l'instant.</p>}
      <ul className="eu-presence__list">
        {presence.people.map((p) => {
          const n = added.get(p.id) ?? 0;
          return (
            <li key={p.id} className="eu-presence__row">
              <Avatar profile={p} size={32} decorative badge={p.id === hostOwner ? <Speaker size={12} strokeWidth={2.25} /> : undefined} />
              <span className="eu-presence__meta">
                <span className="eu-presence__name">
                  {p.name}
                  {p.id === me && <span className="eu-presence__you"> (toi)</span>}
                </span>
                {taglines.get(p.id) && <span className="eu-presence__tagline">{taglines.get(p.id)}</span>}
                <span className="eu-presence__detail">
                  {deviceLabel(p)}
                  {n > 0 && ` · a ajouté ${count(n, 'morceau', 'morceaux')}`}
                </span>
              </span>
            </li>
          );
        })}
        {presence.anonymous > 0 && (
          <li className="eu-presence__row">
            <Avatar profile={null} size={32} decorative />
            <span className="eu-presence__meta">
              <span className="eu-presence__name">{count(presence.anonymous, 'appareil sans profil', 'appareils sans profil')}</span>
            </span>
          </li>
        )}
      </ul>
      {presence.elsewhere.length > 0 && (
        <>
          <p className="eu-presence__label">En ligne ailleurs</p>
          <ul className="eu-presence__list">
            {presence.elsewhere.map((p) => (
              <li key={p.id} className="eu-presence__row" data-elsewhere="true">
                <Avatar profile={p} size={32} decorative />
                <span className="eu-presence__meta">
                  <span className="eu-presence__name">
                    {p.name} <span className="eu-presence__detail">· écoute perso</span>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>,
    document.body,
  );
}

export function PresenceButton({ size = 32 }: { size?: 20 | 24 | 32 }) {
  const presence = usePresence();
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const n = presence.people.length + presence.anonymous;
  const label = `${count(n, 'personne', 'personnes')} à l'écoute dans le Salon${presence.elsewhere.length ? `, ${presence.elsewhere.length} en ligne ailleurs` : ''}. Voir la présence`;
  const open = (e: MouseEvent<HTMLButtonElement>) => setAnchor(anchor ? null : rectOf(e.currentTarget));
  const close = useCallback(() => setAnchor(null), []);
  return (
    <>
      {presence.people.length > 0 ? (
        <AvatarStack profiles={presence.people} size={size} onClick={open} label={label} className="eu-salon__presence" />
      ) : (
        <button type="button" className="eu-salon__presence-empty" aria-label={label} onClick={open}>
          {presence.elsewhere.length > 0 ? `${presence.elsewhere.length} en ligne ailleurs` : "Personne à l'écoute"}
        </button>
      )}
      {anchor && <PresencePopover anchor={anchor} onClose={close} />}
    </>
  );
}

/* ---------------------------------------------------------------------------------- Inviter */

/** URL à ouvrir depuis un téléphone (publicUrl du serveur, sinon l'adresse connue). */
export function inviteUrl(): string {
  const info = queryClient.getQueryData<{ publicUrl?: string }>(qk.info());
  return (info?.publicUrl || displayServerUrl()).replace(/\/+$/, '');
}

export async function openInvite(): Promise<void> {
  if (!queryClient.getQueryData(qk.info())) {
    await queryClient.fetchQuery({ queryKey: qk.info(), queryFn: () => api.info() }).catch(() => undefined);
  }
  const url = inviteUrl();
  void customDialog({
    title: 'Rejoindre depuis un téléphone',
    size: 'sm',
    render: (close) => (
      <div className="eu-invite">
        <QrCode value={url} size={220} label={`QR code pour rejoindre le Salon : ${url}`} />
        <p className="eu-invite__text">Scanne ce code avec l'appareil photo de ton téléphone (même réseau Wi-Fi) : il pilotera le Salon, sans son.</p>
        <code className="eu-invite__url">{url}</code>
        <div className="eu-invite__actions">
          <Button
            variant="glass"
            icon={Copy}
            onClick={() =>
              void copyText(url).then((ok) =>
                toast({
                  message: ok ? 'Lien copié' : 'Impossible de copier le lien.',
                  kind: ok ? 'success' : 'error',
                }),
              )
            }
          >
            Copier le lien
          </Button>
          <Button variant="accent" data-autofocus onClick={() => close()}>
            Terminé
          </Button>
        </div>
      </div>
    ),
  });
}

/* ------------------------------------------------------------------------------- Menu ⋯ */

async function clearQueueInteractive(): Promise<void> {
  const session = useSalon.getState().session;
  if (!session || session.queue.length === 0) return;
  // Personnes seulement : la lecture auto ne compte pas.
  const people = new Set(session.queue.flatMap((e) => (e.origin === 'user' && e.addedBy ? [e.addedBy.id] : []))).size;
  const n = session.queue.length;
  const choice = await confirmDialog({
    title: 'Vider la file du Salon ?',
    body: `Les ${count(n, 'morceau en attente', 'morceaux en attente')}, ajoutés par ${count(people, 'personne', 'personnes')}, seront retirés pour tout le monde. Le morceau en cours continue.`,
    actions: [{ id: 'clear', label: 'Vider la file', variant: 'danger' }],
  });
  if (choice === 'clear') {
    if (await salonCommand({ type: 'clear' }, 'clear')) toast({ message: 'File du Salon vidée', kind: 'success' });
  }
}

/** « Mettre fin à la lecture » : plus rien ne joue et l'enceinte est libérée (la file des gens est gardée). */
async function stopSalonInteractive(): Promise<void> {
  const choice = await confirmDialog({
    title: 'Mettre fin à la lecture ?',
    body: "La musique s'arrête pour tout le monde et l'enceinte est libérée. Les morceaux ajoutés à la file sont gardés pour la prochaine fois ; ceux de la lecture automatique sont retirés.",
    actions: [{ id: 'stop', label: 'Mettre fin', variant: 'danger' }],
  });
  if (choice === 'stop' && (await salonCommand({ type: 'stop' }, 'playback'))) {
    toast({ message: 'Lecture terminée · tu peux fermer l’appli', kind: 'success' });
  }
}

export function salonMenu(anchorEl?: HTMLElement | null): MenuItem[] {
  const session = useSalon.getState().session;
  const s = session?.settings;
  const playback = salonCan('playback');
  const clear = salonCan('clear');
  const reorderRule = s?.permissions.reorder ?? 'everyone';
  const shuffleOk = isAdminNow() || reorderRule === 'everyone';
  const speaker = useSpeaker.getState().enabled;
  const setting = (patch: Parameters<typeof salonCommand>[0]) => void salonCommand(patch, 'playback');
  const items: MenuItem[] = [
    {
      label: 'File équitable',
      checked: !!s?.fairQueue,
      disabled: !playback.ok,
      disabledReason: playback.reason,
      onSelect: () => setting({ type: 'settings', patch: { fairQueue: !s?.fairQueue } }),
    },
    {
      label: 'Lecture automatique',
      checked: !!s?.autoplay,
      disabled: !playback.ok,
      disabledReason: playback.reason,
      onSelect: () => setting({ type: 'settings', patch: { autoplay: !s?.autoplay } }),
    },
    {
      label: 'Répéter',
      icon: Repeat,
      disabled: !playback.ok,
      disabledReason: playback.reason,
      submenu: [
        {
          label: 'Désactivé',
          radio: true,
          checked: s?.repeat === 'off',
          onSelect: () => setting({ type: 'settings', patch: { repeat: 'off' } }),
        },
        {
          label: 'Toute la file',
          radio: true,
          checked: s?.repeat === 'all',
          onSelect: () => setting({ type: 'settings', patch: { repeat: 'all' } }),
        },
        {
          label: 'Ce morceau',
          radio: true,
          checked: s?.repeat === 'one',
          onSelect: () => setting({ type: 'settings', patch: { repeat: 'one' } }),
        },
      ],
    },
    {
      label: 'Mélanger la file',
      icon: Shuffle,
      disabled: !shuffleOk || !session?.queue.length,
      disabledReason: shuffleOk ? undefined : ADMIN_ONLY_REASON,
      // Toujours le Salon, même en écoute perso (toggleShuffle suit le contexte actif).
      onSelect: () => void salonCommand({ type: 'shuffleQueue' }).then((ok) => ok && toast({ message: 'File du Salon mélangée', kind: 'success' })),
    },
    SEPARATOR,
    {
      label: 'Enregistrer la soirée en playlist…',
      icon: Save,
      onSelect: () => void saveEveningAsPlaylist(),
    },
    {
      label: 'Inviter (QR code)',
      icon: QrIcon,
      onSelect: () => void openInvite(),
    },
    {
      label: 'Écouter sur…',
      icon: Speaker,
      shortcut: 'Ctrl+Maj+O',
      onSelect: () =>
        useUi.getState().openOutputPicker(
          anchorEl
            ? rectOf(anchorEl)
            : {
                left: window.innerWidth / 2 - 170,
                top: 80,
                width: 340,
                height: 0,
              },
        ),
    },
    ...(bridge && speaker
      ? [
          {
            label: 'Écran du Mode Enceinte',
            icon: MonitorSpeaker,
            onSelect: () => useUi.getState().setKiosk(true),
          },
        ]
      : []),
    SEPARATOR,
    {
      label: 'Mettre fin à la lecture…',
      icon: CircleStop,
      danger: true,
      disabled: !playback.ok || (!session?.current && !session?.queue.some((e) => e.origin === 'autoplay')),
      disabledReason: playback.reason,
      onSelect: () => void stopSalonInteractive(),
    },
    {
      label: 'Vider la file…',
      icon: ListX,
      danger: true,
      disabled: !clear.ok || !session?.queue.length,
      disabledReason: clear.reason,
      onSelect: () => void clearQueueInteractive(),
    },
    {
      label: 'Réglages du Salon',
      icon: Settings,
      disabled: !isAdminNow(),
      disabledReason: ADMIN_ONLY_REASON,
      onSelect: () => navigate('/settings/salon'),
    },
  ];
  return items;
}

/** Nombre d'autres auditeurs (pour la confirmation « Déplacer le Salon »). */
export function othersListening(): number {
  const me = useProfiles.getState().currentId;
  return presenceOf(useSalon.getState().session).people.filter((p) => p.id !== me).length;
}
