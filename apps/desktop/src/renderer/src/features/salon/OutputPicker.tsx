/**
 * Sélecteur « Écouter sur » `.eu-output-picker` (DESIGN §7.3) — popover 340 px ancré à la pastille de contexte ou au
 * bouton de sortie (Ctrl+Maj+O) : `useUi().outputPicker` = rectangle d'ancrage.
 *  SUR CET APPAREIL : Ce PC (écoute perso) + « › » périphériques audio (setSinkId) ; désactivé en Mode Enceinte.
 *  SALON · FILE COMMUNE : les sorties `OutputDevice[]` ; la sortie qui joue = rejoindre ; une autre sortie = deux choix
 *  en ligne « Rejoindre le Salon (reste sur Hisense) » / « Déplacer le Salon ici… » (droit `output`, confirmation §10.5
 *  si quelqu'un d'autre écoute) ; aucune sortie choisie = la désigner directement.
 *  Mode Enceinte (appli Windows) et « Gérer les enceintes… ». Clavier : ↑/↓, Entrée, →/← (sous-liste), Échap.
 */
import './salon-features.css';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRightLeft, Cast, Check, ChevronLeft, ChevronRight, Headphones, Laptop, LogIn, MonitorSpeaker, Server, Settings2, Smartphone, Speaker } from 'lucide-react';
import type { OutputDevice } from '@eundem/shared';
import { Switch } from '../../components/Field';
import { listAudioOutputs, onAudioDevicesChange, supportsSinkSelection, type AudioOutput } from '../../audio/devices';
import { cx } from '../../lib/dom';
import { bridge, clientPlatform, thisDeviceLabel } from '../../lib/env';
import { formatRelative, quote } from '../../lib/format';
import { navigate } from '../../lib/navigation';
import type { AnchorRect } from '../../lib/ui-types';
import { useWsOpen } from '../../state/connection';
import { salonCommand, usePlayer } from '../../state/player';
import { outputHostName, presenceOf, shortOutputName, useSalon, useSalonCan } from '../../state/salon';
import { useSpeaker } from '../../state/speaker';
import { useMonitor } from '../../state/monitor';
import { confirmDialog, toast, useUi } from '../../state/ui';
import { othersListening } from './Presence';

export interface OutputPickerProps {
  anchor: AnchorRect;
  onClose: () => void;
}

const SPEAKER_BLOCK_REASON = 'Indisponible : Mode Enceinte actif';

function deviceIcon(d: OutputDevice) {
  if (d.kind === 'cast') return Cast;
  if (d.kind === 'agent') return Server;
  if (d.platform === 'mobile') return Smartphone;
  return Speaker;
}

/** État affiché sous le nom d'une sortie du Salon (ou la raison de l'indisponibilité, en `--eu-warning`). */
function deviceStatus(d: OutputDevice, active: boolean, opts: { outputState: string; sinkLost: boolean; listeners: number }): { text: string; warning?: boolean } {
  const host = outputHostName(d.name);
  const via = d.kind === 'cast' ? 'Chromecast' : host ? `Via ${host}` : d.kind === 'agent' ? 'Agent sans écran' : 'Mode Enceinte';
  if (active) {
    if (opts.outputState === 'offline' || !d.online) return { text: 'Hôte hors ligne · la file est conservée', warning: true };
    if (opts.outputState === 'busy') return { text: 'Occupée par une autre appli', warning: true };
    if (opts.sinkLost) return { text: `Enceinte déconnectée${host ? ` de ${host}` : ''}`, warning: true };
    return { text: `${via} · ${opts.listeners} à l'écoute` };
  }
  if (!d.online) {
    return d.kind === 'cast'
      ? { text: 'Introuvable sur le réseau', warning: true }
      : { text: `Hors ligne · vue ${formatRelative(d.lastSeenAt)}`, warning: true };
  }
  return { text: `${via} · disponible` };
}

export function OutputPicker({ anchor, onClose }: OutputPickerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const ctx = usePlayer((s) => s.context);
  const sinkId = usePlayer((s) => s.sinkId);
  const session = useSalon((s) => s.session);
  const devices = useSalon((s) => s.devices);
  const wsOpen = useWsOpen();
  const speaker = useSpeaker((s) => s.enabled);
  const speakerSinkLost = useSpeaker((s) => s.sinkLost);
  const outputPerm = useSalonCan('output');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [sinks, setSinks] = useState<AudioOutput[] | null>(null);
  const [view, setView] = useState<'main' | 'sinks'>('main');
  const [pos, setPos] = useState(() => ({ left: Math.min(Math.max(8, anchor.left + anchor.width / 2 - 170), window.innerWidth - 348), top: anchor.top + anchor.height + 8 }));

  // Place le popover sous l'ancre, ou au-dessus s'il déborde (barre de lecture en bas).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const w = el.offsetWidth;
    const left = Math.min(Math.max(8, anchor.left + anchor.width / 2 - w / 2), window.innerWidth - w - 8);
    let top = anchor.top + anchor.height + 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, anchor.top - h - 8);
    el.style.transformOrigin = top < anchor.top ? 'bottom center' : 'top center';
    setPos({ left, top });
  }, [anchor, view, expanded, devices.length]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      // Un dialogue (« Déplacer le Salon sur … ? ») ou un menu ouvert par-dessus garde son Échap (§10.5).
      if (document.querySelector('dialog.eu-dialog[open]') || useUi.getState().menu) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || (!e.target.closest('.eu-output-picker') && !e.target.closest('.eu-dialog, .eu-scrim'))) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [onClose]);

  // Focus initial : l'option cochée, sinon la première.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const target = el.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ?? el.querySelector<HTMLElement>('[role^="menuitem"]');
    target?.focus();
  }, [view]);

  useEffect(() => {
    if (view !== 'sinks') return;
    const load = () => void listAudioOutputs().then(setSinks);
    load();
    return onAudioDevicesChange(load);
  }, [view]);

  const salonOutputId = session?.outputId ?? null;
  const outputState = session?.outputState ?? 'none';
  const sinkLost = session?.playback.status === 'error' && session.playback.error === 'sink-lost';
  const listeners = presenceOf(session).people.length;
  const activeName = shortOutputName(devices.find((d) => d.id === salonOutputId)?.name ?? null);

  const choose = (fn: () => unknown) => {
    void Promise.resolve(fn()).then(() => onClose());
  };

  const pickLocal = () => {
    if (speaker) return;
    choose(() => usePlayer.getState().setContext('local'));
  };

  const joinSalon = () => choose(() => usePlayer.getState().setContext('salon'));

  const designate = async (d: OutputDevice) => {
    if (!outputPerm.ok) {
      toast({ message: outputPerm.reason ?? 'Action non autorisée.', kind: 'error' });
      return;
    }
    if (await salonCommand({ type: 'output', outputId: d.id }, 'output')) {
      usePlayer.getState().setContext('salon', { silent: true });
      toast({ message: `Le Salon joue sur ${shortOutputName(d.name)}`, kind: 'success' });
    }
  };

  const moveHere = async (d: OutputDevice) => {
    if (!outputPerm.ok) return;
    if (othersListening() > 0) {
      const choice = await confirmDialog({
        title: `Déplacer le Salon sur ${shortOutputName(d.name)} ?`,
        body: `La musique s'arrête sur ${activeName} et reprend au même endroit sur ${shortOutputName(d.name)}, pour tout le monde.`,
        actions: [{ id: 'move', label: 'Déplacer', variant: 'accent' }],
      });
      if (choice !== 'move') return;
    }
    await designate(d);
  };

  const pickDevice = (d: OutputDevice) => {
    if (d.id === salonOutputId) {
      joinSalon();
      return;
    }
    if (!salonOutputId || outputState === 'none') {
      if (!d.online) return;
      choose(() => designate(d));
      return;
    }
    setExpanded((cur) => (cur === d.id ? null : d.id));
  };

  const pickSink = async (s: AudioOutput) => {
    const ok = await usePlayer.getState().setSinkId(s.deviceId === 'default' ? '' : s.deviceId);
    if (!ok) toast({ message: `Impossible d'utiliser ${quote(s.label)}.`, kind: 'error' });
    else {
      usePlayer.getState().setContext('local', { silent: true });
      onClose();
    }
  };

  /* --------------------------------------------------------------------------- Clavier */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"]), [role="switch"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
      items[next]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
    } else if (e.key === 'ArrowRight' && (document.activeElement as HTMLElement | null)?.dataset.sinks) {
      e.preventDefault();
      setView('sinks');
    } else if (e.key === 'ArrowLeft' && view === 'sinks') {
      e.preventDefault();
      setView('main');
    }
  };

  const localSink = sinkId ? (sinks?.find((s) => s.deviceId === sinkId)?.label ?? 'Sortie choisie') : 'Périphérique par défaut';
  const LocalIcon = clientPlatform() === 'mobile' ? Smartphone : Laptop;
  const canChooseSink = supportsSinkSelection() && clientPlatform() !== 'mobile';

  return (
    <div
      ref={ref}
      className="eu-output-picker"
      role="dialog"
      aria-label="Écouter sur"
      data-view={view}
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={onKeyDown}
    >
      {view === 'sinks' ? (
        <>
          <button type="button" className="eu-output-picker__back" role="menuitem" onClick={() => setView('main')}>
            <ChevronLeft size={16} strokeWidth={2} aria-hidden="true" />
            <span>SORTIE AUDIO DE {thisDeviceLabel().toUpperCase()}</span>
          </button>
          <div role="menu" aria-label="Périphériques audio">
            {sinks === null && <p className="eu-output-picker__note">Recherche des périphériques…</p>}
            {sinks?.length === 0 && <p className="eu-output-picker__note">Aucun périphérique audio trouvé.</p>}
            {sinks?.map((s) => {
              const checked = (sinkId || 'default') === s.deviceId || (!sinkId && s.deviceId === 'default');
              return (
                <button key={s.deviceId} type="button" role="menuitemradio" aria-checked={checked} className="eu-output-picker__sink" onClick={() => void pickSink(s)}>
                  <Headphones size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span>{s.label}</span>
                  {checked && <Check size={16} strokeWidth={2} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <p className="eu-menu__label eu-output-picker__title">ÉCOUTER SUR</p>
          <p className="eu-menu__label">SUR CET APPAREIL</p>
          <div role="menu" aria-label="Sur cet appareil">
            <OptionRow
              icon={LocalIcon}
              name={thisDeviceLabel()}
              status={speaker ? { text: SPEAKER_BLOCK_REASON, warning: true } : { text: `Écoute perso · ${localSink}` }}
              checked={ctx === 'local'}
              disabled={speaker}
              disabledReason={SPEAKER_BLOCK_REASON}
              tone="accent"
              onSelect={pickLocal}
              trailing={
                canChooseSink && !speaker ? (
                  <button
                    type="button"
                    className="eu-output-option__more"
                    aria-label="Choisir le périphérique audio"
                    data-tooltip="Périphérique audio"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.stopPropagation();
                      setView('sinks');
                    }}
                  >
                    <ChevronRight size={16} strokeWidth={2} aria-hidden="true" />
                  </button>
                ) : null
              }
              sinks={canChooseSink && !speaker}
            />
          </div>
          <p className="eu-menu__label" data-tone="salon">
            SALON · FILE COMMUNE
          </p>
          <div role="menu" aria-label="Salon, file commune">
            {!wsOpen && <p className="eu-output-picker__note" data-tone="warning">Serveur injoignable : les sorties du Salon sont indisponibles.</p>}
            {wsOpen && devices.length === 0 && (
              <p className="eu-output-picker__note">Aucune enceinte. Active le Mode Enceinte sur le PC branché à l'enceinte, ou ajoute une enceinte Chromecast dans les réglages.</p>
            )}
            {devices.map((d) => {
              const active = d.id === salonOutputId;
              const status = deviceStatus(d, active, { outputState, sinkLost: active && (sinkLost || (speaker && speakerSinkLost)), listeners });
              const isExpanded = expanded === d.id && !active;
              const unavailable = !active && !d.online;
              const noOutputYet = !salonOutputId || outputState === 'none';
              return (
                <div key={d.id} className="eu-output-picker__group" data-expanded={isExpanded || undefined}>
                  <OptionRow
                    icon={deviceIcon(d)}
                    name={shortOutputName(d.name)}
                    status={status}
                    checked={ctx === 'salon' && active}
                    tone="salon"
                    online={active ? outputState === 'ready' || outputState === 'connecting' : d.online}
                    playing={active && outputState === 'ready'}
                    disabled={!wsOpen || unavailable || (noOutputYet && !outputPerm.ok)}
                    disabledReason={!wsOpen ? 'Serveur injoignable' : unavailable ? status.text : outputPerm.reason}
                    expanded={!active && !noOutputYet ? isExpanded : undefined}
                    onSelect={() => pickDevice(d)}
                  />
                  {isExpanded && (
                    <div className="eu-output-picker__choices" role="group" aria-label={`Choix pour ${shortOutputName(d.name)}`}>
                      <button type="button" role="menuitem" className="eu-output-picker__choice" onClick={joinSalon}>
                        <LogIn size={16} strokeWidth={1.75} aria-hidden="true" />
                        <span>Rejoindre le Salon (reste sur {activeName})</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="eu-output-picker__choice"
                        aria-disabled={!outputPerm.ok || undefined}
                        data-tooltip={outputPerm.ok ? undefined : outputPerm.reason}
                        onClick={() => outputPerm.ok && choose(() => moveHere(d))}
                      >
                        <ArrowRightLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                        <span>Déplacer le Salon ici…</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {wsOpen && devices.length > 0 && <ListenHereRow />}
          {bridge && (
            <div className="eu-output-picker__speaker">
              <MonitorSpeaker size={18} strokeWidth={1.75} aria-hidden="true" />
              <span className="eu-output-picker__speaker-text">
                <span className="eu-output-picker__speaker-name">Mode Enceinte</span>
                <span className="eu-output-picker__speaker-status">
                  {speaker ? `${thisDeviceLabel()} joue le Salon` : `${thisDeviceLabel()} devient une enceinte du Salon`}
                </span>
              </span>
              {speaker && (
                <button
                  type="button"
                  className="eu-btn"
                  data-variant="ghost"
                  data-size="sm"
                  onClick={() => {
                    onClose();
                    useUi.getState().setKiosk(true);
                  }}
                >
                  <span className="eu-btn__label">Écran</span>
                </button>
              )}
              <Switch checked={speaker} label="Mode Enceinte" onChange={(on) => void useSpeaker.getState().setEnabled(on)} />
            </div>
          )}
          <div className="eu-menu__separator" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="eu-output-picker__manage"
            onClick={() => {
              onClose();
              navigate('/settings/enceintes');
            }}
          >
            <Settings2 size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>Gérer les enceintes…</span>
          </button>
        </>
      )}
    </div>
  );
}

interface OptionRowProps {
  icon: typeof Speaker;
  name: string;
  status: { text: string; warning?: boolean };
  checked: boolean;
  tone: 'accent' | 'salon';
  online?: boolean;
  playing?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  expanded?: boolean;
  trailing?: ReactNode;
  sinks?: boolean;
  onSelect: () => void;
}

function OptionRow({ icon: Icon, name, status, checked, tone, online, playing, disabled, disabledReason, expanded, trailing, sinks, onSelect }: OptionRowProps) {
  return (
    <div className="eu-output-option__wrap">
      <button
        type="button"
        role="menuitemradio"
        className={cx('eu-output-option')}
        aria-checked={checked}
        aria-disabled={disabled || undefined}
        aria-expanded={expanded}
        data-tone={tone}
        data-sinks={sinks || undefined}
        data-tooltip={disabled ? disabledReason : undefined}
        onClick={() => !disabled && onSelect()}
      >
        <span className="eu-output-option__icon" aria-hidden="true">
          <Icon size={18} strokeWidth={1.75} />
        </span>
        <span className="eu-output-option__text">
          <span className="eu-output-option__name">{name}</span>
          <span className="eu-output-option__status" data-warning={status.warning || undefined}>
            {status.text}
          </span>
        </span>
        {playing && <span className="eu-output-option__here">joue ici</span>}
        {online !== undefined && <span className="eu-output-option__dot" data-online={online || undefined} aria-label={online ? 'en ligne' : 'hors ligne'} />}
      </button>
      {trailing}
    </div>
  );
}

/**
 * « Écouter aussi ici » : cet appareil suit le Salon en plus de l'enceinte (ex. casque branché à ce PC), sur le
 * périphérique de l'écoute perso. Activer rejoint le Salon.
 */
function ListenHereRow() {
  const on = useMonitor((s) => s.enabled);
  const sinkId = usePlayer((s) => s.sinkId);
  const status = useMonitor((s) => s.status);
  const volume = useMonitor((s) => s.volume);
  const where = sinkId && sinkId !== 'default' ? 'sur le périphérique choisi' : 'sur la sortie audio par défaut';
  return (
    <div className="eu-output-picker__speaker" data-tone="salon">
      <Headphones size={18} strokeWidth={1.75} aria-hidden="true" />
      <span className="eu-output-picker__speaker-text">
        <span className="eu-output-picker__speaker-name">Écouter aussi ici</span>
        <span className="eu-output-picker__speaker-status">
          {on ? (status === 'playing' ? `Le Salon joue aussi ${where}` : `Suit le Salon ${where}`) : "En plus de l'enceinte, dans ton casque"}
        </span>
      </span>
      <Switch
        checked={on}
        label="Écouter aussi ici"
        onChange={(v) => {
          useMonitor.getState().setEnabled(v);
          if (v) usePlayer.getState().setContext('salon', { silent: true });
        }}
      />
      {on && (
        <input
          className="eu-output-picker__listen-volume"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          aria-label="Volume de cette écoute"
          onChange={(e) => useMonitor.getState().setVolume(Number(e.target.value))}
        />
      )}
    </div>
  );
}
