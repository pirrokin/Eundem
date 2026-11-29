/**
 * Coque de l'appli (DESIGN §4) : fond, liseré Salon, barre latérale, barre de titre, colonne de contenu défilante,
 * panneau droit, barre de lecture, surcouches (toasts, menus, dialogues, info-bulles, zone de dépôt, envoi,
 * sélecteur de sortie, plein écran, kiosque). Sous 720 px (web) : coque mobile (§6.0).
 * Attributs d'état de `.eu-app` : data-context, data-output-kind, data-output-state, data-speaker-mode, data-role,
 * data-route, data-panel, data-modal-open, data-fullscreen (DESIGN §11.3).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Library, House, Search, Speaker } from 'lucide-react';
import { mobileTabOf, routeInfo } from '../app/routeMeta';
import { Avatar } from '../components/Avatar';
import { ContextPill } from '../components/ContextPill';
import { DialogHost } from '../components/Dialog';
import { MenuHost } from '../components/Menu';
import { ToastStack } from '../components/Toasts';
import { TooltipHost } from '../components/Tooltip';
import { OutputPicker } from '../features/salon/OutputPicker';
import { UploadPanel } from '../features/upload/UploadPanel';
import { ScrollElementContext } from '../lib/hooks';
import { isDesktop } from '../lib/env';
import { Backdrop } from '../theme/Backdrop';
import { FullscreenPlayer } from '../views/fullscreen/FullscreenPlayer';
import { KioskView } from '../views/kiosk/KioskView';
import { usePlayer } from '../state/player';
import { useCurrentProfile, useIsAdmin } from '../state/profiles';
import { useActiveOutput, useSalon } from '../state/salon';
import { useSpeaker } from '../state/speaker';
import { effectiveOptions, useTheme } from '../state/theme';
import { useUi } from '../state/ui';
import { useViewport } from '../state/viewport';
import { ConnectionBanner, SalonEdge, SinkLostBanner } from './Banners';
import { DropZone } from './DropZone';
import { MiniPlayer, PlayerBar } from './PlayerBar';
import { SidePanel } from './SidePanel';
import { Sidebar } from './Sidebar';
import { TitleBar } from './TitleBar';
import { WindowControls } from './WindowControls';

/* ---------------------------------------------------------------- Colonne défilante */

function useMainScroller(): [HTMLElement | null, (el: HTMLElement | null) => void, () => void] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const frame = useRef(0);
  const onScroll = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      useUi.getState().setScrolled((el?.scrollTop ?? 0) > 8);
    });
  }, [el]);
  return [el, setEl, onScroll];
}

function ScrollToTopOnRoute({ el }: { el: HTMLElement | null }) {
  const location = useLocation();
  useEffect(() => {
    el?.scrollTo({ top: 0 });
    useUi.getState().setScrolled(false);
  }, [location.pathname, el]);
  return null;
}

/* ------------------------------------------------------------------------ Surcouches */

function Overlays() {
  const outputPicker = useUi((s) => s.outputPicker);
  const fullscreen = useUi((s) => s.fullscreen);
  const kiosk = useUi((s) => s.kiosk);
  return (
    <>
      <DropZone />
      <UploadPanel />
      {fullscreen && <FullscreenPlayer />}
      {kiosk && <KioskView />}
      {outputPicker && <OutputPicker anchor={outputPicker} onClose={() => useUi.getState().closeOutputPicker()} />}
      <ToastStack />
      <MenuHost />
      <DialogHost />
      <TooltipHost />
    </>
  );
}

/* -------------------------------------------------------------------------- Attributs */

function useAppAttributes(): Record<string, string | undefined> {
  const location = useLocation();
  const ctx = usePlayer((s) => s.context);
  const output = useActiveOutput();
  const outputState = useSalon((s) => s.session?.outputState ?? 'none');
  const speaker = useSpeaker((s) => s.enabled);
  const admin = useIsAdmin();
  const panelOpen = useUi((s) => s.panelOpen);
  const panelTab = useUi((s) => s.panelTab);
  const modal = useUi((s) => s.dialogs.length > 0);
  const fullscreen = useUi((s) => s.fullscreen);
  return {
    'data-context': ctx,
    'data-output-kind': output?.kind ?? 'none',
    'data-output-state': outputState,
    'data-speaker-mode': String(speaker),
    'data-role': admin ? 'admin' : 'member',
    'data-route': routeInfo(location.pathname).key,
    'data-panel': panelOpen ? panelTab : 'closed',
    'data-modal-open': modal ? 'true' : undefined,
    'data-fullscreen': fullscreen ? 'true' : undefined,
  };
}

/* ---------------------------------------------------------------------- Coque desktop */

function DesktopShell({ children }: { children: ReactNode }) {
  const attrs = useAppAttributes();
  const [scrollEl, setScrollEl, onScroll] = useMainScroller();
  const railForced = useViewport((s) => s.railForced || s.viewport !== 'desktop');
  const panelPushed = useViewport((s) => s.panelPushed);
  const sidebarPref = useTheme((s) => effectiveOptions(s).sidebar);
  const wantsTop = useTheme((s) => effectiveOptions(s).playerPosition === 'top');
  const wideEnough = useViewport((s) => s.width >= 960);
  const playerTop = wantsTop && wideEnough;
  const panelOpen = useUi((s) => s.panelOpen);
  const sidebarWidth = useUi((s) => s.sidebarWidth);
  const panelWidth = useUi((s) => s.panelWidth);
  const rail = railForced || sidebarPref === 'rail';
  return (
    <div
      className="eu-app"
      data-shell="desktop"
      data-rail={rail || undefined}
      data-player-top={playerTop || undefined}
      data-panel-pushed={(panelOpen && panelPushed) || undefined}
      style={{ ['--eu-sidebar-w' as string]: `${sidebarWidth}px`, ['--eu-panel-w' as string]: `${panelWidth}px` }}
      {...attrs}
    >
      <a className="eu-skip-link" href="#eu-main" onClick={(e) => {
        e.preventDefault();
        scrollEl?.focus();
      }}>
        Aller au contenu
      </a>
      <Backdrop />
      <SalonEdge />
      {/* Ordre du DOM = ordre de tabulation (DESIGN §12.2) : barre de titre (et contrôles de fenêtre) → barre latérale
          → vue → panneau droit → barre de lecture. Le placement visuel est absolu. */}
      <TitleBar playerTop={playerTop} />
      {isDesktop && <WindowControls />}
      <Sidebar rail={rail} />
      <div className="eu-content">
        <div className="eu-banners">
          <ConnectionBanner />
          <SinkLostBanner />
        </div>
        <main id="eu-main" ref={setScrollEl} className="eu-main" tabIndex={-1} onScroll={onScroll}>
          <ScrollElementContext.Provider value={scrollEl}>
            <ScrollToTopOnRoute el={scrollEl} />
            <div className="eu-main__inner">{children}</div>
          </ScrollElementContext.Provider>
        </main>
      </div>
      {panelOpen && <SidePanel overlay={!panelPushed} />}
      {!playerTop && <PlayerBar variant="bottom" />}
      <Overlays />
    </div>
  );
}

/* ----------------------------------------------------------------------- Coque mobile */

function MobileShell({ children }: { children: ReactNode }) {
  const attrs = useAppAttributes();
  const location = useLocation();
  const navigate = useNavigate();
  const [scrollEl, setScrollEl, onScroll] = useMainScroller();
  const scrolled = useUi((s) => s.scrolled);
  const profile = useCurrentProfile();
  const ctx = usePlayer((s) => s.context);
  const info = routeInfo(location.pathname);
  const tab = mobileTabOf(info.key);
  const tabs = [
    { key: 'home', label: 'Accueil', icon: House, to: '/' },
    { key: 'salon', label: 'Salon', icon: Speaker, to: '/salon' },
    { key: 'search', label: 'Rechercher', icon: Search, to: '/search' },
    { key: 'library', label: 'Bibliothèque', icon: Library, to: '/library/albums' },
  ] as const;
  return (
    <div className="eu-app" data-shell="mobile" {...attrs}>
      <Backdrop />
      <SalonEdge />
      <header className="eu-mobile-topbar" data-scrolled={scrolled || undefined}>
        <h1 className="eu-mobile-topbar__title">{info.title}</h1>
        <ContextPill compact />
        <button type="button" className="eu-mobile-topbar__avatar" aria-label="Profil et réglages" onClick={() => navigate('/settings')}>
          <Avatar profile={profile} size={28} decorative />
        </button>
      </header>
      <ConnectionBanner />
      <main id="eu-main" ref={setScrollEl} className="eu-main" tabIndex={-1} onScroll={onScroll}>
        <ScrollElementContext.Provider value={scrollEl}>
          <ScrollToTopOnRoute el={scrollEl} />
          <div className="eu-main__inner">{children}</div>
        </ScrollElementContext.Provider>
      </main>
      <MiniPlayer />
      <nav className="eu-tabbar" aria-label="Navigation">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            className="eu-tabbar__item"
            aria-current={tab === t.key ? 'page' : undefined}
            data-tone={t.key === 'salon' && ctx === 'salon' ? 'salon' : undefined}
            onClick={() => navigate(t.to)}
          >
            <t.icon size={22} strokeWidth={1.75} aria-hidden="true" />
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
      <Overlays />
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const mobile = useViewport((s) => s.viewport === 'mobile');
  return mobile ? <MobileShell>{children}</MobileShell> : <DesktopShell>{children}</DesktopShell>;
}
