#!/usr/bin/env bash
# Régénère les captures du README (docs/screenshots/).
# Usage (racine du dépôt) :
#   bash scripts/dev/readme-screenshots.sh           bibliothèque de démonstration
#       Prérequis : serveur de dev sur :4747 rempli par scripts/demo/seed.mjs, et « npm run dev:web -w @eundem/desktop » sur :5174.
#   bash scripts/dev/readme-screenshots.sh --perso   ta vraie installation Windows
#       Réglages, thème et image de fond de %APPDATA%/Eundem, sur le serveur de ces réglages, avec l'interface construite
#       (apps/desktop/out, faite par « npm run dist:win »). Rien n'est écrit dans l'installation ; un album est lu, sans le son,
#       dans l'écoute perso (jamais dans le Salon). Albums et playlist : ALBUM=…, ALBUM_POMME=…, PLAYLIST=… (titres exacts).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
OUT=docs/screenshots
mkdir -p "$OUT"
EL=node_modules/electron/dist/electron.exe
[ -x "$EL" ] || EL=node_modules/.bin/electron

PERSO=false
[ "${1:-}" = "--perso" ] && PERSO=true
EXTRA=()
if $PERSO; then
  DATA=$(cygpath -m "$APPDATA/Eundem")
  API=$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))['server.url'])" "$DATA/settings.json")
  BASE="file:///$(cygpath -m "$PWD")/apps/desktop/out/renderer/index.html"
  EXTRA=("--server=$API" "--settings-file=$DATA/settings.json" "--mods-dir=$DATA/mods")
  ALBUM=${ALBUM:-Intense}
  ALBUM_POMME=${ALBUM_POMME:-Jeannine}
  PLAYLIST=${PLAYLIST:-}
  THEME=
else
  API=http://localhost:4747
  BASE=http://localhost:5174/
  ALBUM=${ALBUM:-Néons de minuit}
  ALBUM_POMME=${ALBUM_POMME:-Cartes postales}
  PLAYLIST=${PLAYLIST:-Soirée au salon}
  THEME=verre
fi

KINAM=$(curl -s "$API/api/profiles" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).find(p=>p.isAdmin).id))")
# id <route> <titre> : identifiant de l'élément de ce titre (le premier de la liste si le titre est vide).
id() { curl -s "$API/api/$1" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);const a=Array.isArray(j)?j:j.items;const t=process.argv[1];console.log((t?a.find(x=>(x.title??x.name)===t):a[0]).id)})" "$2"; }
ALBUM_ID=$(id 'albums?limit=500' "$ALBUM")
ALBUM_POMME_ID=$(id 'albums?limit=500' "$ALBUM_POMME")
PLAYLIST_ID=$(id playlists "$PLAYLIST")

# Plein écran. Démo : via le store ui (module réellement chargé par Vite). Perso : le bouton de la barre de lecture.
if $PERSO; then
  FULLSCREEN="document.querySelector('button[aria-label=\"Plein écran\"]:not([disabled])')?.click()"
else
  FULLSCREEN="(async()=>{const u=performance.getEntriesByType('resource').map(e=>e.name).find(n=>/\/src\/state\/ui\.ts/.test(n));const m=await import(u);m.useUi.getState().setFullscreen(true);})()"
fi

# Mode perso, écoute perso : on part de la page de l'album, « Lire », puis on va sur la page voulue (la barre de lecture est remplie).
play_then() { # route [js ensuite]
  echo "(async()=>{const z=(ms)=>new Promise(r=>setTimeout(r,ms));[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Lire')?.click();await z(2500);location.hash='#$1';await z(1500);${2:-}})()"
}

shot() { # nom route thème contexte taille [panneau] [before] [desktop]
  local name=$1 route=$2 theme=$3 ctx=$4 size=$5 panel=${6:-false} before=${7:-} desk=${8:---desktop}
  local url="$BASE#$route" extra=("${EXTRA[@]}")
  local storage="\"eundem.profile.id\":\"$KINAM\",\"eundem.player.context\":\"$ctx\",\"eundem.ui.panelOpen\":$panel,\"eundem.ui.panelTab\":\"queue\""
  # Un thème imposé remplace aussi les réglages perso (couleurs, image de fond).
  [ -n "$theme" ] && storage="$storage,\"eundem.theme.id\":\"$theme\"" && $PERSO && storage="$storage,\"eundem.theme.user\":{}"
  if $PERSO; then
    # Jamais enceinte du Salon, et un appareil à part : la capture ne prend pas la place de la vraie appli côté serveur.
    storage="$storage,\"eundem.salon.listenHere\":false,\"eundem.speaker.enabled\":false,\"eundem.speaker.autoStart\":false,\"eundem.device.id\":\"readme-capture\""
    if [ "$ctx" = local ]; then
      url="$BASE#/album/$ALBUM_ID"
      before=$(play_then "$route" "$before")
    fi
  fi
  local args=(scripts/dev/capture.js "--url=$url" "--out=$OUT/$name.png" "--size=$size" --wait=4500 "--storage={$storage}" "${extra[@]}")
  [ -n "$desk" ] && args+=("$desk")
  [ -n "$before" ] && args+=("--before=$before")
  "$EL" "${args[@]}" 2>&1 | grep -E "Capture|\[page\]" | grep -v "Security Warning" || true
}

shot album "/album/$ALBUM_ID" "$THEME" local 1440x900
shot accueil "/" "$THEME" local 1440x900
shot salon "/salon" "$THEME" salon 1440x900 true
if $PERSO; then
  shot plein-ecran "/album/$ALBUM_ID" "$THEME" local 1440x900 false "$FULLSCREEN"
else
  shot plein-ecran "/salon" "$THEME" salon 1440x900 false "$FULLSCREEN"
fi
shot playlist "/playlist/$PLAYLIST_ID" "$THEME" local 1440x900
shot theme-pomme "/album/$ALBUM_POMME_ID" pomme local 1440x900
shot apparence "/settings/apparence" "$THEME" local 1440x900
shot stockage "/settings/stockage" "$THEME" local 1440x900
shot mobile "/salon" "$THEME" salon 390x844 false "" ""
echo "Captures dans $OUT"
