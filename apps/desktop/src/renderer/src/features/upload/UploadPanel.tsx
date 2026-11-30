/**
 * Panneau d'envoi `.eu-upload-tray` (DESIGN §8.2) : consomme `useUi().uploadRequest` (+ `uploadToSalon`) puis
 * `clearUploadRequest()`. En-tête « Envoi de 12 fichiers · 3 restants » + barre globale 3 px + « Annuler » ; choix de la
 * zone de destination ; lignes `.eu-upload-item` de 44 px (nom, taille, barre 4 px, état « En attente » · « 45 % ·
 * 2,1 Mo/s » · « Analyse… » · « Ajouté » · « Doublon ignoré » · « Refusé (format) » · « Échec » + « Réessayer ») ;
 * replié automatiquement 3 s après la fin : « 12 morceaux ajoutés · Voir ».
 */
import { useEffect, useMemo } from 'react';
import { ChevronDown, ChevronUp, CircleCheck, CircleX, Copy, HardDrive, LoaderCircle, RotateCw, Speaker, Upload, X } from 'lucide-react';
import { Button, IconButton } from '../../components/Button';
import { Select } from '../../components/Field';
import { count, formatBytes, formatNumber, NNBSP } from '../../lib/format';
import { navigate } from '../../lib/navigation';
import { useZones } from '../../lib/queries';
import { useProfiles } from '../../state/profiles';
import { useUi } from '../../state/ui';
import { useUploads, type UploadItem } from './store';
import './upload.css';

function statusText(i: UploadItem): string {
  switch (i.status) {
    case 'waiting':
      return 'En attente';
    case 'uploading': {
      const pct = Math.round((i.loaded / Math.max(1, i.file.size)) * 100);
      return i.speed > 0 ? `${pct}${NNBSP}% · ${formatBytes(i.speed)}/s` : `${pct}${NNBSP}%`;
    }
    case 'analysing':
      return 'Analyse…';
    case 'added':
      return 'Ajouté';
    case 'duplicate':
      return 'Doublon ignoré';
    case 'rejected':
      return i.message === 'Refusé (format)' || !i.message ? 'Refusé (format)' : 'Refusé';
    case 'cancelled':
      return 'Annulé';
    default:
      return 'Échec';
  }
}

function ItemIcon({ status }: { status: UploadItem['status'] }) {
  if (status === 'added') return <CircleCheck size={16} strokeWidth={2} aria-hidden="true" />;
  if (status === 'duplicate') return <Copy size={16} strokeWidth={2} aria-hidden="true" />;
  if (status === 'rejected' || status === 'error' || status === 'cancelled') return <CircleX size={16} strokeWidth={2} aria-hidden="true" />;
  if (status === 'uploading' || status === 'analysing') return <LoaderCircle className="eu-upload-item__spin" size={16} strokeWidth={2} aria-hidden="true" />;
  return <Upload size={16} strokeWidth={2} aria-hidden="true" />;
}

function Item({ item }: { item: UploadItem }) {
  const ratio = item.status === 'waiting' ? 0 : item.loaded / Math.max(1, item.file.size);
  const detail = item.status === 'rejected' || item.status === 'error' || item.status === 'duplicate' ? item.message : null;
  return (
    <li className="eu-upload-item" data-status={item.status}>
      <span className="eu-upload-item__icon">
        <ItemIcon status={item.status} />
      </span>
      <div className="eu-upload-item__body">
        <div className="eu-upload-item__line">
          <span className="eu-upload-item__name" title={item.file.name}>
            {item.file.name}
          </span>
          <span className="eu-upload-item__size">{formatBytes(item.file.size)}</span>
        </div>
        {item.status === 'uploading' || item.status === 'analysing' ? (
          <span className="eu-upload-item__bar" data-indeterminate={item.status === 'analysing' || undefined} style={{ ['--eu-ratio' as string]: ratio }} aria-hidden="true">
            <span />
          </span>
        ) : null}
        <span className="eu-upload-item__status" title={detail ?? undefined}>
          {statusText(item)}
          {detail && item.status !== 'rejected' ? ` · ${detail}` : item.status === 'rejected' && detail && detail !== 'Refusé (format)' ? ` · ${detail}` : ''}
        </span>
      </div>
      {(item.status === 'error' || item.status === 'cancelled') && (
        <Button size="sm" variant="ghost" icon={RotateCw} onClick={() => useUploads.getState().retry(item.id)}>
          Réessayer
        </Button>
      )}
    </li>
  );
}

export function UploadPanel() {
  const request = useUi((s) => s.uploadRequest);
  const toSalon = useUi((s) => s.uploadToSalon);
  const items = useUploads((s) => s.items);
  const collapsed = useUploads((s) => s.collapsed);
  const done = useUploads((s) => s.done);
  const zoneId = useUploads((s) => s.zoneId);
  const hasProfile = useProfiles((s) => !!s.currentId);
  const { data: zones } = useZones(hasProfile);

  useEffect(() => {
    if (!request) return;
    useUploads.getState().add(request, toSalon);
    useUi.getState().clearUploadRequest();
  }, [request, toSalon]);

  const stats = useMemo(() => {
    const total = items.length;
    const remaining = items.filter((i) => i.status === 'waiting' || i.status === 'uploading' || i.status === 'analysing').length;
    const added = items.filter((i) => i.status === 'added').length;
    const failed = items.filter((i) => i.status === 'error' || i.status === 'cancelled').length;
    const bytes = items.filter((i) => i.status !== 'rejected').reduce((n, i) => n + i.file.size, 0);
    const sent = items.filter((i) => i.status !== 'rejected').reduce((n, i) => n + (i.status === 'waiting' || i.status === 'cancelled' ? 0 : i.status === 'uploading' ? i.loaded : i.file.size), 0);
    return { total, remaining, added, failed, ratio: bytes > 0 ? sent / bytes : 1, salon: items.some((i) => i.toSalon) };
  }, [items]);

  if (items.length === 0) return null;
  const usable = (zones ?? []).filter((z) => z.enabled);
  const target = usable.find((z) => z.id === zoneId) ?? usable.find((z) => z.isUploadTarget) ?? usable[0];
  const title = done
    ? stats.added > 0
      ? count(stats.added, 'morceau ajouté', 'morceaux ajoutés')
      : stats.failed > 0
        ? 'Envoi interrompu'
        : 'Aucun morceau ajouté'
    : `Envoi de ${count(stats.total, 'fichier', 'fichiers')} · ${count(stats.remaining, 'restant', 'restants')}`;

  return (
    <section
      className="eu-upload-tray"
      data-done={done || undefined}
      data-result={done ? (stats.added > 0 ? 'added' : stats.failed > 0 ? 'error' : 'none') : undefined}
      data-collapsed={collapsed || undefined}
      aria-label="Envois"
      aria-live="polite"
    >
      <header className="eu-upload-tray__header">
        <span className="eu-upload-tray__icon" aria-hidden="true">
          {done ? stats.added > 0 ? <CircleCheck size={18} /> : <CircleX size={18} /> : <Upload size={18} />}
        </span>
        <div className="eu-upload-tray__titles">
          <span className="eu-upload-tray__title">{title}</span>
          <span className="eu-upload-tray__subtitle">
            {stats.salon && !done ? (
              <>
                <Speaker size={12} aria-hidden="true" /> puis ajout à la file du Salon
              </>
            ) : target ? (
              <>
                <HardDrive size={12} aria-hidden="true" /> {`Destination${NNBSP}: ${target.name}${target.organizeUploads ? ' › Artiste/Album' : ''}`}
              </>
            ) : null}
          </span>
        </div>
        {done && stats.added > 0 && (
          <Button size="sm" variant="ghost" onClick={() => navigate('/library/recent')}>
            Voir
          </Button>
        )}
        {done && stats.failed > 0 && (
          <Button size="sm" variant="ghost" icon={RotateCw} onClick={() => useUploads.getState().retryAll()}>
            Réessayer
          </Button>
        )}
        {!done && (
          <Button size="sm" variant="ghost" onClick={() => useUploads.getState().cancel()}>
            Annuler
          </Button>
        )}
        <IconButton icon={collapsed ? ChevronUp : ChevronDown} label={collapsed ? 'Déplier' : 'Replier'} size={28} onClick={() => useUploads.getState().setCollapsed(!collapsed)} />
        {done && <IconButton icon={X} label="Fermer" size={28} onClick={() => useUploads.getState().clear()} />}
      </header>
      {!done && (
        <div className="eu-upload-tray__progress" style={{ ['--eu-ratio' as string]: stats.ratio }} role="progressbar" aria-label="Progression de l'envoi" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(stats.ratio * 100)}>
          <span />
        </div>
      )}
      {!collapsed && (
        <>
          {usable.length > 1 && !done && (
            <div className="eu-upload-tray__zone">
              <span>Destination</span>
              <Select
                label="Destination"
                size="sm"
                value={target?.id ?? ''}
                options={usable.map((z) => ({ value: z.id, label: z.name, icon: HardDrive }))}
                onChange={(v) => useUploads.getState().setZone(v)}
              />
            </div>
          )}
          <ol className="eu-upload-tray__list" aria-label={`${formatNumber(items.length)} fichiers`}>
            {items.map((i) => (
              <Item key={i.id} item={i} />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
