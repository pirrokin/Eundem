#!/usr/bin/env node
// Génère une bibliothèque de DÉMONSTRATION 100 % synthétique (aucune œuvre réelle) :
// musique jouée par un petit synthé maison, pochettes dessinées pixel par pixel, artistes fictifs.
// Usage : node scripts/demo/generate-demo-library.mjs [dossier=.demo/library] [--short]
//   --short : morceaux de 25 à 40 s (tests rapides) au lieu de 2 à 3 min.
// Nécessite ffmpeg (libmp3lame) dans le PATH.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const SHORT = args.includes('--short');
const OUT = path.resolve(args.find((a) => !a.startsWith('--')) ?? '.demo/library');
const SR = 32000;

// ------------------------------------------------------------------ catalogue fictif
const ALBUMS = [
  {
    artist: 'Lumen Drive', album: 'Néons de minuit', year: 2024, genre: 'Synthwave', style: 'sunsetGrid',
    music: { bpm: 104, root: 45, minor: true, drums: 'four', arp: true },
    tracks: ['Périphérique', 'Chrome & velours', 'Minuit pile', 'Néon bleu', 'Retour au port'],
  },
  {
    artist: 'Mira Sol', album: 'Cartes postales', year: 2023, genre: 'Pop', style: 'sunWaves',
    music: { bpm: 96, root: 50, minor: false, drums: 'pop', arp: true },
    tracks: ['Cartes postales', 'Soleil de 17 h', 'Biarritz', "L'été d'après"],
  },
  {
    artist: 'The Paper Comets', album: 'Satellite Hearts', year: 2022, genre: 'Indie', style: 'starsOrbit',
    music: { bpm: 118, root: 52, minor: false, drums: 'pop', arp: true },
    tracks: ['Satellite Hearts', 'Paper Planes', 'Orbit', 'Signal Lost', 'Northern Lights'],
  },
  {
    artist: 'Clémence Arcade', album: "Pluie d'été", year: 2025, genre: 'Chanson', style: 'rain',
    music: { bpm: 78, root: 48, minor: true, drums: 'soft', arp: true },
    tracks: ["Pluie d'été", 'Parapluie jaune', 'Orage', 'Petit matin'],
  },
  {
    artist: 'Nova Lasalle', album: 'Velours', year: 2021, genre: 'R&B', style: 'velvetRings',
    music: { bpm: 72, root: 46, minor: true, drums: 'soft', arp: false },
    tracks: ['Velours', 'Slow Motion', 'Ambre', 'Late Call'],
  },
  {
    artist: 'Kilo Motel', album: 'Basse fréquence', year: 2024, genre: 'Électro', style: 'geo',
    music: { bpm: 124, root: 43, minor: true, drums: 'four', arp: true },
    tracks: ['Basse fréquence', 'Kilowatt', 'Motel 404', 'Strobe', 'Hors ligne'],
  },
];

const LYRICS = {
  'Cartes postales': [
    'On écrit des mots au dos du soleil',
    'Des timbres bleus, des villes pareilles',
    "Je t'envoie la mer dans une enveloppe",
    "Et le sable chaud qui s'échappe",
    'Cartes postales, cartes postales',
    'Tout ce qu’on garde dans nos cartables',
    'Les étés passent, les couleurs restent',
    'Sur le papier glacé de nos gestes',
  ],
  "Pluie d'été": [
    'La pluie tombe en notes sur le zinc',
    'Les trottoirs brillent comme un disque',
    'On court sans parapluie, on rit',
    "C'est la plus belle pluie d'été",
    'Les gouttes dansent sur nos épaules',
    'Le ciel a des envies de rôle',
    'Et quand le soleil revient enfin',
    'On garde la pluie au creux des mains',
  ],
};

// ------------------------------------------------------------------ utilitaires
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);
const sanitize = (s) => s.replace(/[<>:"/\\|?*]/g, '').trim();

// ------------------------------------------------------------------ synthé
function renderTrack(albumIdx, trackIdx, m) {
  const rnd = mulberry32(1000 * (albumIdx + 1) + trackIdx * 17);
  const bpm = m.bpm + Math.round((rnd() - 0.5) * 10);
  const beat = 60 / bpm;
  const bar = beat * 4;
  const targetSec = SHORT ? 25 + rnd() * 15 : 125 + rnd() * 85;
  const bars = Math.max(8, Math.round(targetSec / bar / 4) * 4);
  const total = Math.floor(bars * bar * SR);
  const out = new Float32Array(total);

  const scale = m.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const progs = m.minor
    ? [[0, 5, 2, 6], [0, 3, 4, 0], [0, 6, 5, 4], [5, 6, 0, 0]]
    : [[0, 4, 5, 3], [0, 5, 3, 4], [3, 4, 0, 5], [0, 3, 0, 4]];
  const prog = progs[Math.floor(rnd() * progs.length)];
  const root = m.root + [0, 2, 5, 7, -2][trackIdx % 5];
  const chordNotes = (deg) => [0, 2, 4].map((k) => {
    const d = deg + k;
    return root + scale[d % 7] + 12 * Math.floor(d / 7);
  });

  const add = (start, dur, fn) => {
    const s0 = Math.max(0, Math.floor(start * SR));
    const s1 = Math.min(total, Math.floor((start + dur) * SR));
    for (let i = s0; i < s1; i++) out[i] += fn((i - s0) / SR, i / SR);
  };
  const section = (b) => {
    const p = b / bars;
    if (p < 0.12) return 'intro';
    if (p > 0.45 && p < 0.58) return 'break';
    if (p > 0.9) return 'outro';
    return 'main';
  };

  for (let b = 0; b < bars; b++) {
    const t0 = b * bar;
    const sec = section(b);
    const notes = chordNotes(prog[Math.floor(b / 2) % prog.length]);
    // nappe
    for (const n of notes) {
      const f = midiHz(n + 12);
      add(t0, bar * 1.02, (t) => {
        const env = Math.min(1, t / 0.35) * Math.min(1, (bar * 1.02 - t) / 0.3);
        return 0.06 * env * (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(2 * Math.PI * f * 2.003 * t));
      });
    }
    if (sec !== 'intro') {
      // basse
      const fb = midiHz(notes[0] - 12);
      for (let q = 0; q < 4; q += sec === 'break' ? 4 : 1) {
        add(t0 + q * beat, beat * 0.9, (t) => {
          const env = Math.exp(-t * 3.2) * Math.min(1, t / 0.01);
          return 0.22 * env * (Math.sin(2 * Math.PI * fb * t) + 0.25 * Math.sin(4 * Math.PI * fb * t));
        });
      }
    }
    if (m.arp && sec !== 'outro') {
      for (let e = 0; e < 8; e++) {
        const n = notes[(e + (e > 3 ? 1 : 0)) % notes.length] + 24;
        const fa = midiHz(n);
        add(t0 + e * beat / 2, beat * 0.5, (t) => {
          const env = Math.exp(-t * 9) * Math.min(1, t / 0.004);
          const tri = (2 / Math.PI) * Math.asin(Math.sin(2 * Math.PI * fa * t));
          return 0.05 * env * tri;
        });
      }
    }
    if (m.drums && (sec === 'main' || (sec === 'outro' && b < bars - 2))) {
      const kicks = m.drums === 'four' ? [0, 1, 2, 3] : m.drums === 'pop' ? [0, 2.5] : [0];
      for (const k of kicks) {
        add(t0 + k * beat, 0.35, (t) => {
          const f = 45 + 90 * Math.exp(-t * 28);
          return 0.5 * Math.exp(-t * 9) * Math.sin(2 * Math.PI * f * t);
        });
      }
      for (const s of m.drums === 'soft' ? [2] : [1, 3]) {
        add(t0 + s * beat, 0.18, (t) => 0.12 * Math.exp(-t * 22) * (rnd() * 2 - 1));
      }
      if (m.drums !== 'soft') {
        for (let h = 0; h < 8; h++) {
          add(t0 + h * beat / 2 + (h % 2 ? beat * 0.04 : 0), 0.04, (t) => 0.035 * Math.exp(-t * 90) * (rnd() * 2 - 1));
        }
      }
    }
  }

  // filtre doux + normalisation + fondus
  let lp = 0;
  let peak = 0;
  for (let i = 0; i < total; i++) {
    lp += 0.35 * (out[i] - lp);
    out[i] = Math.tanh(lp * 1.4);
    peak = Math.max(peak, Math.abs(out[i]));
  }
  const fadeIn = SR * 1.5;
  const fadeOut = SR * (SHORT ? 2 : 5);
  const pcm = Buffer.alloc(total * 2);
  for (let i = 0; i < total; i++) {
    let v = (out[i] / (peak || 1)) * 0.85;
    if (i < fadeIn) v *= i / fadeIn;
    if (i > total - fadeOut) v *= (total - i) / fadeOut;
    pcm.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return { pcm, seconds: total / SR, bpm };
}

// ------------------------------------------------------------------ pochettes
const S = 600;
const mix = (a, b, t) => a + (b - a) * t;
const mixC = (c1, c2, t) => [mix(c1[0], c2[0], t), mix(c1[1], c2[1], t), mix(c1[2], c2[2], t)];
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

const STYLES = {
  sunsetGrid(x, y, r) {
    const v = y / S;
    let c = v < 0.62 ? mixC(hex('#1a0b3d'), hex('#ff3d8b'), smooth(0, 0.62, v)) : mixC(hex('#2a0845'), hex('#0b0320'), (v - 0.62) / 0.38);
    const dx = x - S / 2, dy = y - S * 0.5;
    const d = Math.hypot(dx, dy);
    if (d < 150 && y < S * 0.62) {
      const stripe = y > S * 0.42 && Math.floor((y - S * 0.42) / 9) % 2 === 1;
      if (!stripe) c = mixC(hex('#ffd36b'), hex('#ff6a3d'), (y - (S * 0.5 - 150)) / 200);
    }
    if (y > S * 0.62) {
      const depth = (y - S * 0.62) / (S * 0.38);
      const lineY = Math.abs(Math.sin(1 / (depth + 0.05) * 3)) < 0.06;
      const lineX = Math.abs(((x - S / 2) / (depth * 2.6 + 0.12)) % 60) < 2.2;
      if (lineY || lineX) c = mixC(c, hex('#4ef2ff'), 0.85 * (0.4 + depth));
    }
    return c;
  },
  sunWaves(x, y) {
    const v = y / S;
    let c = mixC(hex('#ffd9b8'), hex('#ff8a5c'), v);
    if (Math.hypot(x - S * 0.5, y - S * 0.42) < 120) c = hex('#fff4d6');
    for (let k = 0; k < 5; k++) {
      const yy = S * (0.62 + k * 0.08) + Math.sin(x / 38 + k * 1.3) * 12;
      if (y > yy) c = mixC(hex('#ff7b6b'), hex('#3a5fd9'), k / 4);
    }
    return c;
  },
  starsOrbit(x, y, r) {
    const d = Math.hypot(x - S * 0.5, y - S * 0.5);
    let c = mixC(hex('#1b2a6b'), hex('#050816'), Math.min(1, d / (S * 0.7)));
    if (r() > 0.9975) c = [255, 255, 255];
    for (const rad of [110, 170, 235]) if (Math.abs(d - rad) < 1.2) c = mixC(c, hex('#9db7ff'), 0.6);
    if (Math.hypot(x - (S * 0.5 + 170 * Math.cos(-0.8)), y - (S * 0.5 + 170 * Math.sin(-0.8))) < 26) c = hex('#ffb86b');
    if (d < 58) c = mixC(hex('#7c5cff'), hex('#3b1f99'), d / 58);
    return c;
  },
  rain(x, y, r) {
    let c = mixC(hex('#0f4c5c'), hex('#2fa39a'), y / S);
    const streak = (x * 0.35 + y) % 46;
    if (streak < 1.6 && ((x * 7 + Math.floor(y / 46) * 13) % 5) < 3) c = mixC(c, [220, 245, 255], 0.55);
    if (Math.hypot(x - S * 0.66, y - S * 0.38) < 70 && y < S * 0.38) c = hex('#ffd23f');
    if (Math.abs(x - S * 0.66) < 2.5 && y >= S * 0.38 && y < S * 0.56) c = hex('#ffd23f');
    return c;
  },
  velvetRings(x, y) {
    const d = Math.hypot(x - S * 0.5, y - S * 0.5);
    let c = mixC(hex('#5c0f2a'), hex('#1a0510'), Math.min(1, d / (S * 0.65)));
    if (Math.abs((d % 34) - 17) < 0.9 && d < 260) c = mixC(c, hex('#e7b95a'), 0.75 * (1 - d / 300));
    if (d < 40) c = hex('#e7b95a');
    return c;
  },
  geo(x, y) {
    let c = hex('#0b0b0b');
    const gx = Math.floor(x / 100), gy = Math.floor(y / 100);
    const lx = x % 100, ly = y % 100;
    const kind = (gx * 3 + gy * 5) % 4;
    if (kind === 0 && lx + ly < 100) c = hex('#c6ff3d');
    if (kind === 1 && Math.hypot(lx - 50, ly - 50) < 34) c = hex('#c6ff3d');
    if (kind === 2 && Math.abs(lx - 50) < 8) c = hex('#2b2b2b');
    if (kind === 3 && ly > 70) c = hex('#3dffb4');
    return c;
  },
};

function renderCover(style, seed) {
  const r = mulberry32(seed);
  const header = Buffer.from(`P6\n${S} ${S}\n255\n`, 'ascii');
  const px = Buffer.alloc(S * S * 3);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const c = STYLES[style](x, y, r);
      const g = (r() - 0.5) * 14; // grain
      const o = (y * S + x) * 3;
      px[o] = Math.max(0, Math.min(255, c[0] + g));
      px[o + 1] = Math.max(0, Math.min(255, c[1] + g));
      px[o + 2] = Math.max(0, Math.min(255, c[2] + g));
    }
  }
  return Buffer.concat([header, px]);
}

// ------------------------------------------------------------------ ffmpeg
function ffmpeg(argv, input) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...argv], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err}`))));
    if (input) p.stdin.end(input);
    else p.stdin.end();
  });
}

function toLrc(lines, seconds) {
  const start = 8;
  const step = Math.max(3.5, (seconds - start - 10) / (lines.length + 1));
  const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;
  return ['[ar:demo]', '[by:Eundem demo]', ...lines.map((l, i) => `[${fmt(start + i * step)}]${l}`)].join('\n') + '\n';
}

// ------------------------------------------------------------------ main
mkdirSync(OUT, { recursive: true });
let count = 0;
for (const [ai, a] of ALBUMS.entries()) {
  const dir = path.join(OUT, sanitize(a.artist), sanitize(a.album));
  mkdirSync(dir, { recursive: true });
  const coverPath = path.join(dir, 'cover.jpg');
  if (!existsSync(coverPath)) {
    await ffmpeg(['-f', 'image2pipe', '-c:v', 'ppm', '-i', 'pipe:0', '-q:v', '3', coverPath], renderCover(a.style, 77 + ai));
  }
  for (const [ti, title] of a.tracks.entries()) {
    const file = path.join(dir, `${String(ti + 1).padStart(2, '0')} ${sanitize(title)}.mp3`);
    if (existsSync(file)) { count++; continue; }
    const { pcm, seconds } = renderTrack(ai, ti, a.music);
    await ffmpeg([
      '-f', 's16le', '-ar', String(SR), '-ac', '1', '-i', 'pipe:0',
      '-i', coverPath,
      '-map', '0:a', '-map', '1:v',
      '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100',
      '-c:v', 'mjpeg', '-disposition:v', 'attached_pic',
      '-id3v2_version', '3',
      '-metadata', `title=${title}`,
      '-metadata', `artist=${a.artist}`,
      '-metadata', `album_artist=${a.artist}`,
      '-metadata', `album=${a.album}`,
      '-metadata', `track=${ti + 1}/${a.tracks.length}`,
      '-metadata', `date=${a.year}`,
      '-metadata', `genre=${a.genre}`,
      '-metadata', 'comment=Eundem demo — musique synthétique',
      '-metadata:s:v', 'title=Album cover',
      '-metadata:s:v', 'comment=Cover (front)',
      file,
    ], pcm);
    if (LYRICS[title]) writeFileSync(file.replace(/\.mp3$/, '.lrc'), toLrc(LYRICS[title], seconds), 'utf8');
    count++;
    process.stdout.write(`\r${count} morceaux générés…`);
  }
}
process.stdout.write(`\nBibliothèque de démo prête : ${OUT} (${count} morceaux)\n`);
