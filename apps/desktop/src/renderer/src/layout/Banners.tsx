/**
 * Bandeaux de la coque : liseré Salon (2 px en haut de la fenêtre), connexion au serveur perdue (avec compte à
 * rebours), bannière de l'hôte en Mode Enceinte et alerte « Rallume l'enceinte ou reconnecte le Bluetooth ».
 */
import { useEffect, useState } from 'react';
import { Speaker } from 'lucide-react';
import { speakerController } from '../audio/speaker';
import { Banner } from '../components/Feedback';
import { useConnection } from '../state/connection';
import { usePlayer } from '../state/player';
import { shortOutputName, useSalon } from '../state/salon';
import { speakerOutputId, useSpeaker } from '../state/speaker';
import { NBSP } from '../lib/format';
import { ws } from '../lib/ws';

/** `.eu-salon-edge` : affiché seulement en contexte Salon. */
export function SalonEdge() {
  const salon = usePlayer((s) => s.context === 'salon');
  if (!salon) return null;
  return <div className="eu-salon-edge" aria-hidden="true" />;
}

function useCountdown(target: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (target === null) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [target]);
  return target === null ? null : Math.max(0, Math.ceil((target - now) / 1000));
}

/** « Connexion au serveur perdue · nouvelle tentative dans 5 s » [Réessayer]. */
export function ConnectionBanner() {
  const snap = useConnection((s) => s.ws);
  const seconds = useCountdown(snap.status === 'closed' ? snap.nextRetryAt : null);
  // Pas de bandeau pendant la toute première connexion ; ensuite il reste affiché pendant les nouvelles tentatives
  // (« connecting ») au lieu de disparaître et revenir, ce qui le réannoncerait à chaque essai.
  if (snap.status === 'open' || snap.status === 'idle' || snap.attempt < 1) return null;
  // Seul « Connexion au serveur perdue » est annoncé (une fois) ; le compte à rebours, mis à jour toutes les 500 ms, reste
  // hors de la région d'alerte (sinon il serait réannoncé à chaque seconde, DESIGN §12.3).
  return (
    <Banner
      kind="warning"
      action={{ label: 'Réessayer', onClick: () => ws.reconnectNow() }}
      detail={<span>{seconds !== null && seconds > 0 ? ` · nouvelle tentative dans ${seconds}${NBSP}s` : ' · nouvelle tentative…'}</span>}
    >
      Connexion au serveur perdue
    </Banner>
  );
}

/** Bannière de l'hôte (haut de la barre latérale) : « MODE ENCEINTE · Hisense connectée ». */
export function HostBanner({ rail }: { rail?: boolean }) {
  const enabled = useSpeaker((s) => s.enabled);
  const sinkLost = useSpeaker((s) => s.sinkLost);
  const registered = useSpeaker((s) => s.registered);
  const name = useSpeaker((s) => s.sinkLabel ?? shortOutputName(s.name));
  const active = useSalon((s) => s.session?.outputId === speakerOutputId());
  if (!enabled) return null;
  const status = sinkLost ? 'sink-lost' : !registered ? 'connecting' : 'ok';
  const text = sinkLost ? `${name} déconnectée` : !registered ? 'connexion…' : active ? `${name} connectée` : `${name} prête`;
  return (
    <div className="eu-host-banner" data-status={status} role="status" data-tooltip={rail ? `Mode Enceinte · ${text}` : undefined} data-tooltip-placement="right">
      <Speaker size={rail ? 18 : 14} strokeWidth={2} aria-hidden="true" />
      {!rail && (
        <span className="eu-host-banner__text">
          <strong>MODE ENCEINTE</strong> · {text}
        </span>
      )}
      <span className="eu-host-banner__dot" aria-hidden="true" />
    </div>
  );
}

/** Alerte de l'hôte quand la sortie audio a disparu (jamais de repli sur les haut-parleurs du PC). */
export function SinkLostBanner() {
  const sinkLost = useSpeaker((s) => s.sinkLost);
  if (!sinkLost) return null;
  return (
    <Banner kind="warning" action={{ label: 'Réessayer', onClick: () => void speakerController.retrySink() }}>
      Rallume l'enceinte ou reconnecte le Bluetooth
    </Banner>
  );
}
