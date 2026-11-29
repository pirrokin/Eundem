/**
 * Raccourcis clavier globaux (DESIGN §8.3) — uniquement à modificateur (compatibles AZERTY), désactivés dans un champ
 * texte sauf Échap. Les raccourcis propres à une liste (Entrée, Suppr, Ctrl+A, Alt+↑/↓…) sont gérés par TrackList.
 * Les vues peuvent écouter les événements DOM « eu:filter » (Ctrl+F), « eu:rename » (F2), « eu:lyrics-offset » (−/+).
 */
import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { formatBytes, formatDate, formatDuration } from '../lib/format';
import { bridge } from '../lib/env';
import { isEditableTarget } from '../lib/dom';
import { REACTION_LIST } from '../lib/reactions';
import { reloadMods } from '../mods/runtime';
import { toggleFavorite, createPlaylistInteractive } from '../state/library';
import { usePlayer } from '../state/player';
import { useSalon } from '../state/salon';
import { customDialog, undoLastAction, useUi } from '../state/ui';
import type { Track } from '@eundem/shared';

const VIEW_SHORTCUTS = ['/', '/salon', '/library/recent', '/library/artists', '/library/albums', '/library/songs', '/library/favorites', '/playlists'];

function nowTrack(): Track | null {
  const p = usePlayer.getState();
  return p.context === 'salon' ? (useSalon.getState().session?.current?.track ?? null) : (p.current?.track ?? null);
}

/** Infos du morceau (Ctrl+I). */
export function showTrackInfo(t: Track): void {
  const rows: Array<[string, string]> = [
    ['Titre', t.title],
    ['Artiste', t.artist],
    ['Album', t.album],
    ["Artiste de l'album", t.albumArtist],
    ['Genre', t.genre ?? '—'],
    ['Année', t.year ? String(t.year) : '—'],
    ['Piste', t.trackNo ? `${t.trackNo}${t.discNo ? ` · disque ${t.discNo}` : ''}` : '—'],
    ['Durée', formatDuration(t.durationMs)],
    ['Format', `${t.codec.toUpperCase()}${t.bitrate ? ` · ${t.bitrate} kb/s` : ''}${t.sampleRate ? ` · ${(t.sampleRate / 1000).toLocaleString('fr-FR')} kHz` : ''}`],
    ['Taille', formatBytes(t.sizeBytes)],
    ['Ajouté le', formatDate(t.addedAt)],
    ['Écoutes', t.playCount.toLocaleString('fr-FR')],
  ];
  void customDialog({
    title: 'Infos du morceau',
    size: 'md',
    render: () => (
      <dl className="eu-track-info">
        {rows.map(([k, v]) => (
          <div key={k} className="eu-track-info__row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    ),
  });
}

/** Région suivante (F6) : barre latérale → vue → panneau → barre de lecture. */
function focusNextRegion(reverse: boolean): void {
  const regions = ['.eu-sidebar', '.eu-main', '.eu-side-panel', '.eu-player-bar']
    .map((s) => document.querySelector<HTMLElement>(s))
    .filter((el): el is HTMLElement => !!el);
  if (!regions.length) return;
  const current = regions.findIndex((r) => r.contains(document.activeElement));
  const next = regions[(current + (reverse ? -1 : 1) + regions.length) % regions.length]!;
  const target = next.matches('.eu-main') ? next : (next.querySelector<HTMLElement>('button, a[href], [tabindex="0"]') ?? next);
  target.focus();
}

export function useGlobalShortcuts(enabled: boolean): void {
  const navigate = useNavigate();
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      const p = usePlayer.getState();
      const ctrl = e.ctrlKey || e.metaKey;
      const editable = isEditableTarget(e.target);

      if (e.key === 'Escape') {
        if (ui.menu || document.querySelector('dialog.eu-dialog[open]')) return;
        if (ui.outputPicker) return ui.closeOutputPicker();
        if (ui.shortcutsHelp) return ui.setShortcutsHelp(false);
        if (ui.fullscreen) return ui.setFullscreen(false);
        if (ui.kiosk) return ui.setKiosk(false);
        if (ui.panelOpen && !document.querySelector('[data-panel-pushed]')) return ui.closePanel();
        return;
      }
      if (editable) return;
      if (e.defaultPrevented) return;
      const done = () => {
        e.preventDefault();
        e.stopPropagation();
      };

      // Sans modificateur.
      if (!ctrl && !e.altKey) {
        if (e.key === ' ' && !e.shiftKey) {
          const t = e.target as HTMLElement | null;
          if (t && (t.tagName === 'BUTTON' || t.getAttribute('role') === 'button' || t.getAttribute('role') === 'slider')) return;
          done();
          p.toggle();
          return;
        }
        if (e.key === 'F1' || e.key === '?') {
          done();
          ui.setShortcutsHelp(true);
          return;
        }
        if (e.key === 'F6') {
          done();
          focusNextRegion(e.shiftKey);
          return;
        }
        if (e.key === 'F11') {
          done();
          if (bridge) void bridge.window.getState().then((s) => bridge!.window.setFullScreen(!s.fullScreen));
          else if (document.fullscreenElement) void document.exitFullscreen();
          else void document.documentElement.requestFullscreen().catch(() => undefined);
          return;
        }
        if (e.key === 'F2') {
          done();
          window.dispatchEvent(new CustomEvent('eu:rename'));
          return;
        }
        if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
          done();
          p.seekBy(e.key === 'ArrowRight' ? 10_000 : -10_000);
          return;
        }
        // Réactions 1 à 6 (vue Salon, plein écran en Salon). On teste le caractère produit, Maj comprise : en AZERTY
        // les chiffres de la rangée du haut se tapent avec Maj (sans Maj, la touche 6 donne « - », décalage des paroles).
        // Le pavé numérique donne aussi le chiffre.
        if (/^[1-6]$/.test(e.key) && p.context === 'salon' && (location.hash.startsWith('#/salon') || ui.fullscreen)) {
          done();
          p.react(REACTION_LIST[Number(e.key) - 1]!.emoji);
          return;
        }
        if ((e.key === '-' || e.key === '+') && ui.fullscreen) {
          done();
          window.dispatchEvent(new CustomEvent('eu:lyrics-offset', { detail: e.key === '+' ? 100 : -100 }));
          return;
        }
        return;
      }

      // Alt+← / Alt+→ : historique.
      if (e.altKey && !ctrl && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        done();
        navigate(e.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (!ctrl) return;

      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (e.shiftKey) {
        switch (k) {
          case 'l':
            done();
            ui.setFullscreen(!ui.fullscreen);
            return;
          case 's':
            done();
            p.setContext(p.context === 'salon' ? 'local' : 'salon');
            return;
          case 'o':
            done();
            if (ui.outputPicker) ui.closeOutputPicker();
            else {
              const pill = document.querySelector('.eu-context-pill');
              const r = pill?.getBoundingClientRect();
              ui.openOutputPicker(r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null);
            }
            return;
          case 'r':
            done();
            void reloadMods();
            return;
        }
        return;
      }
      // Ctrl+1 … Ctrl+8 : touche physique (e.code), car en AZERTY Ctrl+& donne e.key « & » (DESIGN §8.3).
      const viewKey = /^(?:Digit|Numpad)([1-8])$/.exec(e.code);
      if (viewKey) {
        done();
        navigate(VIEW_SHORTCUTS[Number(viewKey[1]) - 1]!);
        return;
      }
      switch (k) {
        case 'k':
          done();
          navigate('/search');
          requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.eu-page[data-route="search"] input[type="search"]')?.focus());
          return;
        case 'f':
          done();
          window.dispatchEvent(new CustomEvent('eu:filter'));
          return;
        case 'l': {
          done();
          const t = nowTrack();
          if (t) navigate(`/album/${t.albumId}`);
          return;
        }
        case 'u':
          done();
          ui.togglePanel('queue');
          return;
        case 'h':
          done();
          ui.togglePanel('history');
          return;
        case ',':
          done();
          navigate('/settings');
          return;
        case 'n':
          done();
          void createPlaylistInteractive().then((pl) => pl && navigate(`/playlist/${pl.id}`));
          return;
        case 'm':
          done();
          p.toggleMute();
          return;
        case 's':
          done();
          p.toggleShuffle();
          return;
        case 'r':
          done();
          p.cycleRepeat();
          return;
        case 'd': {
          done();
          const t = nowTrack();
          if (t) void toggleFavorite(t);
          return;
        }
        case 'i': {
          done();
          const t = nowTrack();
          if (t) showTrackInfo(t);
          return;
        }
        case 'z':
          if (undoLastAction()) done();
          return;
        case 'ArrowRight':
          done();
          p.next();
          return;
        case 'ArrowLeft':
          done();
          p.previous();
          return;
        case 'ArrowUp':
        case 'ArrowDown': {
          done();
          const cur = p.context === 'salon' ? (useSalon.getState().session?.playback.volume ?? 1) : p.volume;
          p.setVolume(cur + (k === 'ArrowUp' ? 0.05 : -0.05));
          return;
        }
      }
    };
    // Boutons 4 / 5 de la souris : retour / avancer.
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        navigate(-1);
      } else if (e.button === 4) {
        e.preventDefault();
        navigate(1);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mouseup', onMouse);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mouseup', onMouse);
    };
  }, [enabled, navigate]);
}
