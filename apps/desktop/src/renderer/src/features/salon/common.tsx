/**
 * Briques communes du Salon et de la lecture (vue Salon, panneau droit, plein écran, kiosque) :
 * « ajouté par », rondes de la file équitable (même calcul que le serveur), réactions reçues par morceau, menus d'une
 * entrée de file, retrait avec « Annuler », sous-menu « Ajouter à une playlist ».
 */
import './salon-features.css';
import { useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowUpToLine, Disc3, ListPlus, ListX, Mic2, Play, Plus, Sparkles, User } from 'lucide-react';
import type { Playlist, QueueEntry, SessionState, Track } from '@eundem/shared';
import { Avatar, type AvatarSize } from '../../components/Avatar';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/errors';
import { formatRelative, quote } from '../../lib/format';
import { navigate } from '../../lib/navigation';
import { queryClient, qk } from '../../lib/queries';
import { SEPARATOR, type MenuItem } from '../../lib/ui-types';
import { ws } from '../../lib/ws';
import { addToPlaylist, canEditPlaylist, createPlaylistInteractive } from '../../state/library';
import { salonCommand, usePlayer } from '../../state/player';
import { useProfiles } from '../../state/profiles';
import { onReaction, salonCan, useSalon } from '../../state/salon';
import { toast } from '../../state/ui';

export const AUTOPLAY_PROFILE = { name: 'Lecture auto', color: '#8395a7', emoji: '✨' };

/* ----------------------------------------------------------------------------- Ajouté par */

/** « Toi », le prénom, ou « Lecture auto ». */
export function entryWho(entry: QueueEntry, me: string | null = useProfiles.getState().currentId): string {
  if (entry.origin === 'autoplay' || !entry.addedBy) return 'Lecture auto';
  return entry.addedBy.id === me ? 'Toi' : entry.addedBy.name;
}

/** Forme en minuscules pour une phrase (« ajouté par toi »). */
export function entryWhoInline(entry: QueueEntry): string {
  const w = entryWho(entry);
  return w === 'Toi' ? 'toi' : w === 'Lecture auto' ? 'la lecture auto' : w;
}

/** `.eu-added-by` : avatar + prénom (« Toi », « Lecture auto »). */
export function AddedBy({ entry, size = 24, withTime, noSelf }: { entry: QueueEntry; size?: AvatarSize; withTime?: boolean; /** Toujours le prénom, jamais « Toi » (écran du kiosque, vu par toute la pièce). */ noSelf?: boolean }) {
  const me = useProfiles((s) => s.currentId);
  const auto = entry.origin === 'autoplay' || !entry.addedBy;
  const who = entryWho(entry, noSelf ? null : me);
  return (
    <span className="eu-added-by" data-origin={entry.origin} data-added-by={entry.addedBy?.id}>
      {auto ? (
        <span className="eu-added-by__auto" aria-hidden="true">
          <Sparkles size={Math.round(size * 0.6)} strokeWidth={2} />
        </span>
      ) : (
        <Avatar profile={entry.addedBy} size={size} decorative />
      )}
      <span className="eu-added-by__name">
        {who}
        {withTime && <RelativeTime at={entry.addedAt} prefix=" · " />}
      </span>
    </span>
  );
}

/** Temps relatif qui se met à jour toutes les 30 s (« il y a 3 min »). */
export function RelativeTime({ at, prefix = '' }: { at: number; prefix?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="eu-relative-time">
      {prefix}
      {formatRelative(at, now)}
    </span>
  );
}

/* ----------------------------------------------------------------------- File équitable */

/**
 * Tour de chaque entrée de la file (DESIGN §7.4), calculé comme le serveur (`insertFair`) : le tour d'une entrée est
 * son rang parmi les entrées du même contributeur ; le morceau en cours compte comme premier tour de son
 * contributeur ; les entrées de la lecture automatique n'ont pas de tour.
 */
export function fairRounds(session: Pick<SessionState, 'current' | 'queue'>): Map<string, number> {
  const keyOf = (e: QueueEntry) => e.addedBy?.id ?? '';
  const counts = new Map<string, number>();
  if (session.current && session.current.origin === 'user') counts.set(keyOf(session.current), 1);
  const rounds = new Map<string, number>();
  for (const e of session.queue) {
    if (e.origin !== 'user') continue;
    const turn = (counts.get(keyOf(e)) ?? 0) + 1;
    counts.set(keyOf(e), turn);
    rounds.set(e.id, turn);
  }
  return rounds;
}

/* ------------------------------------------------------------- Réactions reçues par morceau */

/**
 * Réactions reçues par entrée du Salon (« 🔥 ×4 » dans l'historique). Le serveur ne rattache pas les réactions aux
 * morceaux : on les attribue au morceau en cours à leur arrivée (donc seulement celles vues par cet appareil).
 */
const tally = new Map<string, Map<string, number>>();
const tallyListeners = new Set<() => void>();
let tallyVersion = 0;
onReaction((r) => {
  const cur = useSalon.getState().session?.current;
  if (!cur) return;
  const m = tally.get(cur.id) ?? new Map<string, number>();
  m.set(r.emoji, (m.get(r.emoji) ?? 0) + 1);
  tally.set(cur.id, m);
  tallyVersion++;
  for (const cb of [...tallyListeners]) cb();
});

export function useReactionTally(entryId: string | null | undefined): Array<[string, number]> {
  const [, setV] = useState(tallyVersion);
  useEffect(() => {
    const cb = () => setV(tallyVersion);
    tallyListeners.add(cb);
    return () => {
      tallyListeners.delete(cb);
    };
  }, []);
  if (!entryId) return [];
  return [...(tally.get(entryId)?.entries() ?? [])].sort((a, b) => b[1] - a[1]);
}

export function ReactionTally({ entryId }: { entryId: string }) {
  const items = useReactionTally(entryId);
  if (items.length === 0) return null;
  const label = items.map(([e, n]) => `${e} ×${n}`).join(', ');
  return (
    <span className="eu-reaction-tally" aria-label={`Réactions : ${label}`}>
      {items.slice(0, 3).map(([e, n]) => (
        <span key={e} className="eu-reaction-tally__item" aria-hidden="true">
          {e}
          {n > 1 && <small>×{n}</small>}
        </span>
      ))}
    </span>
  );
}

/* --------------------------------------------------------------------------- Commandes */

/** Attend un état du Salon vérifiant `pred` (ou null après `timeoutMs`). */
export function waitForSession(pred: (s: SessionState) => boolean, timeoutMs = 2500): Promise<SessionState | null> {
  const cur = useSalon.getState().session;
  if (cur && pred(cur)) return Promise.resolve(cur);
  return new Promise((resolve) => {
    const off = useSalon.subscribe((s) => {
      if (s.session && pred(s.session)) {
        clearTimeout(timer);
        off();
        resolve(s.session);
      }
    });
    const timer = setTimeout(() => {
      off();
      resolve(null);
    }, timeoutMs);
  });
}

/** Déplace une entrée (droit `reorder`, `own` = ses propres ajouts). */
/** Déplace une entrée (droit `reorder`) ; résout `false` si refusé ou en échec (pour annuler un ordre optimiste). */
export function moveSalonEntry(entry: QueueEntry, toIndex: number): Promise<boolean> {
  const perm = salonCan('reorder', entry);
  if (!perm.ok) {
    toast({ message: perm.reason ?? 'Action non autorisée.', kind: 'error' });
    return Promise.resolve(false);
  }
  return salonCommand({ type: 'move', entryId: entry.id, toIndex: Math.max(0, toIndex) });
}

/**
 * Retire des entrées de la file (droit `remove`) : « Retiré de la file » ou « Tu as retiré « TV » (ajouté par Léa) »,
 * avec « Annuler » (6 s) qui remet le morceau à la même place (DESIGN §7.4, §10.3).
 */
export async function removeSalonEntries(entries: QueueEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const denied = entries.find((e) => !salonCan('remove', e).ok);
  if (denied) {
    toast({ message: salonCan('remove', denied).reason ?? 'Action non autorisée.', kind: 'error' });
    return;
  }
  const session = useSalon.getState().session;
  if (!session) return;
  const positions = entries
    .map((e) => ({ entry: e, index: session.queue.findIndex((q) => q.id === e.id) }))
    .filter((x) => x.index >= 0)
    .sort((a, b) => a.index - b.index);
  if (positions.length === 0) return;
  const ok = await salonCommand({ type: 'remove', entryIds: positions.map((p) => p.entry.id) });
  if (!ok) return;
  const me = useProfiles.getState().currentId;
  const one = positions.length === 1 ? positions[0]!.entry : null;
  const message = one
    ? one.addedBy && one.addedBy.id !== me && one.origin === 'user'
      ? `Tu as retiré ${quote(one.track.title)} (ajouté par ${one.addedBy.name})`
      : 'Retiré de la file'
    : `${positions.length} morceaux retirés de la file`;
  toast({
    message,
    kind: 'success',
    duration: 6000,
    action: { label: 'Annuler', onClick: () => void reinsert(positions) },
  });
}

/** Réinsertion après « Annuler » : ajout en fin puis déplacement à la place d'origine (si le droit le permet). */
async function reinsert(positions: Array<{ entry: QueueEntry; index: number }>): Promise<void> {
  const before = useSalon.getState().session;
  if (!before) return;
  const known = new Set(before.queue.map((e) => e.id));
  try {
    await ws.command({ type: 'enqueue', trackIds: positions.map((p) => p.entry.track.id), position: 'last' });
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
    return;
  }
  const after = await waitForSession((s) => s.version > before.version && s.queue.some((e) => !known.has(e.id)));
  if (!after) return;
  const added = after.queue.filter((e) => !known.has(e.id));
  for (let i = 0; i < positions.length && i < added.length; i++) {
    const entry = added[i]!;
    if (!salonCan('reorder', entry).ok) break;
    await ws.command({ type: 'move', entryId: entry.id, toIndex: positions[i]!.index }).catch(() => undefined);
  }
}

/* ------------------------------------------------------------------------------ Menus */

/** Sous-menu « Ajouter à une playlist › » : Nouvelle playlist… + playlists modifiables (récentes d'abord). */
export function playlistSubmenu(tracks: Track[]): () => MenuItem[] {
  return () => {
    const cached = queryClient.getQueryData<Playlist[]>(qk.playlistList());
    if (!cached) void queryClient.prefetchQuery({ queryKey: qk.playlistList(), queryFn: () => api.playlists.list() });
    const editable = (cached ?? []).filter((p) => canEditPlaylist(p).ok).sort((a, b) => b.updatedAt - a.updatedAt);
    return [
      { label: 'Nouvelle playlist…', icon: Plus, shortcut: 'Ctrl+N', onSelect: () => void createPlaylistInteractive(tracks) },
      ...(editable.length ? [SEPARATOR] : []),
      ...editable.slice(0, 8).map((p) => ({ label: p.name, onSelect: () => void addToPlaylist(p, tracks) })),
    ];
  };
}

/** Menu d'un élément de la file du Salon (DESIGN §8.1). */
export function salonEntryMenu(entry: QueueEntry, index: number, queueLength: number): MenuItem[] {
  const p = usePlayer.getState();
  const playNow = salonCan('playNow');
  const reorder = salonCan('reorder', entry);
  const remove = salonCan('remove', entry);
  const who = entryWho(entry);
  return [
    {
      label: 'Passer à ce morceau…',
      icon: Play,
      default: true,
      disabled: !playNow.ok,
      disabledReason: playNow.reason,
      onSelect: () => void p.jumpSalon(entry),
    },
    {
      label: 'Mettre en premier',
      icon: ArrowUpToLine,
      disabled: !reorder.ok || index === 0,
      disabledReason: reorder.reason,
      onSelect: () => void moveSalonEntry(entry, 0),
    },
    {
      label: 'Mettre en dernier',
      icon: ArrowDownToLine,
      disabled: !reorder.ok || index === queueLength - 1,
      disabledReason: reorder.reason,
      onSelect: () => void moveSalonEntry(entry, queueLength - 1),
    },
    {
      label: 'Retirer de la file',
      icon: ListX,
      shortcut: 'Suppr',
      disabled: !remove.ok,
      disabledReason: remove.reason,
      onSelect: () => void removeSalonEntries([entry]),
    },
    SEPARATOR,
    { label: 'Ajouter à une playlist', icon: ListPlus, submenu: playlistSubmenu([entry.track]) },
    { label: "Aller à l'album", icon: Disc3, onSelect: () => navigate(`/album/${entry.track.albumId}`) },
    { label: "Aller à l'artiste", icon: Mic2, onSelect: () => navigate(`/artist/${entry.track.artistId}`) },
    ...(entry.addedBy && entry.origin === 'user'
      ? [
          {
            label: who === 'Toi' ? 'Voir mes morceaux' : `Voir les morceaux de ${entry.addedBy.name}`,
            icon: User,
            onSelect: () => highlightContributor(entry.addedBy!.id),
          },
        ]
      : []),
    SEPARATOR,
    {
      label: `${who === 'Lecture auto' ? 'Lecture auto' : `Ajouté par ${who}`} · ${formatRelative(entry.addedAt)}`,
      disabled: true,
    },
  ];
}

/** « Voir les morceaux de Léa » : met en évidence ses entrées dans la file (événement écouté par les listes). */
export function highlightContributor(profileId: string | null): void {
  window.dispatchEvent(new CustomEvent('eu:salon-highlight', { detail: profileId }));
}

export function useContributorHighlight(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const on = (e: Event) => {
      setId((e as CustomEvent<string | null>).detail);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setId(null), 6000);
    };
    window.addEventListener('eu:salon-highlight', on);
    return () => {
      window.removeEventListener('eu:salon-highlight', on);
      if (timer) clearTimeout(timer);
    };
  }, []);
  return id;
}
