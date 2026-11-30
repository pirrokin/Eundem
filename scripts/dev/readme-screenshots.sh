#!/usr/bin/env bash
# Régénère les captures du README (docs/screenshots/) depuis la version web de dev.
# Prérequis : serveur de dev sur :4747 rempli par scripts/demo/seed.mjs, et « npm run dev:web -w @eundem/desktop » sur :5174.
# Usage (racine du dépôt) : bash scripts/dev/readme-screenshots.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
OUT=docs/screenshots
mkdir -p "$OUT"
EL=node_modules/electron/dist/electron.exe
[ -x "$EL" ] || EL=node_modules/.bin/electron
API=http://localhost:4747

KINAM=$(curl -s "$API/api/profiles" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).find(p=>p.isAdmin).id))")
id() { curl -s "$API/api/$1" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);const a=Array.isArray(j)?j:j.items;console.log(a.find(x=>(x.title??x.name)===process.argv[1]).id)})" "$2"; }
ALBUM_NEONS=$(id 'albums?limit=50' 'Néons de minuit')
ALBUM_CARTES=$(id 'albums?limit=50' 'Cartes postales')
PL_SOIREE=$(id playlists 'Soirée au salon')

# Ouvre le plein écran via le store ui (module réellement chargé par Vite).
FULLSCREEN="(async()=>{const u=performance.getEntriesByType('resource').map(e=>e.name).find(n=>/\/src\/state\/ui\.ts/.test(n));const m=await import(u);m.useUi.getState().setFullscreen(true);})()"

shot() { # nom route thème contexte taille [panneau] [before] [desktop]
  local name=$1 route=$2 theme=$3 ctx=$4 size=$5 panel=${6:-false} before=${7:-} desk=${8:---desktop}
  local storage="{\"eundem.profile.id\":\"$KINAM\",\"eundem.theme.id\":\"$theme\",\"eundem.player.context\":\"$ctx\",\"eundem.ui.panelOpen\":$panel,\"eundem.ui.panelTab\":\"queue\"}"
  local args=(scripts/dev/capture.js "--url=http://localhost:5174/#$route" "--out=$OUT/$name.png" "--size=$size" --wait=4500 "--storage=$storage")
  [ -n "$desk" ] && args+=("$desk")
  [ -n "$before" ] && args+=("--before=$before")
  "$EL" "${args[@]}" 2>&1 | grep -E "Capture|\[page\]" | grep -v "Security Warning" || true
}

shot album "/album/$ALBUM_NEONS" verre local 1440x900
shot accueil "/" verre local 1440x900
shot salon "/salon" verre salon 1440x900 true
shot plein-ecran "/salon" verre salon 1440x900 false "$FULLSCREEN"
shot playlist "/playlist/$PL_SOIREE" verre local 1440x900
shot theme-pomme "/album/$ALBUM_CARTES" pomme local 1440x900
shot apparence "/settings/apparence" verre local 1440x900
shot stockage "/settings/stockage" verre local 1440x900
shot mobile "/salon" verre salon 390x844 false "" ""
echo "Captures dans $OUT"
