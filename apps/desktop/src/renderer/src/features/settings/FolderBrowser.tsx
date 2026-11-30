/**
 * Explorateur de dossiers du serveur (GET /api/fs/browse, admin) dans un dialogue : remonter, entrer dans un dossier,
 * saisir un chemin, choisir. Limité par le serveur à ses racines autorisées (/srv, /mnt, /media, /home, zones).
 */
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Folder, FolderCheck, HardDrive } from 'lucide-react';
import type { BrowseResult } from '@eundem/shared';
import { Button, IconButton } from '../../components/Button';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/errors';
import { customDialog } from '../../state/ui';

function Browser({ initial, close }: { initial?: string; close: (path?: string) => void }) {
  const [data, setData] = useState<BrowseResult | null>(null);
  const [path, setPath] = useState(initial ?? '');
  const [typed, setTyped] = useState(initial ?? '');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const seq = useRef(0);

  const go = async (p?: string) => {
    const req = ++seq.current;
    const stale = () => req !== seq.current; // une navigation plus récente a eu lieu : réponse ignorée
    setLoading(true);
    setError(null);
    try {
      const res = await api.fs.browse(p || undefined);
      if (stale()) return;
      setData(res);
      setPath(res.path);
      setTyped(res.path);
    } catch (err) {
      if (stale()) return;
      setError(errorMessage(err));
      if (!data && p) {
        // Chemin initial introuvable (partage non monté) : repartir des racines.
        try {
          const res = await api.fs.browse();
          if (stale()) return;
          setData(res);
          setPath(res.path);
        } catch {
          /* message déjà affiché */
        }
      }
    } finally {
      if (!stale()) setLoading(false);
    }
  };
  useEffect(() => void go(initial), []);

  const dirs = (data?.entries ?? []).filter((e) => e.isDir);
  return (
    <div className="eu-folder-browser">
      <div className="eu-folder-browser__bar">
        <IconButton icon={ArrowUp} label="Dossier parent" size={32} disabled={!data?.parent} disabledReason="Racine" onClick={() => data?.parent && void go(data.parent)} />
        <input
          data-autofocus
          className="eu-input"
          data-mono
          aria-label="Chemin sur le serveur"
          spellCheck={false}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void go(typed);
            }
          }}
        />
      </div>
      <div className="eu-folder-browser__list" role="listbox" aria-label="Dossiers" aria-busy={loading || undefined}>
        {dirs.length === 0 && !loading && <p className="eu-folder-browser__empty">{path ? 'Aucun sous-dossier.' : 'Aucun dossier autorisé.'}</p>}
        {dirs.map((e) => (
          <button key={e.path} type="button" role="option" aria-selected={false} className="eu-folder-browser__item" onClick={() => void go(e.path)}>
            {path ? <Folder size={16} strokeWidth={1.75} aria-hidden="true" /> : <HardDrive size={16} strokeWidth={1.75} aria-hidden="true" />}
            <span>{e.name || e.path}</span>
          </button>
        ))}
      </div>
      {error && (
        <p className="eu-field__error" role="alert">
          {error}
        </p>
      )}
      <div className="eu-settings__dialog-actions">
        <span className="eu-folder-browser__current" title={path}>
          {path || 'Choisis un dossier'}
        </span>
        <span className="eu-settings__spacer" />
        <Button variant="glass" onClick={() => close()}>
          Annuler
        </Button>
        <Button variant="accent" icon={FolderCheck} disabled={!path} onClick={() => close(path)}>
          Choisir ce dossier
        </Button>
      </div>
    </div>
  );
}

/** Ouvre l'explorateur ; résout le chemin choisi, ou null. */
export async function browseServerFolder(initial?: string): Promise<string | null> {
  const r = await customDialog<string>({ title: 'Dossier sur le serveur', size: 'md', render: (close) => <Browser initial={initial} close={close} /> });
  return r ?? null;
}
