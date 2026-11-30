/**
 * Zone de dépôt `.eu-dropzone` (DESIGN §8.2) : des fichiers glissés n'importe où dans la fenêtre affichent un givre
 * plein fenêtre ; au dépôt, `ui.requestUpload(files)` (consommé par features/upload/UploadPanel). Une seconde cible
 * « … puis ajouter au Salon » envoie puis ajoute à la file du Salon. Envois réservés aux admins si le serveur l'exige.
 */
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { HardDrive, Speaker, Upload } from 'lucide-react';
import { draggedFileCount, isFileDrag } from '../lib/dnd';
import { count, NNBSP } from '../lib/format';
import { useServerSettings, useZones } from '../lib/queries';
import { useIsAdmin, useProfiles } from '../state/profiles';
import { useUi } from '../state/ui';

export function DropZone() {
  const [active, setActive] = useState(false);
  const [files, setFiles] = useState(0);
  const [hover, setHover] = useState<'library' | 'salon' | null>(null);
  const depth = useRef(0);
  const hasProfile = useProfiles((s) => !!s.currentId);
  const admin = useIsAdmin();
  const { data: settings } = useServerSettings();
  const { data: zones } = useZones(hasProfile);
  const blocked = !!settings?.uploadsRequireAdmin && !admin;
  const target = zones?.find((z) => z.isUploadTarget) ?? zones?.[0];

  useEffect(() => {
    // Une page qui gère elle-même le dépôt de fichiers (thèmes : [data-own-drop]) garde la main : pas de givre.
    const ownDrop = () => document.querySelector('[data-own-drop]') !== null;
    const onEnter = (e: globalThis.DragEvent) => {
      if (!isFileDrag(e) || ownDrop()) return;
      depth.current++;
      setActive(true);
      setFiles(draggedFileCount(e));
    };
    const onLeave = (e: globalThis.DragEvent) => {
      if (!isFileDrag(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setActive(false);
    };
    const onOver = (e: globalThis.DragEvent) => {
      if (isFileDrag(e)) e.preventDefault();
    };
    const onDrop = (e: globalThis.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      depth.current = 0;
      setActive(false);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  if (!active || !hasProfile) return null;

  const drop = (toSalon: boolean) => (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    depth.current = 0;
    setActive(false);
    setHover(null);
    if (blocked) return;
    const list = Array.from(e.dataTransfer.files);
    if (list.length) useUi.getState().requestUpload(list, { toSalon });
  };
  const over = (which: 'library' | 'salon') => (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
    if (hover !== which) setHover(which);
  };

  return (
    <div className="eu-dropzone" data-blocked={blocked || undefined} onDragOver={over('library')} onDrop={drop(false)}>
      <div className="eu-dropzone__ring" aria-hidden="true" />
      <div className="eu-dropzone__content" data-hover={hover === 'library' || undefined}>
        <Upload size={48} strokeWidth={1.5} aria-hidden="true" />
        <p className="eu-dropzone__title">{blocked ? 'Seul un admin peut ajouter de la musique' : 'Dépose pour ajouter à la bibliothèque'}</p>
        {!blocked && (
          <p className="eu-dropzone__detail">
            {files > 0 ? `${count(files, 'fichier', 'fichiers')} · ` : ''}
            {`Destination${NNBSP}: ${target ? target.name : 'zone par défaut'}`}
            {target?.organizeUploads ? ' › Artiste/Album' : ' › Envois'}
          </p>
        )}
        {!blocked && zones && zones.length > 1 && (
          <div className="eu-dropzone__zones" aria-hidden="true">
            {zones
              .filter((z) => z.enabled)
              .map((z) => (
                <span key={z.id} className="eu-dropzone__zone" data-target={z.id === target?.id || undefined}>
                  <HardDrive size={14} /> {z.name}
                </span>
              ))}
          </div>
        )}
      </div>
      {!blocked && (
        <div
          className="eu-dropzone__salon"
          data-hover={hover === 'salon' || undefined}
          onDragOver={(e) => {
            e.stopPropagation();
            over('salon')(e);
          }}
          onDragLeave={() => setHover(null)}
          onDrop={drop(true)}
        >
          <Speaker size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>Envoyer puis ajouter à la file du Salon</span>
        </div>
      )}
    </div>
  );
}
