/**
 * Contrôle de l'en-tête Origin des requêtes qui pilotent le Salon (WebSocket /api/ws, commandes REST).
 * Le serveur n'a pas de mot de passe (réseau local) : sans ce contrôle, n'importe quelle page web ouverte dans le
 * navigateur d'un membre de la famille pourrait ouvrir ws://<serveur>/api/ws et piloter le Salon, lire la présence,
 * voler les output.sync d'une sortie (détournement de WebSocket inter-sites), ou poster des commandes REST.
 *
 * Acceptés :
 *  - aucun en-tête Origin : agent enceinte (Node), appli Windows installée en fetch (page file://), scripts, curl ;
 *  - « file:// » : WebSocket de l'appli Windows installée (renderer chargé depuis un fichier) ;
 *  - même hôte que l'en-tête Host : version web servie par le serveur (ou par un proxy qui conserve Host) ;
 *  - localhost / 127.0.0.1 / [::1] : développement (serveur Vite d'electron-vite) ;
 *  - l'URL publique configurée et la liste explicite (EUNDEM_ALLOWED_ORIGINS, séparées par des virgules).
 * Refusés : toute autre origine, et « null » (page opaque, iframe sandbox : précisément ce qu'utiliserait un site hostile).
 * Limite connue : la comparaison avec l'en-tête Host ne protège pas d'un rebond DNS (DNS rebinding).
 */

function defaultPort(protocol: string): string {
  return protocol === 'https:' ? '443' : '80';
}

function parseHostHeader(host: string): { hostname: string; port: string | null } | null {
  try {
    const u = new URL(`http://${host}`);
    return { hostname: u.hostname.toLowerCase(), port: u.port || null };
  } catch {
    return null;
  }
}

/** Liste d'origines « https://a.lan,http://b:4747 » → tableau (entrées vides ignorées). */
export function parseOriginList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * @param origin en-tête Origin tel que reçu (absent, ou tableau si répété)
 * @param host en-tête Host brut (jamais X-Forwarded-Host : une page peut le fabriquer via fetch)
 * @param trusted URL d'origines explicitement autorisées (URL publique, liste de configuration)
 */
export function isAllowedOrigin(origin: unknown, host: unknown, trusted: readonly string[]): boolean {
  if (origin === undefined || origin === null || origin === '') return true;
  if (typeof origin !== 'string') return false;
  if (origin === 'file://') return true;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const hostname = u.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') return true;
  const port = u.port || defaultPort(u.protocol);
  if (typeof host === 'string' && host) {
    const h = parseHostHeader(host);
    if (h && h.hostname === hostname && (h.port ?? defaultPort(u.protocol)) === port) return true;
  }
  for (const t of trusted) {
    try {
      const tu = new URL(t);
      if (tu.protocol === u.protocol && tu.hostname.toLowerCase() === hostname && (tu.port || defaultPort(tu.protocol)) === port) {
        return true;
      }
    } catch {
      /* entrée invalide ignorée */
    }
  }
  return false;
}
