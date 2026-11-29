import { describe, expect, it } from 'vitest';
import { normalizeServerUrl, parseCli, USAGE, type AgentConfig } from '../src/cli.js';

function config(argv: string[], env: Record<string, string> = {}): AgentConfig {
  const r = parseCli(argv, env, 'raspberrypi');
  if (r.kind !== 'run') throw new Error(`résultat inattendu : ${JSON.stringify(r)}`);
  return r.config;
}

describe('parseCli', () => {
  it('lit toutes les options', () => {
    expect(
      config([
        '--server',
        'http://192.168.1.67:4747',
        '--name',
        'Raspberry du salon',
        '--mpv',
        '/usr/bin/mpv',
        '--device-id',
        'rpi-salon',
        '--audio-device',
        'pipewire/bluez_output.AA_BB.1',
        '--verbose',
      ]),
    ).toEqual({
      serverUrl: 'http://192.168.1.67:4747',
      name: 'Raspberry du salon',
      mpvPath: '/usr/bin/mpv',
      deviceId: 'rpi-salon',
      audioDevice: 'pipewire/bluez_output.AA_BB.1',
      verbose: true,
    });
  });

  it('accepte la forme --option=valeur', () => {
    expect(config(['--server=http://h:1', '--name=Salon']).name).toBe('Salon');
  });

  it("reprend les variables d'environnement, les options ayant priorité", () => {
    const env = {
      EUNDEM_SERVER: 'http://10.0.0.2:4747',
      EUNDEM_SPEAKER_NAME: 'Enceinte cuisine',
      EUNDEM_MPV: 'C:\\mpv\\mpv.exe',
      EUNDEM_DEVICE_ID: 'cuisine-01',
      EUNDEM_AUDIO_DEVICE: 'alsa/plughw:CARD=Headphones,DEV=0',
      EUNDEM_VERBOSE: 'oui',
    };
    expect(config([], env)).toEqual({
      serverUrl: 'http://10.0.0.2:4747',
      name: 'Enceinte cuisine',
      mpvPath: 'C:\\mpv\\mpv.exe',
      deviceId: 'cuisine-01',
      audioDevice: 'alsa/plughw:CARD=Headphones,DEV=0',
      verbose: true,
    });
    expect(config(['--name', 'Salon'], env).name).toBe('Salon');
  });

  it('valeurs par défaut', () => {
    expect(config(['--server', 'http://h:4747'])).toEqual({
      serverUrl: 'http://h:4747',
      name: 'Enceinte raspberrypi',
      mpvPath: 'mpv',
      deviceId: null,
      audioDevice: null,
      verbose: false,
    });
  });

  it('aide et version', () => {
    expect(parseCli(['--help'], {})).toEqual({ kind: 'help' });
    expect(parseCli(['-h'], {})).toEqual({ kind: 'help' });
    expect(parseCli(['-V'], {})).toEqual({ kind: 'version' });
    expect(USAGE).toContain('--audio-device');
  });

  it('erreurs en français', () => {
    const missing = parseCli([], {});
    expect(missing.kind).toBe('error');
    expect(missing.kind === 'error' && missing.message).toMatch(/Adresse du serveur manquante/);

    const invalid = parseCli(['--server', 'ftp://h'], {});
    expect(invalid.kind === 'error' && invalid.message).toMatch(/Adresse de serveur invalide/);

    const unknown = parseCli(['--server', 'http://h:1', '--volume', '3'], {});
    expect(unknown.kind === 'error' && unknown.message).toMatch(/Option inconnue : --volume/);

    const positional = parseCli(['--server', 'http://h:1', '--name', 'Raspberry', 'du', 'salon'], {});
    expect(positional.kind === 'error' && positional.message).toMatch(/Argument inattendu : « du »/);

    const noValue = parseCli(['--server'], {});
    expect(noValue.kind === 'error' && noValue.message).toMatch(/--server/);

    const badId = parseCli(['--server', 'http://h:1', '--device-id', 'a b'], {});
    expect(badId.kind === 'error' && badId.message).toMatch(/Identifiant d'appareil invalide/);
  });

  it('nom : espaces réduits comme le serveur, 100 caractères au plus (sinon erreur, code 2)', () => {
    expect(config(['--server', 'http://h:1', '--name', '  Raspberry \t du   salon ']).name).toBe('Raspberry du salon');
    const hundred = 'é'.repeat(100);
    expect(config(['--server', 'http://h:1', '--name', hundred]).name).toBe(hundred);
    // Le serveur refuserait hello et output.register : l'agent bouclerait sans jamais être accepté.
    const tooLong = parseCli(['--server', 'http://h:1', '--name', 'x'.repeat(120)], {});
    expect(tooLong.kind === 'error' && tooLong.message).toMatch(/Nom de sortie trop long : 120 caractères \(100 au maximum\)/);
    const fromEnv = parseCli(['--server', 'http://h:1'], { EUNDEM_SPEAKER_NAME: 'y'.repeat(101) });
    expect(fromEnv.kind).toBe('error');
    // Longueur UTF-16, comme le serveur : 51 emojis = 102 unités.
    expect(parseCli(['--server', 'http://h:1', '--name', '🔊'.repeat(51)], {}).kind).toBe('error');
    // Nom par défaut tiré du nom de la machine : jamais refusé.
    expect(parseCli(['--server', 'http://h:1'], {}, 'h'.repeat(200))).toMatchObject({ kind: 'run', config: { name: `Enceinte ${'h'.repeat(91)}` } });
  });
});

describe('normalizeServerUrl', () => {
  it('ajoute http:// et le port par défaut quand ils manquent', () => {
    expect(normalizeServerUrl('192.168.1.67')).toBe('http://192.168.1.67:4747');
    expect(normalizeServerUrl('192.168.1.67:8080')).toBe('http://192.168.1.67:8080');
    expect(normalizeServerUrl('eundem.lab')).toBe('http://eundem.lab:4747');
  });
  it('garde un schéma explicite et retire le chemin', () => {
    expect(normalizeServerUrl('http://eundem.lab')).toBe('http://eundem.lab');
    expect(normalizeServerUrl('https://eundem.lab/')).toBe('https://eundem.lab');
    expect(normalizeServerUrl(' http://192.168.1.67:4747/api ')).toBe('http://192.168.1.67:4747');
  });
  it('refuse le reste', () => {
    expect(normalizeServerUrl('')).toBeNull();
    expect(normalizeServerUrl('ws://h:1')).toBeNull();
    expect(normalizeServerUrl('http://')).toBeNull();
  });
});
