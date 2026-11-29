/**
 * Navigation hors composants (mods, raccourcis, toasts « Voir ») : le routeur enregistre sa fonction au montage.
 */
type NavigateFn = (path: string, opts?: { replace?: boolean }) => void;

let navigateFn: NavigateFn | null = null;
let currentPath = '/';
const routeListeners = new Set<(path: string) => void>();

export function registerNavigate(fn: NavigateFn | null): void {
  navigateFn = fn;
}

export function navigate(path: string, opts?: { replace?: boolean }): void {
  if (navigateFn) navigateFn(path, opts);
  else location.hash = `#${path}`;
}

/** Appelé par le routeur à chaque changement d'URL. */
export function notifyRoute(path: string): void {
  if (path === currentPath) return;
  currentPath = path;
  for (const cb of [...routeListeners]) cb(path);
}

export function getCurrentPath(): string {
  return currentPath;
}

export function onRouteChange(cb: (path: string) => void): () => void {
  routeListeners.add(cb);
  return () => routeListeners.delete(cb);
}
