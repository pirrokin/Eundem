/**
 * Réglages › Stockage (admin, DESIGN §6.15) : une carte `.eu-storage-zone` par zone (GET /api/zones) — nom, chemin,
 * indication d'accès (`\\192.168.1.67\kinam\Musique`, « Copier »), statut `ok|missing|unreadable|scanning|disabled`
 * (« missing » = partage non monté : marche à suivre), morceaux · taille · espace libre, dernière analyse, « Analyser
 * maintenant », progression du scan (messages WS « scan »), zone d'envoi par défaut, rangement des envois, modifier,
 * activer / désactiver, retirer ; « Ajouter une zone… » avec l'explorateur de dossiers du serveur.
 */
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CircleAlert,
  CircleCheck,
  CircleSlash,
  Copy,
  FolderSearch,
  HardDrive,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Plus,
  ScanSearch,
  Trash2,
  Upload,
} from 'lucide-react';
import type { CreateZoneBody, ScanStatus, Zone } from '@eundem/shared';
import { Button, IconButton } from '../../../components/Button';
import { EmptyState, SkeletonRows } from '../../../components/Feedback';
import { Switch } from '../../../components/Field';
import { openMenuFromButton } from '../../../components/Menu';
import { api } from '../../../lib/api';
import { copyText } from '../../../lib/dom';
import { errorMessage } from '../../../lib/errors';
import { count, formatBytes, formatNumber, formatRelative, NNBSP, quote, tracksLabel } from '../../../lib/format';
import { qk, useScanStatus, useZones } from '../../../lib/queries';
import { SEPARATOR, type MenuItem } from '../../../lib/ui-types';
import { useIsAdmin } from '../../../state/profiles';
import { confirmDialog, customDialog, toast } from '../../../state/ui';
import { browseServerFolder } from '../../../features/settings/FolderBrowser';
import { ADMIN_REASON, AdminNotice, SettingGroup } from '../parts';

const STATUS: Record<Zone['status'], { label: string; icon: typeof CircleCheck }> = {
  ok: { label: 'Disponible', icon: CircleCheck },
  missing: { label: 'Introuvable', icon: CircleAlert },
  unreadable: { label: 'Illisible', icon: CircleAlert },
  scanning: { label: 'Analyse en cours', icon: LoaderCircle },
  disabled: { label: 'Désactivée', icon: CircleSlash },
};

const PHASES: Record<ScanStatus['phase'], string> = {
  idle: 'En attente',
  listing: 'Liste des fichiers…',
  reading: 'Lecture des tags…',
  cleaning: 'Nettoyage…',
};

function ScanProgress({ status }: { status: ScanStatus }) {
  const ratio = status.total > 0 ? Math.min(1, status.processed / status.total) : 0;
  return (
    <div className="eu-storage-zone__scan" role="status" aria-live="polite">
      <div className="eu-storage-zone__scan-head">
        <span>
          {PHASES[status.phase]} {status.total > 0 && `${formatNumber(status.processed)} / ${formatNumber(status.total)}`}
        </span>
        <span>{`Nouveaux ${status.added} · Modifiés ${status.updated} · Retirés ${status.removed} · Erreurs ${status.errors}`}</span>
      </div>
      <div className="eu-storage-zone__bar" data-indeterminate={status.total === 0 || undefined} style={{ ['--eu-ratio' as string]: ratio }} aria-hidden="true">
        <span />
      </div>
      {status.currentFile && <span className="eu-storage-zone__file">{status.currentFile}</span>}
    </div>
  );
}

function ZoneForm({ zone, close }: { zone: Zone | null; close: (v?: boolean) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(zone?.name ?? '');
  const [path, setPath] = useState(zone?.path ?? '');
  const [hint, setHint] = useState(zone?.accessHint ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !path.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const body: CreateZoneBody = { name: name.trim(), path: path.trim(), accessHint: hint.trim() || null };
      if (zone) await api.zones.update(zone.id, body);
      else await api.zones.create(body);
      await qc.invalidateQueries({ queryKey: qk.zones() });
      toast({ message: zone ? `Zone ${quote(body.name)} modifiée` : `Zone ${quote(body.name)} ajoutée`, kind: 'success', description: zone ? undefined : 'Analyse en cours…' });
      close(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="eu-settings__dialog-form" onSubmit={submit}>
      <label className="eu-field">
        <span className="eu-field__label">Nom</span>
        <input data-autofocus className="eu-input" value={name} maxLength={60} placeholder="Musique" onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="eu-field">
        <span className="eu-field__label">Dossier sur le serveur</span>
        <div className="eu-settings__inline-field">
          <input className="eu-input" data-mono aria-label="Dossier sur le serveur" value={path} spellCheck={false} placeholder="/srv/musique" onChange={(e) => setPath(e.target.value)} />
          <Button
            type="button"
            size="sm"
            icon={FolderSearch}
            onClick={async () => {
              const p = await browseServerFolder(path || undefined);
              if (p) {
                setPath(p);
                if (!name.trim()) setName(p.split(/[\\/]/).filter(Boolean).pop() ?? '');
              }
            }}
          >
            Parcourir…
          </Button>
        </div>
      </div>
      <label className="eu-field">
        <span className="eu-field__label">Indication d'accès (facultatif)</span>
        <input className="eu-input" data-mono value={hint} spellCheck={false} placeholder="\\192.168.1.67\kinam\Musique" onChange={(e) => setHint(e.target.value)} />
        <span className="eu-settings__field-help">Montrée à tous pour savoir où copier des fichiers (partage réseau).</span>
      </label>
      {error && (
        <span className="eu-field__error" role="alert">
          {error}
        </span>
      )}
      <div className="eu-settings__dialog-actions">
        <span className="eu-settings__spacer" />
        <Button type="button" variant="glass" onClick={() => close(false)}>
          Annuler
        </Button>
        <Button type="submit" variant="accent" loading={busy} disabled={!name.trim() || !path.trim()}>
          {zone ? 'Enregistrer' : 'Ajouter la zone'}
        </Button>
      </div>
    </form>
  );
}

function openZoneForm(zone: Zone | null) {
  void customDialog<boolean>({ title: zone ? `Modifier ${quote(zone.name)}` : 'Ajouter une zone', size: 'md', render: (close) => <ZoneForm zone={zone} close={close} /> });
}

function ZoneCard({ zone, scan }: { zone: Zone; scan: ScanStatus | null }) {
  const qc = useQueryClient();
  const admin = useIsAdmin();
  const [busy, setBusy] = useState(false);
  const scanning = !!scan?.running && zone.enabled && (scan.zoneId === zone.id || scan.zoneId === null);
  const status = scanning ? 'scanning' : zone.status;
  const S = STATUS[status];
  const patch = async (body: Parameters<typeof api.zones.update>[1], ok?: string) => {
    try {
      await api.zones.update(zone.id, body);
      await qc.invalidateQueries({ queryKey: qk.zones() });
      if (ok) toast({ message: ok, kind: 'success' });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    }
  };
  const scanNow = async () => {
    setBusy(true);
    try {
      const st = await api.zones.scan(zone.id);
      qc.setQueryData(qk.scan(), st);
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    const r = await confirmDialog({
      title: `Retirer la zone ${quote(zone.name)}${NNBSP}?`,
      body: `Les fichiers restent sur le disque${NNBSP}; ils disparaissent seulement de la bibliothèque.`,
      actions: [{ id: 'ok', label: 'Retirer', variant: 'danger' }],
    });
    if (r !== 'ok') return;
    try {
      await api.zones.remove(zone.id);
      await qc.invalidateQueries({ queryKey: qk.zones() });
      toast({ message: `Zone ${quote(zone.name)} retirée`, kind: 'success' });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    }
  };
  const copyHint = async () => {
    if (zone.accessHint && (await copyText(zone.accessHint))) toast({ message: 'Chemin copié', kind: 'success' });
  };
  const reason = admin ? undefined : ADMIN_REASON;
  const menu = (): MenuItem[] => [
    { label: 'Analyser maintenant', icon: ScanSearch, onSelect: () => void scanNow(), disabled: !admin || !zone.enabled, disabledReason: reason ?? 'Zone désactivée' },
    { label: "Définir comme zone d'envoi", icon: Upload, onSelect: () => void patch({ isUploadTarget: true }, `Les envois iront dans ${quote(zone.name)}`), disabled: !admin || zone.isUploadTarget, disabledReason: reason ?? "Déjà la zone d'envoi" },
    { label: 'Copier le chemin réseau', icon: Copy, onSelect: () => void copyHint(), disabled: !zone.accessHint, disabledReason: "Aucune indication d'accès" },
    { label: 'Modifier…', icon: Pencil, onSelect: () => openZoneForm(zone), disabled: !admin, disabledReason: reason },
    { label: zone.enabled ? 'Désactiver' : 'Activer', onSelect: () => void patch({ enabled: !zone.enabled }), disabled: !admin, disabledReason: reason },
    SEPARATOR,
    { label: 'Retirer la zone…', icon: Trash2, danger: true, onSelect: () => void remove(), disabled: !admin, disabledReason: reason },
  ];
  const free = zone.freeBytes !== null ? `${formatBytes(zone.freeBytes)} libres` : null;
  return (
    <article className="eu-storage-zone" data-status={status} aria-label={`Zone ${zone.name}`}>
      <header className="eu-storage-zone__head">
        <span className="eu-storage-zone__icon" aria-hidden="true">
          <HardDrive size={20} strokeWidth={1.75} />
        </span>
        <div className="eu-storage-zone__titles">
          <h3 className="eu-storage-zone__name">
            {zone.name}
            {zone.isUploadTarget && (
              <span className="eu-chip" data-kind="meta">
                <Upload size={12} strokeWidth={2} aria-hidden="true" />
                Zone d'envoi
              </span>
            )}
          </h3>
          <code className="eu-storage-zone__path">{zone.path}</code>
        </div>
        <span className="eu-storage-zone__status" data-status={status}>
          <S.icon size={14} strokeWidth={2.25} aria-hidden="true" />
          {S.label}
        </span>
        <IconButton icon={MoreHorizontal} label={`Plus d'options pour ${zone.name}`} size={32} onClick={(e) => openMenuFromButton(e, menu(), zone.name)} />
      </header>

      {zone.status === 'missing' && !scanning && (
        <div className="eu-storage-zone__problem" role="alert">
          <strong>Zone {quote(zone.name)} introuvable (NAS éteint ou partage non monté{NNBSP}?).</strong> Ses morceaux restent dans la bibliothèque. Allume le NAS et
          remonte le partage sur le serveur, puis lance «{NNBSP}Analyser maintenant{NNBSP}». Si le dossier a changé de place, réenregistre son chemin avec
          «{NNBSP}Modifier…{NNBSP}».
          <div className="eu-storage-zone__problem-actions">
            <Button size="sm" icon={Pencil} disabled={!admin} disabledReason={reason} onClick={() => openZoneForm(zone)}>
              Réenregistrer le chemin…
            </Button>
          </div>
        </div>
      )}
      {zone.status === 'unreadable' && !scanning && (
        <div className="eu-storage-zone__problem" role="alert">
          <strong>Le serveur ne peut pas lire ce dossier.</strong> Vérifie les droits d'accès du compte qui fait tourner Eundem.
          {zone.lastScanError && <code className="eu-storage-zone__path">{zone.lastScanError}</code>}
        </div>
      )}

      <dl className="eu-storage-zone__stats">
        <div>
          <dt>Morceaux</dt>
          <dd>{formatNumber(zone.trackCount)}</dd>
        </div>
        <div>
          <dt>Taille</dt>
          <dd>{formatBytes(zone.sizeBytes)}</dd>
        </div>
        <div>
          <dt>Espace libre</dt>
          <dd>{free ?? '—'}</dd>
        </div>
        <div>
          <dt>Dernière analyse</dt>
          <dd>{zone.lastScanAt ? formatRelative(zone.lastScanAt) : 'Jamais'}</dd>
        </div>
      </dl>
      {zone.totalBytes && zone.freeBytes !== null ? (
        <div className="eu-storage-zone__bar" data-kind="disk" style={{ ['--eu-ratio' as string]: 1 - zone.freeBytes / zone.totalBytes }} aria-hidden="true">
          <span />
        </div>
      ) : null}

      {zone.accessHint && (
        <div className="eu-storage-zone__hint">
          <span className="eu-storage-zone__hint-label">Pour ajouter des fichiers depuis un PC{NNBSP}:</span>
          <code className="eu-storage-zone__hint-path">{zone.accessHint}</code>
          <Button size="sm" variant="ghost" icon={Copy} onClick={() => void copyHint()}>
            Copier
          </Button>
        </div>
      )}

      {scanning && scan && <ScanProgress status={scan} />}
      {!scanning && scan && scan.zoneId === zone.id && scan.finishedAt && scan.finishedAt > Date.now() - 10 * 60_000 && (
        <p className="eu-storage-zone__last">
          {`Dernière analyse${NNBSP}: nouveaux ${scan.added} · modifiés ${scan.updated} · retirés ${scan.removed} · erreurs ${scan.errors}`}
        </p>
      )}

      <footer className="eu-storage-zone__actions">
        <label className="eu-storage-zone__toggle">
          <Switch
            label="Ranger les envois (Artiste/Album/NN Titre)"
            checked={zone.organizeUploads}
            disabled={!admin}
            disabledReason={reason}
            onChange={(on) => void patch({ organizeUploads: on })}
          />
          <span>Ranger les envois (Artiste/Album/NN Titre)</span>
        </label>
        <span className="eu-settings__spacer" />
        <Button size="sm" icon={ScanSearch} loading={busy} disabled={!admin || !zone.enabled || scanning} disabledReason={reason ?? (scanning ? 'Analyse en cours' : 'Zone désactivée')} onClick={() => void scanNow()}>
          Analyser maintenant
        </Button>
      </footer>
    </article>
  );
}

export function StorageSection() {
  const admin = useIsAdmin();
  const { data: zones, isLoading, error } = useZones();
  const { data: scan } = useScanStatus();
  const target = zones?.find((z) => z.isUploadTarget);
  const total = zones?.reduce((n, z) => n + z.trackCount, 0) ?? 0;
  return (
    <>
      <AdminNotice what="les zones de stockage" />
      <SettingGroup
        title="Zones de stockage"
        kind="bare"
        description={zones ? `${count(zones.length, 'zone', 'zones')} · ${tracksLabel(total)}${target ? ` · envois dans ${quote(target.name)}` : ''}` : undefined}
      >
        {isLoading ? (
          <SkeletonRows rows={3} />
        ) : error ? (
          <p className="eu-field__error" role="alert">
            {errorMessage(error)}
          </p>
        ) : zones && zones.length > 0 ? (
          <div className="eu-settings__zones">
            {zones.map((z) => (
              <ZoneCard key={z.id} zone={z} scan={scan ?? null} />
            ))}
          </div>
        ) : (
          <EmptyState icon={HardDrive} title="Aucune zone" text="Ajoute le dossier où se trouve ta musique sur le serveur." />
        )}
        <div className="eu-settings__actions" data-align="start">
          <Button icon={Plus} disabled={!admin} disabledReason={ADMIN_REASON} onClick={() => openZoneForm(null)}>
            Ajouter une zone…
          </Button>
          <Button
            variant="ghost"
            icon={ScanSearch}
            disabled={!admin || !!scan?.running}
            disabledReason={!admin ? ADMIN_REASON : 'Analyse en cours'}
            onClick={async () => {
              try {
                await api.library.scan();
              } catch (err) {
                toast({ message: errorMessage(err), kind: 'error' });
              }
            }}
          >
            Tout analyser
          </Button>
        </div>
      </SettingGroup>
    </>
  );
}
