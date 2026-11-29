#!/usr/bin/env node
// Remplit un serveur Eundem de DÉMONSTRATION : profils, favoris, écoutes, playlists, file du Salon.
// À utiliser sur un serveur de dev pointé sur la bibliothèque synthétique (scripts/demo/generate-demo-library.mjs).
// Usage : node scripts/demo/seed.mjs [http://localhost:4747]
const BASE = (process.argv[2] ?? 'http://localhost:4747').replace(/\/+$/, '');

const PROFILES = [
  { name: 'Kinam', color: '#a445ff', emoji: '🎧' },
  { name: 'Léa', color: '#ff6b8b', emoji: '🌸' },
  { name: 'Tom', color: '#4fb3ff', emoji: '🛹' },
  { name: 'Inès', color: '#ffb020', emoji: '🎸' },
];

async function api(method, path, { body, profile, admin } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (profile) headers['x-eundem-profile'] = profile;
  if (admin) headers['x-eundem-admin'] = admin;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return data;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const info = await api('GET', '/api/info');
let admin;
let profiles;
if (info.needsSetup) {
  const r = await api('POST', '/api/setup', { body: { profile: PROFILES[0], pin: null } });
  admin = r.admin.token;
  console.log(`Première configuration : profil admin « ${r.profile.name} »`);
}
profiles = await api('GET', '/api/profiles');
if (!admin) {
  const adm = profiles.find((p) => p.isAdmin);
  admin = (await api('POST', '/api/admin/unlock', { body: { profileId: adm.id } })).token;
}
for (const p of PROFILES) {
  if (!profiles.some((x) => x.name === p.name)) await api('POST', '/api/profiles', { body: p });
}
profiles = await api('GET', '/api/profiles');
const P = Object.fromEntries(profiles.map((p) => [p.name, p.id]));

// Attendre que la bibliothèque soit indexée.
await api('POST', '/api/library/scan', { body: {}, admin }).catch(() => undefined);
for (let i = 0; i < 120; i++) {
  const st = await api('GET', '/api/library/scan');
  const stats = await api('GET', '/api/library/stats');
  if (!st.running && stats.tracks > 0) break;
  await sleep(1000);
}
const { items: tracks } = await api('GET', '/api/tracks?limit=500&sort=album');
if (!tracks.length) throw new Error('Bibliothèque vide : vérifier EUNDEM_ZONES.');
const byAlbum = (name) => tracks.filter((t) => t.album === name);
const pick = (album, idx) => byAlbum(album)[idx];
console.log(`${tracks.length} morceaux indexés`);

// Favoris et écoutes (accueil : « Écoutés récemment », « Les plus écoutés »).
for (const t of [pick('Néons de minuit', 0), pick('Cartes postales', 0), pick("Pluie d'été", 0), pick('Velours', 2), pick('Satellite Hearts', 1)]) {
  if (t) await api('PUT', `/api/favorites/${t.id}`, { profile: P['Kinam'] });
}
const plays = [
  ['Kinam', 'Néons de minuit', [0, 0, 1, 2, 3]],
  ['Kinam', 'Cartes postales', [0, 0, 0, 1]],
  ['Kinam', 'Satellite Hearts', [1, 2]],
  ['Kinam', "Pluie d'été", [0]],
  ['Léa', 'Velours', [0, 1, 2]],
  ['Tom', 'Basse fréquence', [0, 1]],
];
for (const [who, album, idxs] of plays) {
  for (const i of idxs) {
    const t = pick(album, i);
    if (t) await api('POST', '/api/plays', { profile: P[who], body: { trackId: t.id, context: { type: 'album', id: t.albumId, name: album } } });
  }
}

// Playlists.
const existing = await api('GET', '/api/playlists');
async function playlist(owner, name, description, isCollaborative, picks) {
  if (existing.some((p) => p.name === name)) return;
  const trackIds = picks.map(([a, i]) => pick(a, i)?.id).filter(Boolean);
  await api('POST', '/api/playlists', { profile: P[owner], body: { name, description, isCollaborative, trackIds } });
}
await playlist('Kinam', 'Soirée au salon', 'La playlist commune pour les soirées. Ajoute ce que tu veux !', true, [
  ['Néons de minuit', 0], ['Basse fréquence', 1], ['Cartes postales', 2], ['Satellite Hearts', 0], ['Néons de minuit', 3],
  ['Basse fréquence', 3], ['Cartes postales', 0], ['Satellite Hearts', 4], ['Néons de minuit', 1], ['Basse fréquence', 0],
]);
await playlist('Léa', 'Focus', 'Pour bosser au calme.', false, [
  ['Velours', 0], ["Pluie d'été", 3], ['Velours', 2], ["Pluie d'été", 1], ['Velours', 3],
]);
await playlist('Tom', 'Road trip', 'Fenêtres ouvertes, volume à fond.', false, [
  ['Cartes postales', 1], ['Satellite Hearts', 2], ['Néons de minuit', 4], ['Cartes postales', 3], ['Satellite Hearts', 3],
]);
await playlist('Inès', 'Électro du dimanche', '', false, [
  ['Basse fréquence', 2], ['Basse fréquence', 4], ['Néons de minuit', 2],
]);

// Salon : file équitable + ajouts de plusieurs personnes.
const session = await api('GET', '/api/session');
if (!session.current && session.queue.length === 0) {
  await api('POST', '/api/session/command', { admin, profile: P['Kinam'], body: { type: 'settings', patch: { fairQueue: true, autoplay: true } } });
  const add = (who, album, idxs) =>
    api('POST', '/api/session/command', {
      profile: P[who],
      body: { type: 'enqueue', position: 'last', trackIds: idxs.map((i) => pick(album, i)?.id).filter(Boolean), context: { type: 'album', name: album } },
    });
  await add('Kinam', 'Cartes postales', [0]);
  await add('Kinam', 'Néons de minuit', [1, 3]);
  await add('Léa', 'Velours', [1, 0]);
  await add('Tom', 'Satellite Hearts', [0]);
  await add('Inès', 'Basse fréquence', [2]);
  await add('Léa', "Pluie d'été", [0]);
}
const after = await api('GET', '/api/session');
console.log(`Salon : en cours « ${after.current?.track.title ?? '—'} », ${after.queue.length} morceaux en file.`);
console.log(`Profils : ${profiles.map((p) => p.name).join(', ')} · jeton admin (Kinam) : ${admin.slice(0, 6)}…`);
