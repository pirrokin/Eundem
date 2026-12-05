/**
 * « Écouter aussi ici » (audio/monitor.ts) : cet appareil suit le Salon en plus de l'enceinte (casque…).
 * Mémorisé par appareil ; `latencyMs` avance la lecture locale pour compenser un casque Bluetooth (négatif : la
 * retarde, quand c'est l'enceinte qui est en retard).
 */
import { create } from 'zustand';
import type { PlaybackStatus } from '@eundem/shared';
import { getSettingOr, setSetting } from '../lib/storage';

interface MonitorState {
  enabled: boolean;
  /** Avance de la lecture locale, ms (−500 à 500). */
  latencyMs: number;
  /** Volume du casque (0–1), indépendant du volume du Salon. */
  volume: number;
  status: PlaybackStatus;
  setEnabled(on: boolean): void;
  setLatency(ms: number): void;
  setVolume(v: number): void;
}

export const useMonitor = create<MonitorState>()((set) => ({
  enabled: getSettingOr('salon.listenHere', false),
  latencyMs: getSettingOr('salon.listenLatencyMs', 0),
  volume: getSettingOr('salon.listenVolume', 0.8),
  status: 'idle',
  setEnabled(on) {
    set({ enabled: on });
    setSetting('salon.listenHere', on);
  },
  setLatency(ms) {
    const v = Math.max(-500, Math.min(500, Math.round(ms)));
    set({ latencyMs: v });
    setSetting('salon.listenLatencyMs', v);
  },
  setVolume(v) {
    const vol = Math.max(0, Math.min(1, v));
    set({ volume: vol });
    setSetting('salon.listenVolume', vol);
  },
}));
