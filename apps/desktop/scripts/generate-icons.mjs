#!/usr/bin/env node
/**
 * Génère les icônes de l'appli Windows à partir du logo vectoriel d'Eundem.
 *
 *   build/logo.svg        → build/icon.png (512 px) et entrées 48 → 256 px de build/icon.ico
 *   build/logo-small.svg  → entrées 16, 24 et 32 px de build/icon.ico, resources/tray.png (16) + tray@2x.png (32)
 *   pictogrammes blancs   → resources/thumb-{prev,play,pause,next}.png (16) + @2x (32) — boutons de miniature
 *   bandeau d'installeur  → build/installerSidebar.bmp (164×314, pris automatiquement par electron-builder / NSIS)
 *
 * L'ICO (entrées PNG RGBA, format accepté depuis Windows Vista) et le BMP 24 bits sont encodés ici :
 * aucune dépendance en plus de sharp.
 * Usage : node apps/desktop/scripts/generate-icons.mjs
 * sharp n'est pas une dépendance déclarée de @eundem/desktop : il est trouvé parce que @eundem/server l'installe à la
 * racine du monorepo. S'il manque, le script le dit clairement.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const sharp = await import('sharp').then(
  (mod) => mod.default,
  (err) => {
    console.error(
      'sharp est introuvable : il faut l’installer (dépendance de développement de @eundem/desktop, ou npm install à la ' +
        `racine du monorepo).\n${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  },
);

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = join(appDir, 'build');
const resourcesDir = join(appDir, 'resources');

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
/** Jusqu'à cette taille, on utilise la variante simplifiée du logo. */
const SMALL_LOGO_MAX = 32;

/** Pictogrammes 16×16 (blancs) des boutons de miniature de la barre des tâches. */
const THUMB_GLYPHS = {
  prev: '<rect x="3" y="3" width="2" height="10" rx="0.5"/><path class="soft" d="M13 3.5 6.5 8l6.5 4.5z"/>',
  play: '<path class="soft" d="M5 3.25 13 8l-8 4.75z"/>',
  pause: '<rect x="4" y="3" width="3" height="10" rx="0.75"/><rect x="9" y="3" width="3" height="10" rx="0.75"/>',
  next: '<rect x="11" y="3" width="2" height="10" rx="0.5"/><path class="soft" d="M3 3.5 9.5 8 3 12.5z"/>',
};

function thumbSvg(glyph) {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">' +
      '<style>.soft{stroke:#fff;stroke-width:1;stroke-linejoin:round}</style>' +
      `<g fill="#fff">${glyph}</g></svg>`,
  );
}

/** Bandeau latéral de l'installeur (pages d'accueil et de fin) : dégradé du logo et glyphe blanc. */
const SIDEBAR = { width: 164, height: 314 };
const SIDEBAR_SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="164" height="314" viewBox="0 0 164 314">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="60" y2="314" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ff3d6e"/><stop offset="0.55" stop-color="#a445ff"/><stop offset="1" stop-color="#4f7bff"/>
    </linearGradient>
    <radialGradient id="glow" cx="40" cy="40" r="200" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#fff" stop-opacity="0.2"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="164" height="314" fill="url(#g)"/>
  <rect width="164" height="314" fill="url(#glow)"/>
  <g transform="translate(82 112) scale(0.17) translate(-485 -512)" fill="none" stroke="#fff" stroke-linecap="round" stroke-linejoin="round">
    <path d="M260 512H580A160 160 0 1 0 527.06 630.9" stroke-width="84"/>
    <path d="M634.49 332.02A280 280 0 0 1 634.49 691.98" stroke-width="64" stroke-opacity="0.92"/>
    <path d="M714.16 265.17A384 384 0 0 1 714.16 758.83" stroke-width="54" stroke-opacity="0.6"/>
  </g>
</svg>`);

/** BMP 24 bits non compressé (lignes de bas en haut, alignées sur 4 octets), depuis des pixels RGB bruts. */
function encodeBmp24(rgb, width, height) {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowSize * height;
  const bmp = Buffer.alloc(54 + pixelBytes);
  bmp.write('BM', 0, 'ascii');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10); // début des pixels
  bmp.writeUInt32LE(40, 14); // BITMAPINFOHEADER
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22); // positif : de bas en haut
  bmp.writeUInt16LE(1, 26); // plans
  bmp.writeUInt16LE(24, 28); // bits par pixel
  bmp.writeUInt32LE(0, 30); // BI_RGB
  bmp.writeUInt32LE(pixelBytes, 34);
  bmp.writeInt32LE(2835, 38); // 72 dpi
  bmp.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    const target = 54 + (height - 1 - y) * rowSize;
    for (let x = 0; x < width; x++) {
      const source = (y * width + x) * 3;
      bmp[target + x * 3] = rgb[source + 2];
      bmp[target + x * 3 + 1] = rgb[source + 1];
      bmp[target + x * 3 + 2] = rgb[source];
    }
  }
  return bmp;
}

async function renderSidebar() {
  const { data, info } = await sharp(SIDEBAR_SVG, { density: 72 })
    .resize(SIDEBAR.width, SIDEBAR.height)
    .flatten({ background: '#a445ff' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error(`bandeau : ${info.channels} canaux au lieu de 3`);
  return encodeBmp24(data, info.width, info.height);
}

/** Rend un SVG carré à la taille demandée, directement à la bonne densité (pas de mise à l'échelle floue). */
async function renderSquare(svg, size) {
  const { width } = await sharp(svg).metadata();
  if (!width) throw new Error('SVG sans largeur intrinsèque');
  return sharp(svg, { density: (72 * size) / width })
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .ensureAlpha()
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

/**
 * Encodeur ICO minimal : ICONDIR (6 octets) + une ICONDIRENTRY (16 octets) par image + données PNG brutes.
 * Largeur/hauteur 0 = 256 px.
 */
function encodeIco(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0); // réservé
  header.writeUInt16LE(1, 2); // type : 1 = icône
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt8(0, at + 2); // pas de palette
    header.writeUInt8(0, at + 3); // réservé
    header.writeUInt16LE(1, at + 4); // plans de couleur
    header.writeUInt16LE(32, at + 6); // bits par pixel
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

/** Relit l'ICO produit et vérifie chaque entrée (signature PNG, dimensions, RGBA). */
async function verifyIco(buffer, expectedSizes) {
  if (buffer.readUInt16LE(2) !== 1) throw new Error('ICO : type invalide');
  const count = buffer.readUInt16LE(4);
  if (count !== expectedSizes.length) throw new Error(`ICO : ${count} entrées au lieu de ${expectedSizes.length}`);
  for (let i = 0; i < count; i++) {
    const at = 6 + 16 * i;
    const size = buffer.readUInt8(at) || 256;
    const length = buffer.readUInt32LE(at + 8);
    const offset = buffer.readUInt32LE(at + 12);
    const png = buffer.subarray(offset, offset + length);
    if (png.readUInt32BE(0) !== 0x89504e47) throw new Error(`ICO : entrée ${size} px sans signature PNG`);
    const meta = await sharp(png).metadata();
    if (meta.width !== size || meta.height !== size || meta.channels !== 4) {
      throw new Error(`ICO : entrée ${size} px incohérente (${meta.width}×${meta.height}, ${meta.channels} canaux)`);
    }
  }
}

async function main() {
  await mkdir(buildDir, { recursive: true });
  await mkdir(resourcesDir, { recursive: true });
  const logo = await readFile(join(buildDir, 'logo.svg'));
  const logoSmall = await readFile(join(buildDir, 'logo-small.svg'));
  const written = [];
  const out = async (file, data) => {
    await writeFile(file, data);
    written.push(`${relative(appDir, file).replaceAll('\\', '/')} (${data.length} o)`);
  };

  const icoImages = [];
  for (const size of ICO_SIZES) {
    icoImages.push({ size, png: await renderSquare(size <= SMALL_LOGO_MAX ? logoSmall : logo, size) });
  }
  const ico = encodeIco(icoImages);
  await verifyIco(ico, ICO_SIZES);
  await out(join(buildDir, 'icon.ico'), ico);
  await out(join(buildDir, 'icon.png'), await renderSquare(logo, 512));

  await out(join(resourcesDir, 'tray.png'), await renderSquare(logoSmall, 16));
  await out(join(resourcesDir, 'tray@2x.png'), await renderSquare(logoSmall, 32));

  for (const [name, glyph] of Object.entries(THUMB_GLYPHS)) {
    const svg = thumbSvg(glyph);
    await out(join(resourcesDir, `thumb-${name}.png`), await renderSquare(svg, 16));
    await out(join(resourcesDir, `thumb-${name}@2x.png`), await renderSquare(svg, 32));
  }

  await out(join(buildDir, 'installerSidebar.bmp'), await renderSidebar());

  console.log(`Icônes générées :\n  ${written.join('\n  ')}`);
}

main().catch((err) => {
  console.error('Échec de la génération des icônes :', err);
  process.exitCode = 1;
});
