/**
 * Racine : fournisseurs (TanStack Query, HashRouter — l'appli est chargée en file:// sous Electron), porte d'entrée
 * (serveur, première configuration, « Qui écoute ? »), coque et routes, raccourcis globaux, aide des raccourcis.
 */
import { Component, useEffect, type ErrorInfo, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { RotateCcw } from 'lucide-react';
import { AppShell } from '../layout/AppShell';
import { registerNavigate, notifyRoute } from '../lib/navigation';
import { queryClient } from '../lib/queries';
import { OnboardingView } from '../views/onboarding/OnboardingView';
import { HomeView } from '../views/home/HomeView';
import { SearchView } from '../views/search/SearchView';
import { RecentView } from '../views/library/RecentView';
import { ArtistsView } from '../views/library/ArtistsView';
import { ArtistView } from '../views/library/ArtistView';
import { AlbumsView } from '../views/library/AlbumsView';
import { AlbumView } from '../views/library/AlbumView';
import { SongsView } from '../views/library/SongsView';
import { GenresView } from '../views/library/GenresView';
import { GenreView } from '../views/library/GenreView';
import { FavoritesView } from '../views/library/FavoritesView';
import { PlaylistsView } from '../views/playlists/PlaylistsView';
import { PlaylistView } from '../views/playlists/PlaylistView';
import { SalonView } from '../views/salon/SalonView';
import { SettingsView } from '../views/settings/SettingsView';
import { bootGate, useGate } from './gate';
import { useConnectedLifecycle } from './lifecycle';
import { ShortcutsHelp } from './ShortcutsHelp';
import { useGlobalShortcuts } from './shortcuts';
import { BootSplash } from './BootSplash';
import { LogoTintDefs } from '../components/LogoMark';

/** Table des routes (toutes les vues ; kiosque et plein écran sont des surcouches d'état, cf. ui.kiosk / ui.fullscreen). */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<HomeView />} />
      <Route path="/salon" element={<SalonView />} />
      <Route path="/search" element={<SearchView />} />
      <Route path="/library/recent" element={<RecentView />} />
      <Route path="/library/artists" element={<ArtistsView />} />
      <Route path="/artist/:id" element={<ArtistView />} />
      <Route path="/library/albums" element={<AlbumsView />} />
      <Route path="/album/:id" element={<AlbumView />} />
      <Route path="/library/songs" element={<SongsView />} />
      <Route path="/library/genres" element={<GenresView />} />
      <Route path="/genre/:name" element={<GenreView />} />
      <Route path="/library/favorites" element={<FavoritesView />} />
      <Route path="/playlists" element={<PlaylistsView />} />
      <Route path="/playlist/:id" element={<PlaylistView />} />
      <Route path="/settings/:section?" element={<SettingsView />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

/** Relie le routeur aux modules hors React (navigation des mods et toasts, événement « route » des mods). */
function RouterBridge() {
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    registerNavigate((path, opts) => navigate(path, { replace: opts?.replace }));
    return () => registerNavigate(null);
  }, [navigate]);
  useEffect(() => {
    notifyRoute(location.pathname);
  }, [location.pathname]);
  return null;
}

function Main() {
  const gate = useGate((s) => s.gate);
  const ready = gate === 'ready';
  useEffect(() => {
    void bootGate();
  }, []);
  useConnectedLifecycle(ready);
  useGlobalShortcuts(ready);
  if (gate === 'boot') return <div className="eu-boot" aria-busy="true" />;
  if (!ready) return <OnboardingView />;
  return (
    <AppShell>
      <AppRoutes />
      <ShortcutsHelp />
    </AppShell>
  );
}

/* ----------------------------------------------------------------- Filet de sécurité */

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[eundem] erreur de rendu', error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="eu-crash" role="alert">
        <h1 className="eu-page-title">Oups, l'affichage a planté</h1>
        <p>{this.state.error.message}</p>
        <button type="button" className="eu-btn" data-variant="primary" data-size="lg" onClick={() => location.reload()}>
          <RotateCcw size={18} aria-hidden="true" />
          <span className="eu-btn__label">Recharger</span>
        </button>
      </div>
    );
  }
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <HashRouter>
          <RouterBridge />
          <Main />
          <BootSplash />
          <LogoTintDefs />
        </HashRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
