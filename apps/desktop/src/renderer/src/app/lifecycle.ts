/**
 * Cycle de vie de l'appli :
 *  - `startServices()` (une fois, avant le rendu) : thème, miroir du Salon, invalidation des requêtes, moteur perso,
 *    Mode Enceinte, touches multimédia, mods, menus par défaut, toasts d'activité, contexte d'écoute annoncé au serveur
 *    (`hello.context` puis message `context` : présence et seuil du vote), profils rechargés sur `profiles.changed` ;
 *  - `useConnectedLifecycle(ready)` : connexion WebSocket (hello), Mode Enceinte au démarrage, relais des enceintes
 *    Cast vues en mDNS (devices.report), contexte par défaut sur mobile.
 */
import { useEffect } from 'react';
import type { CastDeviceReport, SessionEvent } from '@eundem/shared';
import { initMediaIntegration } from '../audio/media';
import { initSpeakerController } from '../audio/speaker';
import { initMonitorController } from '../audio/monitor';
import { initUpdateNotice } from './updateNotice';
import { registerLibraryMenus } from '../features/library/menus';
import { getDeviceId, deviceName } from '../lib/device';
import { appVersion, bridge, clientPlatform, isDesktop } from '../lib/env';
import { quote } from '../lib/format';
import { initQuerySync } from '../lib/queries';
import { getSetting, getSettingOr } from '../lib/storage';
import { ws } from '../lib/ws';
import { initMods } from '../mods/runtime';
import { useConnection, currentWsUrl } from '../state/connection';
import { initPlayer, storedContext, usePlayer } from '../state/player';
import { currentProfile, useProfiles } from '../state/profiles';
import { initSalonSync, onSalonEvent, useSalon } from '../state/salon';
import { useSpeaker } from '../state/speaker';
import { toast } from '../state/ui';
import { useViewport } from '../state/viewport';
import { initThemeRuntime } from '../theme/apply';
import { initAdminCodeGuards } from './adminCode';

/* ----------------------------------------------------------------------- Toasts d'activité */

const ACTIVITY_TYPES = new Set<SessionEvent['type']>(['added', 'skipped', 'joined', 'vote', 'playNow']);
let lastActivityToast = 0;
const addedCounts = new Map<string, { n: number; at: number }>();

function initActivityToasts(): () => void {
  const offEvents = onSalonEvent((e) => {
    const me = useProfiles.getState().currentId;
    const inSalon = usePlayer.getState().context === 'salon';
    if (!inSalon) return;
    // Pannes : toujours signalées (même en mode Discret).
    if (e.type === 'outputLost') {
      toast({ message: e.text, kind: 'warning', mergeKey: 'output-state' });
      return;
    }
    if (e.type === 'outputBack') {
      toast({ message: e.text, kind: 'success', mergeKey: 'output-state' });
      return;
    }
    if (getSettingOr('salon.discreet', false)) return;
    if (!ACTIVITY_TYPES.has(e.type) || (e.actor && e.actor.id === me)) return;
    const key = `${e.actor?.id ?? 'x'}:${e.type}`;
    const now = Date.now();
    if (e.type === 'added' && e.actor) {
      const prev = addedCounts.get(key);
      const n = (prev && now - prev.at < 4000 ? prev.n : 0) + (e.trackIds?.length ?? 1);
      addedCounts.set(key, { n, at: now });
      const isMerge = !!prev && now - prev.at < 4000;
      if (!isMerge && now - lastActivityToast < 10_000) return;
      if (!isMerge) lastActivityToast = now;
      toast({
        message: n > 1 ? `${e.actor.name} a ajouté ${n} morceaux` : e.text,
        kind: 'activity',
        profile: e.actor,
        mergeKey: key,
        merge: () => `${e.actor!.name} a ajouté ${n} morceaux`,
      });
      return;
    }
    if (now - lastActivityToast < 10_000) return;
    lastActivityToast = now;
    toast({ message: e.text, kind: 'activity', profile: e.actor, mergeKey: key });
  });

  // « Ton morceau « TV » passe maintenant » : une entrée que j'ai ajoutée devient le morceau en cours.
  const offCurrent = useSalon.subscribe((cur, prev) => {
    const now = cur.session?.current;
    const before = prev.session?.current;
    if (!now || now.id === before?.id || !before) return;
    const me = useProfiles.getState().currentId;
    if (me && now.addedBy?.id === me && usePlayer.getState().context === 'salon') {
      toast({ message: `Ton morceau ${quote(now.track.title)} passe maintenant`, kind: 'activity', profile: now.addedBy });
    }
  });
  return () => {
    offEvents();
    offCurrent();
  };
}

/* ----------------------------------------------------------------------------- Services */

let started = false;

export function startServices(): void {
  if (started) return;
  started = true;
  ws.setHelloProvider(() => {
    const p = useProfiles.getState();
    const profile = currentProfile();
    const token = p.admin && p.admin.profileId === p.currentId && p.admin.expiresAt > Date.now() ? p.admin.token : null;
    return {
      deviceId: getDeviceId(),
      profileId: p.currentId,
      deviceName: deviceName(profile?.name ?? getSetting('profile.cache')?.name ?? null),
      platform: clientPlatform(),
      app: isDesktop ? 'desktop' : 'web',
      appVersion,
      adminToken: token,
      // Sans ce champ, le serveur compte l'appareil « à l'écoute dans le Salon » (défaut) même en écoute perso.
      context: usePlayer.getState().context,
    };
  });
  initThemeRuntime();
  initSalonSync();
  initQuerySync(() => useProfiles.getState().currentId);
  initPlayer();
  initSpeakerController();
  initMonitorController();
  initUpdateNotice();
  initMediaIntegration();
  initMods();
  registerLibraryMenus();
  initActivityToasts();
  initAdminCodeGuards();
  // Contexte d'écoute (Écoute perso ↔ Salon) : présence, « X a rejoint le Salon », seuil du vote pour passer.
  usePlayer.subscribe((cur, prev) => {
    if (cur.context !== prev.context) ws.send({ t: 'context', context: cur.context });
  });
  // Profil créé, renommé, supprimé ailleurs : la liste (et le profil courant, son statut admin) suit ; un profil courant
  // supprimé ramène à « Qui écoute ? » (load → signOut → app/gate.ts).
  ws.on('profiles.changed', () => void useProfiles.getState().load().catch(() => undefined));
}

/* ---------------------------------------------------------------------- Connecté (gate « ready ») */

let lastCastDevices: CastDeviceReport[] = [];
let speakerAutoStarted = false;

export function useConnectedLifecycle(ready: boolean): void {
  const serverUrl = useConnection((s) => s.serverUrl);
  const profileId = useProfiles((s) => s.currentId);

  useEffect(() => {
    if (!ready || !profileId) return;
    ws.connect(currentWsUrl());
  }, [ready, profileId, serverUrl]);

  useEffect(() => {
    if (!ready) return;
    const offs: Array<() => void> = [];
    offs.push(
      ws.on('welcome', (m) => {
        // Serveur revenu : rafraîchir ce qui a pu manquer (profils, infos) et les enceintes Cast vues localement.
        if (!useProfiles.getState().loaded) void useProfiles.getState().load().catch(() => undefined);
        if (useConnection.getState().status !== 'online') void useConnection.getState().refresh();
        if (lastCastDevices.length) ws.send({ t: 'devices.report', devices: lastCastDevices });
        bridge?.discovery.refresh();
        // Mobile : contexte Salon par défaut si une sortie du Salon est en ligne (le téléphone est une télécommande).
        if (storedContext() === undefined && useViewport.getState().viewport === 'mobile') {
          const online = m.devices.some((d) => d.online && d.id === m.session.outputId);
          usePlayer.getState().setContext(online ? 'salon' : 'local', { silent: true });
        }
      }),
    );
    if (bridge) {
      offs.push(
        bridge.discovery.onCastDevices((devices) => {
          lastCastDevices = devices;
          ws.send({ t: 'devices.report', devices });
        }),
      );
    }
    // Mode Enceinte : « activer au démarrage ».
    if (!speakerAutoStarted) {
      speakerAutoStarted = true;
      const s = useSpeaker.getState();
      if (s.autoStart && !s.enabled) s.setEnabled(true);
    }
    return () => offs.forEach((off) => off());
  }, [ready]);
}
