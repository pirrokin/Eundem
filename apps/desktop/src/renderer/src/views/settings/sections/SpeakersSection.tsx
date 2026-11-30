/**
 * Réglages › Enceintes (DESIGN §6.15) : schéma « Téléphones et PC → Serveur → PC du salon → Hisense », cartes
 * `.eu-speaker-card` des sorties connues (OutputDevice : nom, type, hôte, état), « Rechercher des enceintes Cast »
 * (POST /api/devices/scan), « Ajouter par adresse IP… », « Oublier » (Cast, admin). Bloc « Mode Enceinte (ce PC) » :
 * activer, sortie audio, nom, latence, volume max., activer au démarrage, veille, protection par le code admin.
 */
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Cast, Laptop, MonitorSpeaker, Plus, Radar, Server, Smartphone, Speaker, Trash2 } from 'lucide-react';
import type { OutputDevice } from '@eundem/shared';
import { Button } from '../../../components/Button';
import { EmptyState } from '../../../components/Feedback';
import { Select, Switch } from '../../../components/Field';
import { Slider } from '../../../components/Slider';
import { listAudioOutputs, onAudioDevicesChange, supportsSinkSelection, type AudioOutput } from '../../../audio/devices';
import { api } from '../../../lib/api';
import { bridge } from '../../../lib/env';
import { errorMessage } from '../../../lib/errors';
import { count, formatPercent, formatRelative, NNBSP, quote } from '../../../lib/format';
import { qk, useDevices } from '../../../lib/queries';
import { useIsAdmin } from '../../../state/profiles';
import { useSalon } from '../../../state/salon';
import { speakerOutputId, useSpeaker } from '../../../state/speaker';
import { confirmSimple, promptDialog, toast } from '../../../state/ui';
import { ADMIN_REASON, SettingGroup, SettingRow, TextSetting } from '../parts';

const KIND_LABEL: Record<OutputDevice['kind'], string> = { client: 'Mode Enceinte', agent: 'Agent', cast: 'Chromecast' };

function Diagram({ speakerName }: { speakerName: string }) {
  const steps = [
    { icon: Smartphone, label: 'Téléphones et PC' },
    { icon: Server, label: 'Serveur' },
    { icon: Laptop, label: 'PC du salon' },
    { icon: Speaker, label: speakerName },
  ];
  return (
    <ol className="eu-settings__diagram" aria-label="Chemin du son du Salon">
      {steps.map((s, i) => (
        <li key={s.label} className="eu-settings__diagram-step">
          <span className="eu-settings__diagram-icon" aria-hidden="true">
            <s.icon size={18} strokeWidth={1.75} />
          </span>
          <span>{s.label}</span>
          {i < steps.length - 1 && <ArrowRight className="eu-settings__diagram-arrow" size={16} aria-hidden="true" />}
        </li>
      ))}
    </ol>
  );
}

function SpeakerCard({ device, active, mine }: { device: OutputDevice; active: boolean; mine: boolean }) {
  const qc = useQueryClient();
  const admin = useIsAdmin();
  const Icon = device.kind === 'cast' ? Cast : device.kind === 'agent' ? MonitorSpeaker : Speaker;
  const state = device.online ? (active ? 'Joue le Salon' : 'Disponible') : `Hors ligne · vue ${formatRelative(device.lastSeenAt)}`;
  const forget = async () => {
    const ok = await confirmSimple({
      title: `Oublier ${quote(device.name)}${NNBSP}?`,
      body: 'Elle réapparaîtra si une recherche la retrouve sur le réseau.',
      confirmLabel: 'Oublier',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.devices.remove(device.id);
      await qc.invalidateQueries({ queryKey: qk.devices() });
      toast({ message: `${quote(device.name)} oubliée`, kind: 'success' });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    }
  };
  return (
    <article className="eu-speaker-card" data-online={device.online || undefined} data-active={active || undefined} data-kind={device.kind} aria-label={device.name}>
      <span className="eu-speaker-card__icon" aria-hidden="true">
        <Icon size={20} strokeWidth={1.75} />
      </span>
      <div className="eu-speaker-card__body">
        <h3 className="eu-speaker-card__name">
          {device.name}
          {mine && <span className="eu-chip" data-kind="meta">Ce PC</span>}
        </h3>
        <p className="eu-speaker-card__meta">
          {[KIND_LABEL[device.kind], device.model, device.host, device.owner ? `connecté${NNBSP}: ${device.owner.name}` : null].filter(Boolean).join(' · ')}
        </p>
        <p className="eu-speaker-card__state" data-online={device.online || undefined}>
          <span className="eu-speaker-card__dot" aria-hidden="true" />
          {state}
        </p>
      </div>
      {device.kind === 'cast' && (
        <Button size="sm" variant="ghost" icon={Trash2} disabled={!admin} disabledReason={ADMIN_REASON} onClick={() => void forget()}>
          Oublier
        </Button>
      )}
    </article>
  );
}

function Outputs() {
  const qc = useQueryClient();
  const { data: devices } = useDevices();
  const live = useSalon((s) => s.devices);
  const outputId = useSalon((s) => s.session?.outputId ?? null);
  const [scanning, setScanning] = useState(false);
  const list = (live.length ? live : (devices ?? [])).slice().sort((a, b) => Number(b.id === outputId) - Number(a.id === outputId) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, 'fr'));
  const myId = speakerOutputId();

  const scan = async () => {
    setScanning(true);
    bridge?.discovery.refresh();
    try {
      const found = await api.devices.scan();
      qc.setQueryData(qk.devices(), found);
      toast({ message: found.length ? `${count(found.length, 'sortie trouvée', 'sorties trouvées')}` : 'Aucune enceinte Cast trouvée', kind: found.length ? 'success' : 'info' });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    } finally {
      setScanning(false);
    }
  };
  const addByIp = async () => {
    const host = await promptDialog({
      title: 'Ajouter une enceinte Cast',
      label: 'Adresse IP',
      confirmLabel: 'Ajouter',
      placeholder: '192.168.1.42',
      validate: (v) => (/^[\w.-]+(:\d+)?$/.test(v.trim()) ? null : 'Adresse invalide.'),
    });
    if (!host) return;
    try {
      const d = await api.devices.addCast({ host: host.trim() });
      await qc.invalidateQueries({ queryKey: qk.devices() });
      toast({ message: `${quote(d.name)} ajoutée`, kind: 'success' });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    }
  };

  return (
    <SettingGroup
      title="Sorties du Salon"
      kind="bare"
      description={`Le Salon joue sur une seule sortie à la fois${NNBSP}: un PC en Mode Enceinte, un agent sans écran ou une enceinte Chromecast.`}
    >
      {list.length === 0 ? (
        <EmptyState icon={Speaker} title="Aucune sortie connue" text="Active le Mode Enceinte sur le PC branché à la Hisense, ou recherche une enceinte Cast." />
      ) : (
        <div className="eu-settings__speakers">
          {list.map((d) => (
            <SpeakerCard key={d.id} device={d} active={d.id === outputId} mine={d.id === myId} />
          ))}
        </div>
      )}
      <div className="eu-settings__actions" data-align="start">
        <Button icon={Radar} loading={scanning} onClick={() => void scan()}>
          {scanning ? 'Recherche…' : 'Rechercher des enceintes Cast'}
        </Button>
        <Button variant="ghost" icon={Plus} onClick={() => void addByIp()}>
          Ajouter par adresse IP…
        </Button>
      </div>
    </SettingGroup>
  );
}

function SpeakerMode() {
  const s = useSpeaker();
  const [outputs, setOutputs] = useState<AudioOutput[]>([]);
  useEffect(() => {
    const load = () => void listAudioOutputs().then(setOutputs);
    load();
    return onAudioDevicesChange(load);
  }, []);
  const ms = (v: number) => `${Math.round(v)} ms`;
  const sinkOptions = [{ value: '', label: 'Périphérique par défaut' }, ...outputs.filter((o) => o.deviceId !== 'default').map((o) => ({ value: o.deviceId, label: o.label }))];
  if (s.sinkId && !sinkOptions.some((o) => o.value === s.sinkId)) sinkOptions.push({ value: s.sinkId, label: `${s.sinkLabel ?? 'Sortie choisie'} (absente)` });
  return (
    <SettingGroup
      title="Mode Enceinte (ce PC)"
      description="Ce PC joue le Salon pour tout le monde sur l'enceinte qui lui est branchée. Pendant ce temps, son écoute perso est coupée."
    >
      <SettingRow label="Faire de ce PC l'enceinte du Salon" help={s.enabled ? (s.registered ? 'Actif : ce PC est une sortie du Salon.' : 'Connexion au serveur…') : 'Désactivé.'} icon={Speaker}>
        <Switch label="Faire de ce PC l'enceinte du Salon" checked={s.enabled} onChange={(on) => void s.setEnabled(on)} />
      </SettingRow>
      <SettingRow label="Sortie audio" help={s.sinkLost ? `La sortie choisie a disparu (Bluetooth perdu${NNBSP}?).` : supportsSinkSelection() ? undefined : 'Choix de la sortie indisponible ici.'}>
        <Select
          label="Sortie audio"
          size="sm"
          value={s.sinkId}
          disabled={!supportsSinkSelection()}
          disabledReason="Choix de la sortie indisponible ici"
          options={sinkOptions}
          onChange={(v) => s.setOptions({ sinkId: v, sinkLabel: outputs.find((o) => o.deviceId === v)?.label ?? null })}
        />
      </SettingRow>
      <SettingRow label="Nom de l'enceinte" htmlFor="eu-set-speaker-name" help={`Affiché dans ${quote('Écouter sur')} sur tous les appareils.`}>
        <TextSetting id="eu-set-speaker-name" value={s.name} maxLength={60} placeholder="PC du salon · Hisense" onSave={(v) => s.setOptions({ name: v.trim() || 'PC du salon' })} />
      </SettingRow>
      <SettingRow label="Latence de l'enceinte" help={`${ms(s.latencyMs)} · Bluetooth${NNBSP}: souvent 150 à 250 ms. Retranchée de la position pour caler les paroles des autres.`} stack>
        <Slider label="Latence de l'enceinte" min={0} max={500} step={10} value={s.latencyMs} valueText={ms} bubble={ms} onChange={(v) => s.setOptions({ latencyMs: Math.round(v / 10) * 10 })} />
      </SettingRow>
      <SettingRow label="Volume max. de l'enceinte" help={`${formatPercent(s.maxVolume)} · le volume du Salon est mis à l'échelle sous ce plafond.`} stack>
        <Slider label="Volume max. de l'enceinte" kind="volume" min={0.1} max={1} step={0.05} value={s.maxVolume} valueText={formatPercent} bubble={formatPercent} onChange={(v) => s.setOptions({ maxVolume: Math.round(v * 100) / 100 })} />
      </SettingRow>
      <SettingRow label="Activer au démarrage" help="Le Mode Enceinte reprend dès qu'Eundem démarre.">
        <Switch label="Activer au démarrage" checked={s.autoStart} onChange={(on) => s.setOptions({ autoStart: on })} />
      </SettingRow>
      {bridge && (
        <SettingRow label="Empêcher la mise en veille pendant le Salon" help="Toujours actif pendant la lecture.">
          <Switch label="Empêcher la mise en veille pendant le Salon" checked={s.keepAwake} onChange={(on) => s.setOptions({ keepAwake: on })} />
        </SettingRow>
      )}
      <SettingRow label="Protéger la sortie du Mode Enceinte par le code admin" help="Évite qu'un invité coupe la musique du Salon par erreur.">
        <Switch label="Protéger la sortie du Mode Enceinte par le code admin" checked={s.pinProtect} onChange={(on) => s.setOptions({ pinProtect: on })} />
      </SettingRow>
    </SettingGroup>
  );
}

export function SpeakersSection() {
  const outputName = useSalon((s) => {
    const id = s.session?.outputId;
    return s.devices.find((d) => d.id === id)?.name ?? null;
  });
  const short = outputName?.split('·').pop()?.trim() || 'Hisense';
  return (
    <>
      <SettingGroup title="Comment ça marche" kind="bare">
        <Diagram speakerName={short} />
      </SettingGroup>
      <Outputs />
      <SpeakerMode />
    </>
  );
}
