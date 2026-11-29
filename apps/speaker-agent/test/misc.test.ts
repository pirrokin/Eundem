import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backoff } from '../src/backoff.js';
import { ClockSync } from '../src/clock.js';
import { toWebSocketUrl } from '../src/connection.js';
import { defaultConfigDir, loadOrCreateDeviceId } from '../src/device-id.js';
import { createLogger, type LogLevel } from '../src/log.js';
import { buildMpvArgs, defaultIpcPath, mpvEnvironment } from '../src/mpv/options.js';
import { formatDelay } from '../src/util.js';

const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe('Backoff', () => {
  it('0,5 s → 10 s puis plafonne, et repart de zéro', () => {
    const b = new Backoff();
    expect([b.next(), b.next(), b.next(), b.next(), b.next(), b.next(), b.next()]).toEqual([500, 1000, 2000, 4000, 8000, 10_000, 10_000]);
    b.reset();
    expect(b.next()).toBe(500);
  });
});

describe('ClockSync', () => {
  it('offset = serverTime - (envoi + rtt / 2), mesure au plus petit rtt', () => {
    const c = new ClockSync();
    c.addSample(1000, 6100, 1200); // rtt 200 → offset 6100 - 1100 = 5000
    expect(c.offsetMs).toBe(5000);
    c.addSample(2000, 7040, 2020); // rtt 20 → offset 7040 - 2010 = 5030
    expect(c.offsetMs).toBe(5030);
    expect(c.rttMs).toBe(20);
    c.addSample(3000, 8300, 3500); // rtt 500 (offset 5050, compatible), ignoré au profit du rtt 20
    expect(c.offsetMs).toBe(5030);
    expect(c.sampleCount).toBe(3);
    expect(c.serverNow(10_000)).toBe(15_030);
  });

  it("sans mesure : repli sur l'heure système", () => {
    const c = new ClockSync();
    expect(Math.abs(c.serverNow() - Date.now())).toBeLessThan(50);
  });

  it("base locale monotone : un saut de l'heure système (NTP au démarrage d'un Pi) ne change rien", () => {
    let mono = 50_000;
    const c = new ClockSync(8, () => mono);
    const serverAt = (m: number): number => 1_800_000_000_000 + m; // horloge du serveur, stable
    c.addSample(mono, serverAt(mono + 4), mono + 8);
    mono += 10_000;
    expect(c.serverNow()).toBe(serverAt(mono));
    // L'heure système avance de 3 jours d'un coup : ni la mesure ni l'heure serveur estimée n'en dépendent.
    const realNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 3 * 86_400_000);
    mono += 10_000;
    expect(c.serverNow()).toBe(serverAt(mono));
    c.addSample(mono, serverAt(mono + 2), mono + 4);
    expect(c.serverNow(mono + 4)).toBe(serverAt(mono + 4));
  });

  it("horloge du serveur réglée d'un coup : les mesures d'avant sont oubliées aussitôt", () => {
    const c = new ClockSync();
    c.addSample(0, 1_000_004, 8); // rtt 8 → offset 1 000 000
    c.addSample(10_000, 1_010_010, 10_020); // rtt 20 → offset 1 000 000
    expect(c.offsetMs).toBe(1_000_000);
    // Le serveur avance de 3 jours : une seule mesure, même moins précise, suffit à suivre.
    const jump = 3 * 86_400_000;
    c.addSample(20_000, 1_020_025 + jump, 20_050); // rtt 50
    expect(c.sampleCount).toBe(1);
    expect(c.offsetMs).toBe(1_000_000 + jump);
    // Petits écarts (dans l'incertitude des mesures) : rien n'est oublié.
    c.addSample(30_000, 1_030_000 + jump + 20, 30_030); // rtt 30, offset +5 ms
    expect(c.sampleCount).toBe(2);
  });

  it('oublie les vieilles mesures et ignore les absurdes', () => {
    const c = new ClockSync(2);
    c.addSample(0, 100, 10);
    c.addSample(100, 300, 150);
    c.addSample(200, 400, 260);
    expect(c.sampleCount).toBe(2);
    expect(c.rttMs).toBe(50);
    expect(c.addSample(500, 600, 400)).toBeNull();
    expect(c.addSample(Number.NaN, 1, 2)).toBeNull();
  });
});

describe('device-id', () => {
  it('génère un identifiant, le conserve, puis le relit', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'eundem-speaker-test-'));
    dirs.push(dir);
    const sub = path.join(dir, 'config', 'eundem-speaker');
    const first = await loadOrCreateDeviceId(sub);
    expect(first.source).toBe('created');
    expect(first.deviceId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await readFile(path.join(sub, 'device-id'), 'utf8')).trim()).toBe(first.deviceId);
    const second = await loadOrCreateDeviceId(sub);
    expect(second).toMatchObject({ source: 'file', deviceId: first.deviceId });
  });

  it('remplace un fichier invalide', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'eundem-speaker-test-'));
    dirs.push(dir);
    await writeFile(path.join(dir, 'device-id'), 'pas valide !\n');
    const r = await loadOrCreateDeviceId(dir);
    expect(r.source).toBe('created');
    expect(r.deviceId).not.toBe('pas valide !');
  });

  it('dossier de configuration par plateforme', () => {
    expect(defaultConfigDir({ APPDATA: 'C:\\Users\\k\\AppData\\Roaming' }, 'win32', 'C:\\Users\\k')).toBe('C:\\Users\\k\\AppData\\Roaming\\eundem-speaker');
    expect(defaultConfigDir({}, 'linux', '/var/lib/eundem-speaker')).toBe('/var/lib/eundem-speaker/.config/eundem-speaker');
    expect(defaultConfigDir({ XDG_CONFIG_HOME: '/etc/xdg-test' }, 'linux', '/home/pi')).toBe('/etc/xdg-test/eundem-speaker');
    expect(defaultConfigDir({ XDG_CONFIG_HOME: 'relatif' }, 'linux', '/home/pi')).toBe('/home/pi/.config/eundem-speaker');
  });
});

describe('options mpv', () => {
  it('arguments de lancement', () => {
    const args = buildMpvArgs({ ipcPath: '/tmp/x.sock', audioDevice: 'pipewire/bluez_output.AA.1' });
    expect(args).toEqual(
      expect.arrayContaining([
        '--idle=yes',
        '--no-video',
        '--no-config',
        '--ytdl=no',
        '--input-ipc-server=/tmp/x.sock',
        '--keep-open=no',
        '--prefetch-playlist=yes',
        '--audio-device=pipewire/bluez_output.AA.1',
        '--msg-level=all=error',
      ]),
    );
    expect(buildMpvArgs({ ipcPath: 'p', verbose: true })).toContain('--msg-level=all=warn');
    expect(buildMpvArgs({ ipcPath: 'p' }).some((a) => a.startsWith('--audio-device'))).toBe(false);
  });

  it('chemin IPC : tube nommé sous Windows, socket Unix ailleurs', () => {
    expect(defaultIpcPath('win32', 42, 'C:\\Temp', 'ab12')).toBe('\\\\.\\pipe\\eundem-speaker-42-ab12');
    expect(defaultIpcPath('linux', 42, '/tmp', 'ab12')).toBe('/tmp/eundem-speaker-42-ab12.sock');
  });

  it('XDG_RUNTIME_DIR ajouté pour PipeWire quand il manque (service systemd), même avant la création du dossier', () => {
    expect(mpvEnvironment({ PATH: '/usr/bin' }, 'linux', 998)).toEqual({ PATH: '/usr/bin', XDG_RUNTIME_DIR: '/run/user/998' });
    expect(mpvEnvironment({ XDG_RUNTIME_DIR: '/run/user/1000' }, 'linux', 998)).toEqual({ XDG_RUNTIME_DIR: '/run/user/1000' });
    // Le dossier n'est pas vérifié : un agent démarré avant la session « linger » trouvera PipeWire plus tard.
    expect(mpvEnvironment({}, 'linux', 998)).toEqual({ XDG_RUNTIME_DIR: '/run/user/998' });
    expect(mpvEnvironment({}, 'linux', undefined)).toEqual({});
    expect(mpvEnvironment({}, 'win32', undefined)).toEqual({});
  });
});

describe('divers', () => {
  it('adresse WebSocket', () => {
    expect(toWebSocketUrl('http://192.168.1.67:4747')).toBe('ws://192.168.1.67:4747/api/ws');
    expect(toWebSocketUrl('https://eundem.lab')).toBe('wss://eundem.lab/api/ws');
  });

  it('journal : format terminal et journald, debug seulement en mode détaillé', () => {
    const lines: Array<[LogLevel, string]> = [];
    const write = (level: LogLevel, line: string): void => {
      lines.push([level, line]);
    };
    const term = createLogger({ journald: false, write });
    term.debug('caché');
    term.info('Connecté');
    expect(lines).toHaveLength(1);
    expect(lines[0]![1]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} info {3}Connecté$/);
    const journal = createLogger({ journald: true, verbose: true, write });
    journal.debug('détail');
    journal.warn('Attention');
    journal.error('Panne');
    expect(lines.slice(1).map((l) => l[1])).toEqual(['<7>détail', '<4>Attention', '<3>Panne']);
  });

  it('formatDelay', () => {
    expect(formatDelay(500)).toBe('0,5 s');
    expect(formatDelay(10_000)).toBe('10 s');
  });
});
