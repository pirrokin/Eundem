/**
 * Écran de l'hôte en Mode Enceinte (kiosque, DESIGN §6.3), rendu en surcouche quand `useUi().kiosk` est vrai ; Échap
 * revient à l'appli (raccourci global) sans arrêter le Salon.
 *  Fond de pochette (dérive) ; à gauche pochette `min(46vh, 480px)`, titre, artiste, « Ajouté par ◉ Léa » ; à droite
 *  « ENSUITE » (3 morceaux et avatars) ; en bas à droite QR 180 px « Scanne pour piloter le Salon » + l'adresse en
 *  clair ; réactions en grand ; fil d'activité d'une ligne ; état de sortie « Sortie : … · connectée ».
 *  Contrôles et curseur masqués après 3 s sans souris. Mobile (web expérimental) : portrait, QR masqué.
 */
import './kiosk.css';
import { Minimize2, Speaker, TriangleAlert } from 'lucide-react';
import { AvatarStack } from '../../components/Avatar';
import { Button } from '../../components/Button';
import { Cover, GeneratedCover } from '../../components/Cover';
import { QrCode } from '../../components/QrCode';
import { formatDuration } from '../../lib/format';
import { useServerInfoQuery } from '../../lib/queries';
import { usePlaybackTime } from '../../state/position';
import { shortOutputName, useActiveOutput, usePresence, useSalon } from '../../state/salon';
import { speakerOutputId, useSpeaker } from '../../state/speaker';
import { useUi } from '../../state/ui';
import { useIsMobile } from '../../state/viewport';
import { ArtBackdrop, useIdle } from '../../features/salon/ArtBackdrop';
import { AddedBy } from '../../features/salon/common';
import { ReactionLayer } from '../../features/salon/controls';
import { inviteUrl } from '../../features/salon/Presence';
import { ActivityLine } from '../../features/salon/ActivityFeed';

function KioskProgress() {
  const time = usePlaybackTime('salon');
  const ratio = time.durationMs > 0 ? Math.min(1, time.positionMs / time.durationMs) : 0;
  return (
    <div className="eu-kiosk__progress" aria-hidden="true">
      <span>{formatDuration(time.positionMs)}</span>
      <span className="eu-kiosk__bar">
        <span style={{ transform: `scaleX(${ratio})` }} />
      </span>
      <span>{formatDuration(time.durationMs)}</span>
    </div>
  );
}

function OutputLine() {
  const session = useSalon((s) => s.session);
  const output = useActiveOutput();
  const sinkLabel = useSpeaker((s) => s.sinkLabel);
  const sinkLost = useSpeaker((s) => s.sinkLost);
  const registered = useSpeaker((s) => s.registered);
  const speakerName = useSpeaker((s) => s.name);
  const thisIsOutput = session?.outputId === speakerOutputId();
  const name = thisIsOutput ? (sinkLabel ?? shortOutputName(speakerName)) : output ? output.name : 'aucune';
  let state = 'connectée';
  let alert = false;
  if (!session || session.outputState === 'none') {
    state = 'aucune sortie choisie';
    alert = true;
  } else if (thisIsOutput && sinkLost) {
    state = 'déconnectée';
    alert = true;
  } else if (session.outputState === 'offline') {
    state = 'hors ligne';
    alert = true;
  } else if (session.outputState === 'busy') {
    state = 'occupée';
    alert = true;
  } else if (session.outputState === 'connecting' || (thisIsOutput && !registered)) {
    state = 'connexion…';
  } else if (!thisIsOutput) {
    state = 'joue le Salon';
  }
  return (
    <p className="eu-kiosk__output" data-alert={alert || undefined}>
      {alert ? <TriangleAlert size={16} strokeWidth={2} aria-hidden="true" /> : <Speaker size={16} strokeWidth={2} aria-hidden="true" />}
      Sortie{' '}: {name} · {state}
    </p>
  );
}

export function KioskView() {
  const session = useSalon((s) => s.session);
  const lastEvent = useSalon((s) => s.events[s.events.length - 1] ?? null);
  const presence = usePresence();
  const mobile = useIsMobile();
  const idle = useIdle(3000);
  useServerInfoQuery();
  const url = inviteUrl();
  const cur = session?.current ?? null;
  const next = (session?.queue ?? []).slice(0, 3);

  return (
    <div className="eu-kiosk" role="dialog" aria-modal="true" aria-label="Mode Enceinte" data-idle={idle || undefined} data-mobile={mobile || undefined}>
      <ArtBackdrop className="eu-kiosk__bg" coverId={cur?.track.coverId} />
      <div className="eu-kiosk__top">
        <span className="eu-kiosk__badge">
          <Speaker size={14} strokeWidth={2.25} aria-hidden="true" /> MODE ENCEINTE
        </span>
        {presence.people.length > 0 && <AvatarStack profiles={presence.people} size={32} max={5} label={`${presence.people.length} à l'écoute`} />}
        <span className="eu-kiosk__spacer" />
        <Button variant="glass" size="sm" icon={Minimize2} shortcut="Échap" tooltip="Revenir à l'appli (le Salon continue)" onClick={() => useUi.getState().setKiosk(false)} className="eu-kiosk__exit">
          Revenir à l'appli
        </Button>
      </div>
      <div className="eu-kiosk__main">
        <div className="eu-kiosk__now">
          <div className="eu-kiosk__art">
            {cur ? <Cover key={cur.track.id} coverId={cur.track.coverId} colors={cur.track.colors} size={480} radius="hero" eager /> : <GeneratedCover kind="salon" radius="hero" />}
            <ReactionLayer big />
          </div>
          <div className="eu-kiosk__meta">
            {cur ? (
              <>
                <h1 className="eu-kiosk__title">{cur.track.title}</h1>
                <p className="eu-kiosk__artist">{cur.track.artist}</p>
                <p className="eu-kiosk__added">
                  Ajouté par <AddedBy entry={cur} size={28} noSelf />
                </p>
                <KioskProgress />
              </>
            ) : (
              <>
                <h1 className="eu-kiosk__title">Le Salon est calme</h1>
                <p className="eu-kiosk__artist">Ajoute un morceau depuis ton téléphone pour lancer la musique.</p>
              </>
            )}
          </div>
        </div>
        <aside className="eu-kiosk__side">
          {next.length > 0 && (
            <section className="eu-kiosk__next" aria-label="Ensuite">
              <p className="eu-kiosk__label">Ensuite</p>
              <ol>
                {next.map((e) => (
                  <li key={e.id}>
                    <Cover coverId={e.track.coverId} colors={e.track.colors} size={64} radius="sm" />
                    <span className="eu-kiosk__next-meta">
                      <span className="eu-kiosk__next-title">{e.track.title}</span>
                      <span className="eu-kiosk__next-artist">{e.track.artist}</span>
                    </span>
                    <AddedBy entry={e} size={28} noSelf />
                  </li>
                ))}
              </ol>
            </section>
          )}
          {!mobile && (
            <section className="eu-kiosk__qr" aria-label="Rejoindre depuis un téléphone">
              <QrCode value={url} size={180} label={`QR code pour piloter le Salon : ${url}`} />
              <span className="eu-kiosk__qr-text">
                <strong>Scanne pour piloter le Salon</strong>
                <span className="eu-kiosk__url">{url}</span>
              </span>
            </section>
          )}
        </aside>
      </div>
      <div className="eu-kiosk__bottom">
        <ol className="eu-kiosk__ticker" aria-live="polite" aria-label="Dernière activité">
          {lastEvent && <ActivityLine key={lastEvent.id} event={lastEvent} />}
        </ol>
        <OutputLine />
      </div>
    </div>
  );
}
