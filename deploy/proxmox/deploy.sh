#!/usr/bin/env bash
# Déploie Eundem sur le conteneur Proxmox depuis le PC de dev (Git Bash / Linux / macOS).
#   bash deploy/proxmox/deploy.sh                    # serveur + interface web
#   bash deploy/proxmox/deploy.sh --with-installer   # + publie l'installeur Windows (mises à jour auto des applis)
#   bash deploy/proxmox/deploy.sh --no-web           # serveur seul (garde l'interface web déjà en place)
# Variables : EUNDEM_SSH (défaut root@192.168.1.67), EUNDEM_SSH_OPTS (options ssh en plus), CTID (110), CT_IP, PORT.
set -euo pipefail

HOST="${EUNDEM_SSH:-root@192.168.1.67}"
CTID="${CTID:-110}"
CT_IP="${CT_IP:-10.10.10.50}"
PORT="${PORT:-4747}"
WITH_INSTALLER=0
WITH_WEB=1
for arg in "$@"; do
  case "$arg" in
    --with-installer) WITH_INSTALLER=1 ;;
    --no-web) WITH_WEB=0 ;;
    *) echo "Option inconnue : $arg" >&2; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
VERSION="$(node -p "require('./apps/server/package.json').version")"
REL="eundem-$VERSION-$(date +%Y%m%d-%H%M%S)"
SSH_OPTS=(-o ServerAliveInterval=20 -o ConnectTimeout=10)
# shellcheck disable=SC2206
[ -n "${EUNDEM_SSH_OPTS:-}" ] && SSH_OPTS+=(${EUNDEM_SSH_OPTS})

step() { printf '\033[1;35m→\033[0m %s\n' "$*"; }

step "Construction du serveur et de l'interface web ($VERSION)"
npm run build -w @eundem/server >/dev/null
[ "$WITH_WEB" = 1 ] && npm run build:web -w @eundem/desktop >/dev/null

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/$REL"
cp -r apps/server/dist/. "$STAGE/$REL/"
[ "$WITH_WEB" = 1 ] && cp -r apps/desktop/dist-web "$STAGE/$REL/web"
tar -czf "$STAGE/$REL.tgz" -C "$STAGE" "$REL"

FILES=("$STAGE/$REL.tgz")
if [ "$WITH_INSTALLER" = 1 ]; then
  DV="$(node -p "require('./apps/desktop/package.json').version")"
  RDIR="apps/desktop/release/$DV"
  [ -f "$RDIR/latest.yml" ] || { echo "Installeur absent : lancer d'abord « npm run dist:win »" >&2; exit 1; }
  mkdir -p "$STAGE/updates"
  cp "$RDIR/latest.yml" "$RDIR"/Eundem-Setup-"$DV".exe* "$STAGE/updates/"
  tar -czf "$STAGE/updates.tgz" -C "$STAGE/updates" .
  FILES+=("$STAGE/updates.tgz")
fi

step "Envoi vers $HOST"
scp "${SSH_OPTS[@]}" "${FILES[@]}" "$HOST:/tmp/"

step "Installation dans le CT $CTID"
ssh "${SSH_OPTS[@]}" "$HOST" bash -s -- "$CTID" "$REL" "$CT_IP" "$PORT" "$WITH_INSTALLER" "$WITH_WEB" <<'REMOTE'
set -euo pipefail
CTID="$1"; REL="$2"; CT_IP="$3"; PORT="$4"; WITH_INSTALLER="$5"; WITH_WEB="$6"
pct push "$CTID" "/tmp/$REL.tgz" "/tmp/$REL.tgz" && rm -f "/tmp/$REL.tgz"
if [ "$WITH_INSTALLER" = 1 ]; then
  pct push "$CTID" /tmp/updates.tgz /tmp/updates.tgz && rm -f /tmp/updates.tgz
fi
pct exec "$CTID" -- bash -s -- "$REL" "$WITH_INSTALLER" "$WITH_WEB" <<'INNER'
set -euo pipefail
export PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin LC_ALL=C.UTF-8
REL="$1"; WITH_INSTALLER="$2"; WITH_WEB="$3"
cd /opt/eundem/releases
tar --no-same-owner -xzf "/tmp/$REL.tgz" && rm -f "/tmp/$REL.tgz"
cd "$REL"
# Serveur seul : reprendre l'interface web de la version en place.
if [ "$WITH_WEB" != 1 ] && [ -d /opt/eundem/server/web ]; then cp -r /opt/eundem/server/web ./web; fi
npm install --omit=dev --no-audit --no-fund --loglevel=error
readlink -f /opt/eundem/server > /opt/eundem/.previous 2>/dev/null || true
ln -sfn "/opt/eundem/releases/$REL" /opt/eundem/server
if [ "$WITH_INSTALLER" = 1 ]; then
  tar --no-same-owner -xzf /tmp/updates.tgz -C /var/lib/eundem/updates && rm -f /tmp/updates.tgz
  chown -R eundem:eundem /var/lib/eundem/updates
fi
systemctl restart eundem
ls -1dt /opt/eundem/releases/eundem-* | tail -n +4 | xargs -r rm -rf
INNER
for i in $(seq 1 40); do
  if curl -fsS "http://$CT_IP:$PORT/api/info" >/dev/null 2>&1; then
    curl -fsS "http://$CT_IP:$PORT/api/info"; echo; exit 0
  fi
  sleep 1
done
echo "Le serveur ne répond pas : retour à la version précédente (journal : pct exec $CTID -- journalctl -u eundem -n 80)" >&2
pct exec "$CTID" -- bash -c 'p=$(cat /opt/eundem/.previous 2>/dev/null); [ -n "$p" ] && [ -d "$p" ] && ln -sfn "$p" /opt/eundem/server && systemctl restart eundem' || true
exit 1
REMOTE

step "Déployé : http://192.168.1.67:$PORT"
