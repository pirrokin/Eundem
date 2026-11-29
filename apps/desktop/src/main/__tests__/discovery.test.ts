import type { Service } from 'bonjour-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CastDeviceReport } from '@eundem/shared';
import { CastDiscovery, toCastReport } from '../discovery';
import { Bonjour } from './fake-bonjour';

vi.mock('bonjour-service', () => import('./fake-bonjour'));

const service = (fields: Record<string, unknown>): Service => fields as unknown as Service;

describe('rapport d’une enceinte Cast vue en mDNS', () => {
  it('lit le TXT (id, fn, md) et préfère une adresse IPv4', () => {
    const report = toCastReport(
      service({
        name: 'JBL-Link-Music-ef06',
        host: 'jbl.local',
        port: 8009,
        addresses: ['fe80::1', '192.168.1.12'],
        txt: { id: 'abc123', fn: 'Enceinte Bureau', md: Buffer.from('JBL Link Music') },
      }),
    );
    expect(report).toEqual({ uuid: 'abc123', name: 'Enceinte Bureau', host: '192.168.1.12', port: 8009, model: 'JBL Link Music' });
  });

  it('se rabat sur le nom du service et ignore un service incomplet', () => {
    expect(toCastReport(service({ name: 'Salon', host: 'salon.local', port: 8009, txt: {} }))).toEqual({
      uuid: 'Salon',
      name: 'Salon',
      host: 'salon.local',
      port: 8009,
      model: null,
    });
    expect(toCastReport(service({ name: 'Sans port', host: 'x.local', txt: {} }))).toBeNull();
  });
});

describe('CastDiscovery', () => {
  let lists: CastDeviceReport[][];
  let discovery: CastDiscovery;

  beforeEach(() => {
    vi.useFakeTimers();
    Bonjour.instances = [];
    lists = [];
    discovery = new CastDiscovery((devices) => lists.push(devices));
  });
  afterEach(() => {
    discovery.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('une liaison impossible sur UDP 5353 coupe la découverte sans exception non gérée', () => {
    discovery.start();
    const bonjour = Bonjour.instances[0];
    expect(bonjour).toBeDefined();
    const bind = Object.assign(new Error('bind EADDRINUSE 0.0.0.0:5353'), { code: 'EADDRINUSE' });
    // Sans écouteur, EventEmitter lèverait l'erreur : c'est ce qui devenait une « uncaughtException ».
    expect(() => bonjour?.server.mdns.emit('error', bind)).not.toThrow();
    expect(discovery.disabled).toBe(true);
    expect(bonjour?.destroyed).toBe(true);
    discovery.refresh();
    expect(Bonjour.instances).toHaveLength(1);
  });

  it('ne journalise qu’une fois un avertissement mDNS répété', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    discovery.start();
    const mdns = Bonjour.instances[0]?.server.mdns;
    for (let i = 0; i < 3; i++) mdns?.emit('warning', new Error('addMembership EADDRNOTAVAIL'));
    expect(warn.mock.calls.filter(([line]) => String(line).includes('addMembership EADDRNOTAVAIL'))).toHaveLength(1);
    expect(discovery.disabled).toBe(false);
  });

  it('relaie les enceintes trouvées (anti-rebond) et les retire à leur départ', async () => {
    discovery.start();
    const browser = Bonjour.instances[0]?.browsers[0];
    const jbl = service({ name: 'jbl', host: 'jbl.local', port: 8009, addresses: ['192.168.1.12'], txt: { id: 'abc', fn: 'JBL' } });
    browser?.emit('up', jbl);
    await vi.advanceTimersByTimeAsync(250);
    expect(lists).toEqual([[{ uuid: 'abc', name: 'JBL', host: '192.168.1.12', port: 8009, model: null }]]);
    browser?.emit('down', jbl);
    await vi.advanceTimersByTimeAsync(250);
    expect(lists.at(-1)).toEqual([]);
  });
});
