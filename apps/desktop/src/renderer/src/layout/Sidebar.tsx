/**
 * Barre latérale `.eu-sidebar` (DESIGN §4, §5.4, §10.2) : îlot de verre complet (240 px, redimensionnable 200–320) ou
 * rail (72 px). Accueil · Salon (point en direct + compteur) · BIBLIOTHÈQUE (Ajouts récents · Artistes · Albums ·
 * Morceaux · Favoris) · PLAYLISTS (cibles de dépôt) · éléments des mods · profil. Le Salon et les playlists acceptent
 * les morceaux glissés. Les genres se parcourent depuis Rechercher (« Parcourir par genre », §6.4).
 */
import { useRef, useState, type DragEvent, type MouseEvent, type PointerEvent } from 'react';
import { useNavigate } from 'react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowLeftRight,
  Clock,
  Disc3,
  Ellipsis,
  Heart,
  House,
  ListMusic,
  Lock,
  LockOpen,
  LogIn,
  MicVocal,
  Music,
  Plus,
  Search,
  Settings,
  Speaker,
  UserRound,
  Users,
} from 'lucide-react';
import type { Playlist } from '@eundem/shared';
import { unlockAdminInteractive } from '../app/adminCode';
import { Avatar } from '../components/Avatar';
import { CoverMosaic } from '../components/Cover';
import { IconButton } from '../components/Button';
import { iconByName } from '../components/icons';
import { NavItem } from '../components/NavItem';
import { draggedTracks, isTrackDrag } from '../lib/dnd';
import { bridge } from '../lib/env';
import { quote } from '../lib/format';
import { defaultPlaylistMenu } from '../lib/menus-registry';
import { usePlaylists } from '../lib/queries';
import { rectOf, SEPARATOR, type MenuItem } from '../lib/ui-types';
import { addToPlaylist, canEditPlaylist, createPlaylistInteractive } from '../state/library';
import { useMods } from '../state/mods';
import { usePlayer } from '../state/player';
import { useCurrentProfile, useIsAdmin, useProfiles } from '../state/profiles';
import { salonCan, usePresence, useSalon } from '../state/salon';
import { useSpeaker } from '../state/speaker';
import { openMenu, useUi } from '../state/ui';
import { HostBanner } from './Banners';
import { Logo } from './Logo';

type DropState = { target: string; valid: boolean; hint: string } | null;

function PlaylistItem({
  playlist,
  rail,
  drop,
  setDrop,
}: {
  playlist: Playlist;
  rail: boolean;
  drop: DropState;
  setDrop: (d: DropState) => void;
}) {
  const key = `playlist:${playlist.id}`;
  const here = drop?.target === key ? drop : null;
  const onDragOver = (e: DragEvent<HTMLElement>) => {
    if (!isTrackDrag(e)) return;
    const perm = canEditPlaylist(playlist);
    e.preventDefault();
    e.dataTransfer.dropEffect = perm.ok ? 'copy' : 'none';
    if (!here) setDrop({ target: key, valid: perm.ok, hint: perm.ok ? `Ajouter à ${quote(playlist.name)}` : (perm.reason ?? 'Impossible') });
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDrop(null);
    const tracks = draggedTracks();
    if (tracks && canEditPlaylist(playlist).ok) void addToPlaylist(playlist, tracks);
  };
  return (
    <NavItem
      to={`/playlist/${playlist.id}`}
      label={playlist.name}
      rail={rail}
      kind="playlist"
      leading={<CoverMosaic coverIds={playlist.coverIds} size={20} radius="xs" />}
      trailing={playlist.isCollaborative && !rail ? <Users className="eu-nav-item__badge" size={12} aria-label="Collaborative" /> : undefined}
      drop={here ? (here.valid ? 'valid' : 'invalid') : null}
      dropHint={here?.hint}
      onDragOver={onDragOver}
      onDragLeave={() => here && setDrop(null)}
      onDrop={onDrop}
      onContextMenu={(e) => {
        const items = defaultPlaylistMenu(playlist);
        if (!items.length) return;
        e.preventDefault();
        openMenu(items, { x: e.clientX, y: e.clientY }, { returnFocus: e.currentTarget });
      }}
    />
  );
}

function PlaylistList({ rail, drop, setDrop }: { rail: boolean; drop: DropState; setDrop: (d: DropState) => void }) {
  const { data: playlists } = usePlaylists();
  const parentRef = useRef<HTMLDivElement>(null);
  const list = playlists ?? [];
  const virtual = list.length > 50;
  const virtualizer = useVirtualizer({
    count: virtual ? list.length : 0,
    getScrollElement: () => parentRef.current?.closest('.eu-sidebar__scroll') ?? null,
    estimateSize: () => 32,
    overscan: 10,
  });
  if (!virtual) {
    return (
      <div className="eu-nav-playlists">
        {list.map((p) => (
          <PlaylistItem key={p.id} playlist={p} rail={rail} drop={drop} setDrop={setDrop} />
        ))}
      </div>
    );
  }
  return (
    <div ref={parentRef} className="eu-nav-playlists" data-virtual="true" style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((vi) => (
        <div key={vi.key} className="eu-nav-playlists__row" style={{ transform: `translateY(${vi.start}px)` }}>
          <PlaylistItem playlist={list[vi.index]!} rail={rail} drop={drop} setDrop={setDrop} />
        </div>
      ))}
    </div>
  );
}

function ProfileFooter({ rail }: { rail: boolean }) {
  const navigate = useNavigate();
  const profile = useCurrentProfile();
  const admin = useIsAdmin();
  const speaker = useSpeaker((s) => s.enabled);
  const menu = (e: MouseEvent<HTMLButtonElement>) => {
    const items: MenuItem[] = [
      // signOut() ramène à « Qui écoute ? » (app/gate.ts).
      { label: 'Changer de profil', icon: ArrowLeftRight, onSelect: () => useProfiles.getState().signOut() },
      { label: 'Réglages du profil', icon: UserRound, onSelect: () => navigate('/settings/profils') },
    ];
    if (bridge || profile?.isAdmin) items.push(SEPARATOR);
    if (bridge) {
      items.push({
        label: 'Mode Enceinte',
        icon: Speaker,
        checked: speaker,
        // Désactiver demande le code admin si « Protéger la sortie du Mode Enceinte par le PIN admin » est actif.
        onSelect: () => void useSpeaker.getState().setEnabled(!speaker),
      });
    }
    if (profile?.isAdmin) {
      items.push(
        admin
          ? { label: 'Verrouiller', icon: Lock, onSelect: () => useProfiles.getState().lock() }
          : { label: 'Déverrouiller (code admin)', icon: LockOpen, onSelect: () => void unlockAdminInteractive(profile) },
      );
    }
    openMenu(items, { rect: rectOf(e.currentTarget), placement: 'top-start' }, { label: 'Profil', returnFocus: e.currentTarget });
  };
  return (
    <div className="eu-sidebar__footer">
      <button
        type="button"
        className="eu-sidebar__profile"
        aria-haspopup="menu"
        aria-label={`Profil : ${profile?.name ?? '—'}`}
        data-tooltip={rail ? (profile?.name ?? 'Profil') : undefined}
        data-tooltip-placement="right"
        onClick={menu}
      >
        <Avatar profile={profile} size={28} admin={profile?.isAdmin && admin} decorative />
        {!rail && <span className="eu-sidebar__profile-name">{profile?.name ?? '—'}</span>}
        {!rail && <Ellipsis size={16} strokeWidth={2} aria-hidden="true" className="eu-sidebar__profile-more" />}
      </button>
      {!rail && <IconButton icon={Settings} label="Réglages" shortcut="Ctrl+," size={32} onClick={() => navigate('/settings')} />}
    </div>
  );
}

export function Sidebar({ rail }: { rail: boolean }) {
  const navigate = useNavigate();
  const [drop, setDrop] = useState<DropState>(null);
  const presence = usePresence();
  const salonPlaying = useSalon((s) => s.session?.playback.status === 'playing');
  const salonActive = useSalon((s) => !!s.session?.current);
  const ctx = usePlayer((s) => s.context);
  const modItems = useMods((s) => s.sidebarItems);

  const onSalonDragOver = (e: DragEvent<HTMLElement>) => {
    if (!isTrackDrag(e)) return;
    const perm = salonCan('enqueue');
    e.preventDefault();
    e.dataTransfer.dropEffect = perm.ok ? 'copy' : 'none';
    if (drop?.target !== 'salon') setDrop({ target: 'salon', valid: perm.ok, hint: perm.ok ? 'Ajouter au Salon' : (perm.reason ?? 'Impossible') });
  };
  const onSalonDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDrop(null);
    const tracks = draggedTracks();
    if (tracks && salonCan('enqueue').ok) usePlayer.getState().addToSalon(tracks);
  };

  // Redimensionnement (200–320 px) par la poignée de 6 px.
  const onResizeStart = (e: PointerEvent<HTMLDivElement>) => {
    if (rail) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = useUi.getState().sidebarWidth;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const move = (ev: globalThis.PointerEvent) => useUi.getState().setSidebarWidth(startW + ev.clientX - startX);
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  const salonDrop = drop?.target === 'salon' ? drop : null;
  return (
    <nav
      className="eu-sidebar"
      data-mode={rail ? 'rail' : 'full'}
      aria-label="Navigation"
      onDragEnd={() => setDrop(null)}
    >
      <div className="eu-sidebar__header">
        <Logo size={rail ? 30 : 26} withName={!rail} />
      </div>
      <HostBanner rail={rail} />
      <div className="eu-sidebar__scroll">
        {rail ? (
          <NavItem to="/search" icon={Search} label="Rechercher" rail shortcut="Ctrl+K" />
        ) : (
          <button type="button" className="eu-search-field eu-sidebar__search" onClick={() => navigate('/search')} aria-label="Rechercher (Ctrl+K)">
            <Search className="eu-search-field__icon" size={16} strokeWidth={2} aria-hidden="true" />
            <span className="eu-sidebar__search-placeholder">Rechercher</span>
            <kbd className="eu-kbd eu-search-field__hint">Ctrl K</kbd>
          </button>
        )}
        <div className="eu-nav">
          <NavItem to="/" end icon={House} label="Accueil" rail={rail} shortcut="Ctrl+1" />
          <NavItem
            to="/salon"
            icon={Speaker}
            label="Salon"
            rail={rail}
            shortcut="Ctrl+2"
            tone="salon"
            live={salonActive ? (salonPlaying ? true : 'idle') : undefined}
            count={rail ? undefined : presence.people.length}
            drop={salonDrop ? (salonDrop.valid ? 'valid' : 'invalid') : null}
            dropHint={salonDrop?.hint}
            onDragOver={onSalonDragOver}
            onDragLeave={() => salonDrop && setDrop(null)}
            onDrop={onSalonDrop}
          />
          {!rail && ctx === 'local' && (
            <button type="button" className="eu-sidebar__join" onClick={() => usePlayer.getState().setContext('salon')}>
              <LogIn size={15} strokeWidth={2} aria-hidden="true" />
              <span>Rejoindre le Salon</span>
              {presence.people.length > 0 && <span className="eu-sidebar__join-count">{presence.people.length}</span>}
            </button>
          )}
        </div>
        {!rail && <div className="eu-nav-section">BIBLIOTHÈQUE</div>}
        {rail && <div className="eu-nav-section" data-rail="true" aria-hidden="true" />}
        <div className="eu-nav" role="group" aria-label="Bibliothèque">
          <NavItem to="/library/recent" icon={Clock} label="Ajouts récents" rail={rail} shortcut="Ctrl+3" />
          <NavItem to="/library/artists" icon={MicVocal} label="Artistes" rail={rail} shortcut="Ctrl+4" matchPrefixes={['/artist/']} />
          <NavItem to="/library/albums" icon={Disc3} label="Albums" rail={rail} shortcut="Ctrl+5" matchPrefixes={['/album/']} />
          <NavItem to="/library/songs" icon={Music} label="Morceaux" rail={rail} shortcut="Ctrl+6" />
          <NavItem to="/library/favorites" icon={Heart} label="Favoris" rail={rail} shortcut="Ctrl+7" />
        </div>
        <div className="eu-nav-section" data-rail={rail || undefined}>
          {!rail && <span>PLAYLISTS</span>}
          <IconButton
            icon={Plus}
            label="Nouvelle playlist"
            shortcut="Ctrl+N"
            size={24}
            className="eu-nav-section__action"
            onClick={() => void createPlaylistInteractive().then((p) => p && navigate(`/playlist/${p.id}`))}
          />
        </div>
        <div className="eu-nav" role="group" aria-label="Playlists">
          <NavItem to="/playlists" end icon={ListMusic} label="Toutes les playlists" rail={rail} shortcut="Ctrl+8" />
          <PlaylistList rail={rail} drop={drop} setDrop={setDrop} />
        </div>
        {modItems.length > 0 && (
          <div className="eu-nav" role="group" aria-label="Mods">
            {modItems.map((item) => (
              <NavItem
                key={item.id}
                icon={iconByName(item.icon)}
                label={item.label}
                rail={rail}
                onClick={() => item.onClick()}
              />
            ))}
          </div>
        )}
      </div>
      <ProfileFooter rail={rail} />
      {!rail && <div className="eu-sidebar__resizer" role="separator" aria-orientation="vertical" aria-label="Redimensionner la barre latérale" onPointerDown={onResizeStart} />}
    </nav>
  );
}
