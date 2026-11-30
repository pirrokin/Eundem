/**
 * Barre de titre `.eu-titlebar` (DESIGN §4) : zone de drag, ‹ › (historique), titre compact au défilement,
 * pastille de contexte, contrôles de fenêtre (desktop). En thème « barre en haut », elle porte la barre de lecture LCD.
 */
import { useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IconButton, PlayButton } from '../components/Button';
import { ContextPill } from '../components/ContextPill';
import { Cover } from '../components/Cover';
import { usePlayer } from '../state/player';
import { useUi } from '../state/ui';
import { PlayerBar } from './PlayerBar';
import { ProfileMenuButton } from './Sidebar';

/** Position dans l'historique (React Router range `idx` dans history.state ; un « push » efface l'avant). */
function useHistoryNav(): { canBack: boolean; canForward: boolean } {
  useLocation();
  const navType = useNavigationType();
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  const maxRef = useRef(idx);
  if (navType === 'PUSH' || navType === 'REPLACE') maxRef.current = idx;
  else if (idx > maxRef.current) maxRef.current = idx;
  return { canBack: idx > 0, canForward: idx < maxRef.current };
}

function CompactTitle() {
  const compact = useUi((s) => s.compactTitle);
  const visible = useUi((s) => s.heroHidden);
  const salon = usePlayer((s) => s.context === 'salon');
  if (!compact) return null;
  return (
    <div className="eu-titlebar__compact" data-visible={visible || undefined} aria-hidden={!visible}>
      {compact.coverId !== undefined && <Cover coverId={compact.coverId} size={28} radius="xs" className="eu-titlebar__compact-cover" />}
      <span className="eu-titlebar__compact-title">{compact.title}</span>
      {compact.onPlay && (
        <PlayButton
          playing={false}
          size={32}
          tabIndex={visible ? 0 : -1}
          label={compact.playLabel ?? (salon ? 'Ajouter au Salon' : 'Lire')}
          onClick={compact.onPlay}
        />
      )}
    </div>
  );
}

export function TitleBar({ playerTop }: { playerTop: boolean }) {
  const navigate = useNavigate();
  const scrolled = useUi((s) => s.scrolled);
  const { canBack, canForward } = useHistoryNav();
  return (
    <header className="eu-titlebar" data-scrolled={scrolled || undefined} data-player-top={playerTop || undefined}>
      <div className="eu-nav-buttons">
        <IconButton icon={ChevronLeft} label="Retour" shortcut="Alt+←" size={28} disabled={!canBack} onClick={() => navigate(-1)} />
        <IconButton icon={ChevronRight} label="Avancer" shortcut="Alt+→" size={28} disabled={!canForward} onClick={() => navigate(1)} />
      </div>
      {playerTop ? (
        <div className="eu-titlebar__player">
          <PlayerBar variant="top" />
        </div>
      ) : (
        <CompactTitle />
      )}
      <div className="eu-titlebar__drag" aria-hidden="true" />
      <ContextPill />
      <ProfileMenuButton />
    </header>
  );
}
