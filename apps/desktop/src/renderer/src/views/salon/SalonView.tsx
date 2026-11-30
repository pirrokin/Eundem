/**
 * Vue « Salon » (DESIGN §6.2) — la vue phare.
 *  En-tête collant : « Salon », puce d'état `.eu-salon-status` (EN DIRECT / EN PAUSE / ENCEINTE HORS LIGNE /
 *  ENCEINTE DÉCONNECTÉE), puce de
 *  sortie `.eu-host-status`, présence, « Inviter » (QR code sur ServerInfo.publicUrl), ⋯ (menu « Salon »).
 *  Bandeaux : écoute perso (« Rejoindre le Salon »), pannes §7.7 (sortie hors ligne, enceinte occupée, enceinte
 *  déconnectée), aucune sortie choisie (« Choisis où le Salon doit jouer » + sorties en ligne).
 *  ≥ 1200 px : carte « En cours » à gauche, onglets File · Historique · Activité à droite ; sinon une colonne.
 *  Mobile : la télécommande (carte, vote, réactions collantes, file, pilule « Ajouter des morceaux »).
 */
import './salon.css';
import { useEffect, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Cast, Headphones, ListPlus, LogIn, MoreHorizontal, QrCode as QrIcon, Server, Speaker, TriangleAlert } from 'lucide-react';
import type { OutputDevice } from '@eundem/shared';
import { AvatarStack } from '../../components/Avatar';
import { Button, IconButton } from '../../components/Button';
import { Banner, EmptyState } from '../../components/Feedback';
import { Segmented } from '../../components/Field';
import { openMenuFromButton } from '../../components/Menu';
import { isEditableTarget } from '../../lib/dom';
import { formatRelative, quote } from '../../lib/format';
import { useElementWidth } from '../../lib/hooks';
import { rectOf } from '../../lib/ui-types';
import { useWsOpen } from '../../state/connection';
import { salonCommand, usePlayer } from '../../state/player';
import { outputHostName, shortOutputName, useActiveOutput, usePresence, useSalon, useSalonCan } from '../../state/salon';
import { speakerOutputId, useSpeaker } from '../../state/speaker';
import { usePageArt } from '../../state/theme';
import { customDialog, toast, useUi } from '../../state/ui';
import { useIsMobile, useViewport } from '../../state/viewport';
import { ActivityFeed } from '../../features/salon/ActivityFeed';
import { SalonHistoryList } from '../../features/salon/HistoryList';
import { SalonNowCard } from '../../features/salon/NowCard';
import { openInvite, PresenceButton, salonMenu } from '../../features/salon/Presence';
import { SalonQueueFooter, SalonQueueList } from '../../features/salon/QueueList';
import { focusSalonAdd, SalonAdd } from '../../features/salon/SalonAdd';

type Tab = 'queue' | 'history' | 'activity';

/* ------------------------------------------------------------------------------- En-tête */

/** Puce d'état (§6.2, §7.7). `null` : pas de puce (connexion perdue, déjà signalée par la coque ; aucune sortie,
 *  déjà dit par « Choisis où le Salon doit jouer »). */
function useSalonStatus(): {
  key: 'live' | 'paused' | 'offline';
  label: string;
} | null {
  const session = useSalon((s) => s.session);
  const wsOpen = useWsOpen();
  if (!session || !wsOpen) return null;
  if (session.outputState === 'none') return null;
  if (session.playback.status === 'error' && session.playback.error === 'sink-lost') return { key: 'offline', label: 'ENCEINTE DÉCONNECTÉE' };
  if (session.outputState === 'offline' || session.outputState === 'busy') return { key: 'offline', label: 'ENCEINTE HORS LIGNE' };
  if (session.playback.status === 'playing' || session.playback.status === 'buffering' || session.playback.status === 'loading')
    return { key: 'live', label: 'EN DIRECT' };
  return { key: 'paused', label: 'EN PAUSE' };
}

function HostStatus() {
  const session = useSalon((s) => s.session);
  const output = useActiveOutput();
  const speakerSinkLost = useSpeaker((s) => s.sinkLost);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!session) return null;
  if (session.outputState === 'none' || !output) {
    return (
      <span className="eu-host-status" data-status="offline">
        <span className="eu-host-status__dot" aria-hidden="true" />
        Aucune enceinte
      </span>
    );
  }
  const host = outputHostName(output.name);
  const name = shortOutputName(output.name);
  const sinkLost = (session.playback.status === 'error' && session.playback.error === 'sink-lost') || (output.id === speakerOutputId() && speakerSinkLost);
  const status =
    session.outputState === 'offline'
      ? 'offline'
      : session.outputState === 'busy'
        ? 'busy'
        : sinkLost
          ? 'sink-lost'
          : session.outputState === 'connecting'
            ? 'connecting'
            : 'ok';
  const via = output.kind === 'cast' ? 'Chromecast' : host ? `via ${host}` : null;
  const text =
    status === 'offline'
      ? `hors ligne depuis ${formatRelative(output.lastSeenAt).replace(/^il y a /, '')}`
      : status === 'busy'
        ? 'occupée par une autre appli'
        : status === 'sink-lost'
          ? 'déconnectée'
          : status === 'connecting'
            ? 'connexion…'
            : via;
  const Icon = output.kind === 'cast' ? Cast : output.kind === 'agent' ? Server : Speaker;
  return (
    <button
      type="button"
      className="eu-host-status"
      data-status={status}
      aria-label={`Sortie du Salon : ${name}${text ? `, ${text}` : ''}. Changer de sortie`}
      data-tooltip="Écouter sur…"
      data-shortcut="Ctrl+Maj+O"
      onClick={(e) => useUi.getState().openOutputPicker(rectOf(e.currentTarget))}
    >
      <span className="eu-host-status__dot" aria-hidden="true" />
      <Icon size={14} strokeWidth={2} aria-hidden="true" />
      <span className="eu-host-status__name">{name}</span>
      {text && <span className="eu-host-status__detail">· {text}</span>}
    </button>
  );
}

function SalonHeader({ mobile }: { mobile: boolean }) {
  const status = useSalonStatus();
  const scrolled = useUi((s) => s.scrolled);
  return (
    <header className="eu-salon__header" data-scrolled={scrolled || undefined}>
      <h1 className="eu-page-title eu-salon__title">Salon</h1>
      {status && (
        <span className="eu-salon-status" data-status={status.key}>
          {status.key === 'live' ? (
            <span className="eu-live-dot" data-live aria-hidden="true" />
          ) : status.key === 'offline' ? (
            <TriangleAlert size={12} strokeWidth={2.25} aria-hidden="true" />
          ) : null}
          {status.label}
        </span>
      )}
      <HostStatus />
      <span className="eu-salon__header-end">
        <PresenceButton size={mobile ? 24 : 32} />
        {!mobile && (
          <Button variant="glass" size="sm" icon={QrIcon} onClick={() => void openInvite()}>
            Inviter
          </Button>
        )}
        <IconButton
          icon={MoreHorizontal}
          label="Plus d'actions sur le Salon"
          size={32}
          onClick={(e: MouseEvent<HTMLButtonElement>) => openMenuFromButton(e, salonMenu(e.currentTarget), 'Salon')}
        />
      </span>
    </header>
  );
}

/* ------------------------------------------------------------------------------ Bandeaux */

/** Écoute perso : grande carte « Rejoindre le Salon » (bien plus visible qu'un bandeau d'information). */
function JoinSalonCard() {
  const presence = usePresence();
  const output = useActiveOutput();
  const playing = useSalon((s) => s.session?.playback.status === 'playing');
  const track = useSalon((s) => s.session?.current?.track ?? null);
  const where = output ? ` sur ${shortOutputName(output.name)}` : '';
  const people = presence.people.length;
  return (
    <section className="eu-salon__join" aria-labelledby="eu-salon-join-title">
      <span className="eu-salon__join-icon" aria-hidden="true">
        <Headphones size={26} strokeWidth={1.75} />
      </span>
      <div className="eu-salon__join-text">
        <h2 id="eu-salon-join-title" className="eu-salon__join-title">
          Tu écoutes en perso
        </h2>
        <p className="eu-salon__join-detail">
          {track && playing ? `En ce moment${where} : ${quote(track.title)} · ${track.artist}. ` : ''}
          Rejoins le Salon pour entendre la même musique que tout le monde et piloter la file commune.
        </p>
      </div>
      {people > 0 && <AvatarStack profiles={presence.people} size={32} label={`${people} à l'écoute dans le Salon`} />}
      <Button variant="salon" icon={LogIn} className="eu-salon__join-button" onClick={() => usePlayer.getState().setContext('salon')}>
        Rejoindre le Salon
      </Button>
    </section>
  );
}

function SalonBanners() {
  const ctx = usePlayer((s) => s.context);
  const session = useSalon((s) => s.session);
  const devices = useSalon((s) => s.devices);
  const output = useActiveOutput();
  const outputPerm = useSalonCan('output');
  const speakerSinkLost = useSpeaker((s) => s.sinkLost);
  const wsOpen = useWsOpen();
  if (!session || !wsOpen) return null;
  const banners = [];
  if (ctx === 'local') banners.push(<JoinSalonCard key="local" />);
  const name = output ? shortOutputName(output.name) : 'Enceinte';
  const host = output ? (outputHostName(output.name) ?? 'son hôte') : 'son hôte';
  const other = devices.find((d) => d.online && d.id !== session.outputId);
  const switchTo = (d: OutputDevice) => async () => {
    if (await salonCommand({ type: 'output', outputId: d.id }, 'output'))
      toast({
        message: `Le Salon joue sur ${shortOutputName(d.name)}`,
        kind: 'success',
      });
  };
  const sinkLost = (session.playback.status === 'error' && session.playback.error === 'sink-lost') || (output?.id === speakerOutputId() && speakerSinkLost);
  if (session.outputState === 'offline') {
    banners.push(
      <Banner
        key="offline"
        kind="warning"
        action={
          other && outputPerm.ok
            ? {
                label: `Passer sur ${shortOutputName(other.name)}`,
                onClick: () => void switchTo(other)(),
              }
            : undefined
        }
        detail={
          <span> {output?.kind === 'cast' ? "Rallume l'enceinte." : `Allume ${quote(host)} et ouvre Eundem en Mode Enceinte.`} La file est conservée.</span>
        }
      >
        L'enceinte du Salon est hors ligne.
      </Banner>,
    );
  } else if (session.outputState === 'busy') {
    banners.push(
      <Banner
        key="busy"
        kind="warning"
        action={
          outputPerm.ok
            ? other
              ? {
                  label: `Revenir sur ${shortOutputName(other.name)}`,
                  onClick: () => void switchTo(other)(),
                }
              : output
                ? {
                    label: `Reprendre sur ${name}`,
                    onClick: () => void switchTo(output)(),
                  }
                : undefined
            : undefined
        }
        detail={<span> Le Salon est en pause.</span>}
      >
        {name} est occupée par une autre appli.
      </Banner>,
    );
  } else if (sinkLost) {
    banners.push(
      <Banner
        key="sink"
        kind="warning"
        detail={
          <span>
            {' '}
            · {name} s'est déconnectée de {host}. Le Salon est en pause.
          </span>
        }
      >
        Enceinte déconnectée
      </Banner>,
    );
  }
  if (banners.length === 0) return null;
  return <div className="eu-salon__banners">{banners}</div>;
}

/** Aucune sortie choisie : « Choisis où le Salon doit jouer » + sorties en ligne (droit `output`). */
function ChooseOutput() {
  const devices = useSalon((s) => s.devices);
  const perm = useSalonCan('output');
  const online = devices.filter((d) => d.online);
  const pick = async (d: OutputDevice) => {
    if (await salonCommand({ type: 'output', outputId: d.id }, 'output')) {
      usePlayer.getState().setContext('salon', { silent: true });
      toast({
        message: `Le Salon joue sur ${shortOutputName(d.name)}`,
        kind: 'success',
      });
    }
  };
  if (online.length === 0) {
    return (
      <div className="eu-salon__choose">
        <EmptyState
          icon={Speaker}
          title="Le Salon n'a pas d'enceinte"
          text="Choisis où le Salon doit jouer, ou active le Mode Enceinte sur le PC branché à la Hisense."
          action={{
            label: 'Écouter sur…',
            variant: 'salon',
            onClick: () =>
              useUi.getState().openOutputPicker({
                left: window.innerWidth / 2 - 20,
                top: window.innerHeight / 2 - 120,
                width: 40,
                height: 0,
              }),
          }}
        />
      </div>
    );
  }
  return (
    <section className="eu-salon__choose" aria-labelledby="eu-salon-choose-title">
      <h2 id="eu-salon-choose-title" className="eu-salon__choose-title">
        Choisis où le Salon doit jouer
      </h2>
      <div className="eu-salon__choose-list">
        {online.map((d) => {
          const Icon = d.kind === 'cast' ? Cast : d.kind === 'agent' ? Server : Speaker;
          const host = outputHostName(d.name);
          return (
            <button
              key={d.id}
              type="button"
              className="eu-output-option"
              role="button"
              data-tone="salon"
              aria-disabled={!perm.ok || undefined}
              data-tooltip={perm.ok ? undefined : perm.reason}
              onClick={() => perm.ok && void pick(d)}
            >
              <span className="eu-output-option__icon" aria-hidden="true">
                <Icon size={18} strokeWidth={1.75} />
              </span>
              <span className="eu-output-option__text">
                <span className="eu-output-option__name">{shortOutputName(d.name)}</span>
                <span className="eu-output-option__status">
                  {d.kind === 'cast' ? 'Chromecast · disponible' : `Via ${host ?? 'Mode Enceinte'} · disponible`}
                </span>
              </span>
              <span className="eu-output-option__dot" data-online aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------------- Onglets */

function SalonTabs({ mobile }: { mobile: boolean }) {
  const [tab, setTab] = useState<Tab>('queue');
  const n = useSalon((s) => s.session?.queue.length ?? 0);
  const fair = useSalon((s) => s.session?.settings.fairQueue ?? false);
  return (
    <section className="eu-salon__tabs" aria-label="File, historique et activité">
      <Segmented<Tab>
        options={[
          { value: 'queue', label: `File (${n})` },
          { value: 'history', label: 'Historique' },
          { value: 'activity', label: 'Activité' },
        ]}
        value={tab}
        onChange={setTab}
        label="Salon"
        asTabs
      />
      <div className="eu-salon__tab-body" role="tabpanel">
        {tab === 'queue' && (
          <>
            {!mobile && <SalonAdd />}
            {fair && n > 0 && <p className="eu-salon__fair">File équitable : on alterne entre les personnes</p>}
            <SalonQueueList variant="page" />
            <SalonQueueFooter />
          </>
        )}
        {tab === 'history' && <SalonHistoryList variant="page" />}
        {tab === 'activity' && <ActivityFeed variant="page" />}
      </div>
    </section>
  );
}

function openAddSheet(): void {
  void customDialog({
    title: 'Ajouter des morceaux',
    size: 'md',
    render: (close) => (
      <div className="eu-salon__add-sheet">
        <SalonAdd autoFocus onDone={() => close()} />
      </div>
    ),
  });
}

/* ---------------------------------------------------------------------------------- Vue */

export function SalonView() {
  const session = useSalon((s) => s.session);
  const current = session?.current ?? null;
  const mobile = useIsMobile();
  const wideWindow = useViewport((s) => s.width >= 1200);
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const enqueue = useSalonCan('enqueue');
  usePageArt(current?.track.coverId, current?.track.colors);
  const twoCols = !mobile && wideWindow && width >= 860;

  // Ctrl+K dans cette vue : le champ « Ajouter à la file… » plutôt que la recherche globale.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k') return;
      if (isEditableTarget(e.target) && !(e.target as Element).closest('.eu-salon-add')) return;
      if (useUi.getState().fullscreen || useUi.getState().kiosk) return;
      if (focusSalonAdd()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const noOutput = !!session && session.outputState === 'none';

  return (
    <div className="eu-page" data-route="salon">
      <div ref={ref} className="eu-salon" data-layout={twoCols ? 'wide' : 'narrow'} data-mobile={mobile || undefined}>
        <SalonHeader mobile={mobile} />
        <SalonBanners />
        {noOutput && <ChooseOutput />}
        {twoCols ? (
          <div className="eu-salon__grid">
            <div className="eu-salon__left">
              <SalonNowCard />
            </div>
            <SalonTabs mobile={false} />
          </div>
        ) : (
          <div className="eu-salon__stack">
            <SalonNowCard compact={!mobile} mobile={mobile} />
            <SalonTabs mobile={mobile} />
          </div>
        )}
        {/* Portail dans la coque `.eu-app` (qui porte --eu-chrome-bottom) : dans `.eu-page`, son `transform` d'entrée
            ferait de la page le bloc conteneur du `fixed`, et la pilule partirait sous la page. */}
        {mobile &&
          createPortal(
            <button
              type="button"
              className="eu-salon__add-pill"
              aria-disabled={!enqueue.ok || undefined}
              data-tooltip={enqueue.ok ? undefined : enqueue.reason}
              onClick={() => enqueue.ok && openAddSheet()}
            >
              <ListPlus size={18} strokeWidth={2} aria-hidden="true" />
              Ajouter des morceaux
            </button>,
            document.querySelector('.eu-app') ?? document.body,
          )}
      </div>
    </div>
  );
}
