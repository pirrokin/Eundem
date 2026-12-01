#!/usr/bin/env node
/**
 * Prépare le logo d'Eundem à partir de l'image d'origine (build/logo-source.png : 2048×2048, fond crème uni,
 * exportée depuis Canva). À relancer si la source change, puis « npm run icons ».
 *
 *   build/logo-source.png → détourage → recadrage carré de 1080 px autour du logo (repère des masques de
 *   src/renderer/src/components/LogoMark.tsx : ne pas changer le recadrage sans retoucher ses tracés)
 *     → src/renderer/src/assets/logo.webp   768 px, affiché et animé dans l'appli
 *     → build/logo.png                      1024 px, source des icônes 48 → 256 px
 *     → build/logo-small.png                256 px, les deux rubans seuls (sans l'étoile), plein cadre, pour 16 → 32 px
 *
 * Détourage : remplissage depuis les bords pour trouver le fond, puis « couleur vers alpha » sur une frange de
 * quelques pixels pour garder des bords lissés sans trouer les reflets clairs à l'intérieur des rubans.
 *
 * Usage : node apps/desktop/scripts/extract-logo.mjs [--debug=chemin.png]   (ou « npm run logo -w @eundem/desktop »)
 * --debug écrit une vue de contrôle sur fond sombre avec une grille tous les 60 px.
 */
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = join(appDir, 'build', 'logo-source.png');
const OUT_WEBP = join(appDir, 'src', 'renderer', 'src', 'assets', 'logo.webp');
const OUT_PNG = join(appDir, 'build', 'logo.png');
const OUT_SMALL = join(appDir, 'build', 'logo-small.png');
const debugPath = process.argv.find((a) => a.startsWith('--debug='))?.slice(8) ?? null;

/** Carré de 1080 px autour du logo dans la source de 2048 px. */
const CROP = { left: 480, top: 480, width: 1080, height: 1080 };
/** Écart max. par canal pour qu'un pixel compte comme « fond ». */
const TOLERANCE = 26;
/** Largeur (px) de la frange traitée en couleur → alpha. */
const BAND = 5;
/** Étoile (repère 0–1080) : losange |x − 920| + |y − 188| < 136, effacé de la variante « petites tailles ». */
const STAR = { cx: 920, cy: 188, reach: 136 };
/** Cadre des deux rubans seuls (repère 0–1080). */
const RIBBONS = { left: 78, top: 130, width: 890, height: 890 };

async function cutOut() {
  const { data, info } = await sharp(SOURCE).extract(CROP).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const n = w * h;
  // Couleur du fond : moyenne des quatre coins.
  const bg = [0, 0, 0];
  for (const [x, y] of [
    [2, 2],
    [w - 3, 2],
    [2, h - 3],
    [w - 3, h - 3],
  ]) {
    for (let c = 0; c < 3; c++) bg[c] += data[(y * w + x) * 3 + c] / 4;
  }
  const dist = (i) => Math.max(Math.abs(data[i * 3] - bg[0]), Math.abs(data[i * 3 + 1] - bg[1]), Math.abs(data[i * 3 + 2] - bg[2]));

  // 1) Fond relié aux bords de l'image.
  const outside = new Uint8Array(n);
  const stack = [];
  const push = (i) => {
    if (!outside[i] && dist(i) <= TOLERANCE) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }

  // 2) Distance (bornée à BAND) de chaque pixel au fond.
  const near = new Uint8Array(n).fill(255);
  let frontier = [];
  for (let i = 0; i < n; i++) {
    if (outside[i]) {
      near[i] = 0;
      frontier.push(i);
    }
  }
  for (let d = 1; d <= BAND; d++) {
    const next = [];
    for (const i of frontier) {
      const x = i % w;
      const y = (i / w) | 0;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j >= 0 && near[j] === 255) {
          near[j] = d;
          next.push(j);
        }
      }
    }
    frontier = next;
  }

  // 3) Alpha : 0 dehors, « couleur vers alpha » dans la frange, 1 dedans ; couleur débarrassée du fond.
  const rgba = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    let a = 1;
    if (outside[i]) a = 0;
    else if (near[i] !== 255) {
      let m = 0;
      for (let c = 0; c < 3; c++) {
        const p = data[i * 3 + c];
        const b = bg[c];
        m = Math.max(m, p > b ? (p - b) / (255 - b || 1) : (b - p) / (b || 1));
      }
      // Plus on s'éloigne du fond, plus on fait confiance au pixel (ne pas trouer les reflets clairs du bord).
      a = Math.min(1, Math.max(m * 1.1, (near[i] - 3) / 2));
    }
    for (let c = 0; c < 3; c++) {
      const p = data[i * 3 + c];
      rgba[i * 4 + c] = a > 0 ? Math.max(0, Math.min(255, Math.round((p - bg[c] * (1 - a)) / a))) : 0;
    }
    rgba[i * 4 + 3] = Math.round(a * 255);
  }
  return { rgba, w, h };
}

async function main() {
  const { rgba, w, h } = await cutOut();
  const raw = { raw: { width: w, height: h, channels: 4 } };
  await mkdir(dirname(OUT_WEBP), { recursive: true });
  await sharp(rgba, raw).resize(768, 768).webp({ quality: 92, alphaQuality: 100 }).toFile(OUT_WEBP);
  await sharp(rgba, raw).resize(1024, 1024).png({ compressionLevel: 9 }).toFile(OUT_PNG);

  // Petites tailles : sans l'étoile (illisible à 16 px), les rubans plein cadre.
  const small = Buffer.from(rgba);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (Math.abs(x - STAR.cx) + Math.abs(y - STAR.cy) < STAR.reach) small[(y * w + x) * 4 + 3] = 0;
    }
  }
  await sharp(small, raw).extract(RIBBONS).resize(256, 256).png({ compressionLevel: 9 }).toFile(OUT_SMALL);

  if (debugPath) {
    let grid = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">`;
    for (let v = 60; v < w; v += 60) {
      const strong = v % 180 === 0;
      const opacity = strong ? 0.5 : 0.18;
      grid += `<line x1="${v}" y1="0" x2="${v}" y2="${h}" stroke="#fff" stroke-opacity="${opacity}"/>`;
      grid += `<line x1="0" y1="${v}" x2="${w}" y2="${v}" stroke="#fff" stroke-opacity="${opacity}"/>`;
      if (strong) grid += `<text x="${v + 4}" y="16" fill="#fff" font-size="16">${v}</text><text x="4" y="${v - 4}" fill="#fff" font-size="16">${v}</text>`;
    }
    grid += '</svg>';
    await sharp({ create: { width: w, height: h, channels: 3, background: '#0b0b10' } })
      .composite([{ input: await sharp(rgba, raw).png().toBuffer() }, { input: Buffer.from(grid) }])
      .png()
      .toFile(debugPath);
  }
  console.log(`Logo préparé : ${[OUT_WEBP, OUT_PNG, OUT_SMALL].map((p) => p.slice(appDir.length + 1).replaceAll('\\', '/')).join(', ')}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
