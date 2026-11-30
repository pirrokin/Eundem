/**
 * Champ « Ajouter à la file… » `.eu-salon-add` (DESIGN §6.2) : résultats instantanés, bouton `+` par ligne, Entrée
 * ajoute le résultat en surbrillance, la liste reste ouverte pour enchaîner, compteur « 3 ajoutés ».
 * Ctrl+K dans la vue Salon donne le focus à ce champ (`focusSalonAdd`).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Check, ListPlus, Search, X } from 'lucide-react';
import type { Track } from '@eundem/shared';
import { Cover } from '../../components/Cover';
import { formatDuration, quote } from '../../lib/format';
import { useDebounced } from '../../lib/hooks';
import { useSearchQuery } from '../../lib/queries';
import { usePlayer } from '../../state/player';
import { useSalonCan, useSalonTrackIndex } from '../../state/salon';
import { entryWhoInline } from './common';

export function focusSalonAdd(): boolean {
  const input = document.querySelector<HTMLInputElement>('.eu-salon-add input');
  if (!input) return false;
  input.focus();
  input.select();
  return true;
}

export function SalonAdd({ autoFocus, onDone }: { autoFocus?: boolean; onDone?: () => void }) {
  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [added, setAdded] = useState<string[]>([]);
  const q = useDebounced(value, 120);
  const search = useSearchQuery(q);
  const enqueue = useSalonCan('enqueue');
  const inSalon = useSalonTrackIndex();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const results = (value.trim() ? (search.data?.tracks ?? []) : []).slice(0, 8);
  const shown = open && value.trim().length > 0;

  useEffect(() => {
    if (autoFocus) requestAnimationFrame(() => inputRef.current?.focus());
  }, [autoFocus]);
  useEffect(() => setHi(0), [q]);
  useEffect(() => {
    if (!shown) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [shown]);

  const add = (t: Track) => {
    if (!enqueue.ok) return;
    usePlayer.getState().addToSalon([t], { source: { type: 'search', name: value.trim() } });
    setAdded((a) => [...a, t.id]);
  };

  return (
    <div ref={rootRef} className="eu-salon-add" data-open={shown || undefined}>
      <div className="eu-search-field" data-size="md" data-filled={value ? true : undefined}>
        <Search className="eu-search-field__icon" size={16} strokeWidth={2} aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown && results[hi] ? `${listId}-${hi}` : undefined}
          aria-label="Ajouter à la file du Salon"
          placeholder="Ajouter à la file…"
          value={value}
          spellCheck={false}
          autoComplete="off"
          disabled={!enqueue.ok}
          title={enqueue.ok ? undefined : enqueue.reason}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setValue(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setHi((h) => Math.min(results.length - 1, h + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setHi((h) => Math.max(0, h - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const t = results[hi];
              if (t) add(t);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              if (value) {
                setValue('');
                setAdded([]);
              } else {
                setOpen(false);
                inputRef.current?.blur();
                onDone?.();
              }
            }
          }}
        />
        {added.length > 0 && <span className="eu-salon-add__count">{added.length > 1 ? `${added.length} ajoutés` : '1 ajouté'}</span>}
        {value ? (
          <button
            type="button"
            className="eu-search-field__clear"
            aria-label="Effacer"
            data-tooltip="Effacer"
            onClick={() => {
              setValue('');
              setAdded([]);
              inputRef.current?.focus();
            }}
          >
            <X size={14} strokeWidth={2.25} aria-hidden="true" />
          </button>
        ) : (
          <kbd className="eu-kbd eu-search-field__hint" aria-hidden="true">
            Ctrl K
          </kbd>
        )}
      </div>
      {shown && (
        <div className="eu-salon-add__results" id={listId} role="listbox" aria-label="Résultats">
          {results.length === 0 && <p className="eu-salon-add__empty">{search.isFetching ? 'Recherche…' : `Aucun résultat pour ${quote(value.trim())}`}</p>}
          {results.map((t, i) => {
            const entry = inSalon.get(t.id);
            const done = added.includes(t.id);
            return (
              <div
                key={t.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === hi}
                className="eu-salon-add__row"
                onMouseEnter={() => setHi(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => add(t)}
              >
                <Cover coverId={t.coverId} colors={t.colors} size={36} radius="xs" />
                <span className="eu-salon-add__meta">
                  <span className="eu-salon-add__title">{t.title}</span>
                  <span className="eu-salon-add__artist">
                    {t.artist}
                    {entry && !done && <span className="eu-salon-add__in"> · déjà dans la file (ajouté par {entryWhoInline(entry)})</span>}
                  </span>
                </span>
                <span className="eu-salon-add__duration">{formatDuration(t.durationMs)}</span>
                <span className="eu-salon-add__plus" data-done={done || undefined} aria-hidden="true">
                  {done ? <Check size={16} strokeWidth={2.25} /> : <ListPlus size={16} strokeWidth={2} />}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
