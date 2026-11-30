#!/usr/bin/env bash
# Provisionne le conteneur Eundem sur l'hôte Proxmox « fable ». À lancer EN ROOT SUR L'HÔTE. Idempotent.
#   bash provision.sh
# Crée : montage CIFS de la musique (NAS), hookscript, CT 110 Debian 13 (Node 24, utilisateur eundem, service systemd),
#        DNAT 192.168.1.67:4747 → CT, nom eundem.lab (Caddy + dnsmasq .lab).
set -euo pipefail

CTID="${CTID:-110}"
CT_HOSTNAME="${CT_HOSTNAME:-eundem}"
CT_IP="${CT_IP:-10.10.10.50}"
CT_GW="${CT_GW:-10.10.10.2}"
CT_BRIDGE="${CT_BRIDGE:-vmbr1}"
CT_STORAGE="${CT_STORAGE:-vm-data}"
CT_DISK_GB="${CT_DISK_GB:-8}"
CT_MEM="${CT_MEM:-1024}"
CT_CORES="${CT_CORES:-2}"
TEMPLATE="${TEMPLATE:-debian-13-standard_13.6-1_amd64.tar.zst}"
HOST_LAN_IP="${HOST_LAN_IP:-192.168.1.67}"
HOST_TAILNET_IP="${HOST_TAILNET_IP:-100.80.229.90}"
PORT="${PORT:-4747}"
NAS_SHARE="${NAS_SHARE:-//10.10.10.40/kinam}"
NAS_SUBDIR="${NAS_SUBDIR:-Musique}"
NAS_CREDENTIALS="${NAS_CREDENTIALS:-/root/.smb-kinam}"   # fichier credentials CIFS existant (jamais copié ailleurs)
MUSIC_HOST_DIR="${MUSIC_HOST_DIR:-/mnt/eundem-musique}"
MUSIC_CT_DIR="${MUSIC_CT_DIR:-/srv/musique}"
ACCESS_HINT="${ACCESS_HINT:-\\\\192.168.1.67\\kinam\\Musique}"
CT_UID=1000                       # utilisateur eundem dans le CT
HOST_UID=$((100000 + CT_UID))     # mappage des CT non privilégiés
STAMP="$(date +%F)"

log() { printf '\033[1;35m[eundem]\033[0m %s\n' "$*"; }
need() { command -v "$1" >/dev/null || { echo "commande manquante : $1" >&2; exit 1; }; }
need pct; need pveam; need iptables

# ---------------------------------------------------------------- 1. dossier Musique sur le NAS
if [ ! -f "$NAS_CREDENTIALS" ]; then echo "Identifiants CIFS introuvables : $NAS_CREDENTIALS" >&2; exit 1; fi
TMP_MNT="$(mktemp -d)"
if mount -t cifs "$NAS_SHARE" "$TMP_MNT" -o "credentials=$NAS_CREDENTIALS,vers=3.0,iocharset=utf8" 2>/dev/null; then
  mkdir -p "$TMP_MNT/$NAS_SUBDIR" && log "Dossier $NAS_SHARE/$NAS_SUBDIR prêt"
  umount "$TMP_MNT"
else
  echo "Impossible de monter $NAS_SHARE (NAS éteint ?)" >&2; rmdir "$TMP_MNT"; exit 1
fi
rmdir "$TMP_MNT"

# ---------------------------------------------------------------- 2. montage persistant pour le CT
mkdir -p "$MUSIC_HOST_DIR"
UNIT="$(systemd-escape -p --suffix=mount "$MUSIC_HOST_DIR")"
cat > "/etc/systemd/system/$UNIT" <<EOF
# Musique d'Eundem (CT $CTID) : $NAS_SHARE/$NAS_SUBDIR, fichiers vus comme l'utilisateur eundem du CT.
[Unit]
Description=Musique Eundem ($NAS_SHARE/$NAS_SUBDIR)
After=network-online.target
Wants=network-online.target

[Mount]
What=$NAS_SHARE/$NAS_SUBDIR
Where=$MUSIC_HOST_DIR
Type=cifs
Options=credentials=$NAS_CREDENTIALS,vers=3.0,uid=$HOST_UID,gid=$HOST_UID,forceuid,forcegid,file_mode=0664,dir_mode=0775,iocharset=utf8,soft,nofail,_netdev,serverino,actimeo=2
TimeoutSec=30

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "$UNIT" >/dev/null 2>&1 || true
mountpoint -q "$MUSIC_HOST_DIR" || systemctl start "$UNIT"
mountpoint -q "$MUSIC_HOST_DIR" && log "Musique montée sur $MUSIC_HOST_DIR"

# Hookscript : au démarrage du CT, attendre que le NAS soit monté (le NAS démarre juste avant, ordre 3).
mkdir -p /var/lib/vz/snippets
cat > /var/lib/vz/snippets/eundem-hook.sh <<EOF
#!/bin/bash
# Hookscript Proxmox du CT $CTID (Eundem) : monte la musique du NAS avant le démarrage du conteneur.
phase="\$2"
if [ "\$phase" = "pre-start" ]; then
  for i in \$(seq 1 60); do
    mountpoint -q "$MUSIC_HOST_DIR" && exit 0
    systemctl start '$UNIT' 2>/dev/null
    mountpoint -q "$MUSIC_HOST_DIR" && exit 0
    sleep 3
  done
  echo "eundem-hook : NAS indisponible, démarrage sans la musique" >&2
fi
exit 0
EOF
chmod 755 /var/lib/vz/snippets/eundem-hook.sh

# ---------------------------------------------------------------- 3. conteneur
if ! pveam list local | grep -q "$TEMPLATE"; then
  log "Téléchargement du modèle $TEMPLATE"
  pveam update >/dev/null
  pveam download local "$TEMPLATE"
fi

if ! pct status "$CTID" >/dev/null 2>&1; then
  log "Création du CT $CTID ($CT_HOSTNAME, $CT_IP)"
  pct create "$CTID" "local:vztmpl/$TEMPLATE" \
    --hostname "$CT_HOSTNAME" \
    --description "Eundem : streaming audio maison et file d'attente commune (Salon). Node 24, port $PORT. Musique : $NAS_SHARE/$NAS_SUBDIR via $MUSIC_HOST_DIR. Sources : github.com/pirrokin/Eundem (deploy/proxmox)." \
    --unprivileged 1 --features nesting=1 \
    --cores "$CT_CORES" --memory "$CT_MEM" --swap 512 \
    --rootfs "$CT_STORAGE:$CT_DISK_GB" \
    --net0 "name=eth0,bridge=$CT_BRIDGE,ip=$CT_IP/24,gw=$CT_GW" \
    --nameserver 1.1.1.1 --searchdomain lab \
    --onboot 1 --startup order=4 \
    --timezone Europe/Paris --ostype debian \
    --mp0 "$MUSIC_HOST_DIR,mp=$MUSIC_CT_DIR,backup=0" \
    --hookscript local:snippets/eundem-hook.sh
fi
pct status "$CTID" | grep -q running || pct start "$CTID"
for i in $(seq 1 30); do pct exec "$CTID" -- true 2>/dev/null && break; sleep 1; done

log "Configuration interne du CT"
pct exec "$CTID" -- bash -s <<'INNER'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive LC_ALL=C.UTF-8 LANG=C.UTF-8
export PATH=/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
for i in $(seq 1 20); do getent hosts deb.debian.org >/dev/null && break; sleep 1; done
apt-get update -qq
apt-get install -y -qq ca-certificates curl xz-utils >/dev/null
id eundem >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/eundem --uid 1000 --shell /usr/sbin/nologin eundem
install -d -o eundem -g eundem -m 750 /var/lib/eundem /var/lib/eundem/updates
install -d -o root -g root -m 755 /opt/eundem /opt/eundem/releases /etc/eundem

# Node 24 (archive officielle, somme de contrôle vérifiée)
if ! /opt/node/bin/node -v 2>/dev/null | grep -q '^v24\.'; then
  base=https://nodejs.org/dist/latest-v24.x
  file=$(curl -fsSL "$base/SHASUMS256.txt" | awk '/linux-x64\.tar\.xz$/ {print $2}')
  sum=$(curl -fsSL "$base/SHASUMS256.txt" | awk '/linux-x64\.tar\.xz$/ {print $1}')
  curl -fsSL -o "/tmp/$file" "$base/$file"
  echo "$sum  /tmp/$file" | sha256sum -c - >/dev/null
  rm -rf "/opt/${file%.tar.xz}"
  tar --no-same-owner -xJf "/tmp/$file" -C /opt
  ln -sfn "/opt/${file%.tar.xz}" /opt/node
  rm -f "/tmp/$file"
fi
ln -sf /opt/node/bin/node /usr/local/bin/node
ln -sf /opt/node/bin/npm /usr/local/bin/npm
ln -sf /opt/node/bin/npx /usr/local/bin/npx
chown -R root:root "$(readlink -f /opt/node)"
echo "Node $(node -v) / npm $(npm -v)"
INNER

# Fichier d'environnement + unité systemd
pct exec "$CTID" -- test -f /etc/eundem/eundem.env || pct exec "$CTID" -- bash -c "cat > /etc/eundem/eundem.env" <<EOF
# Configuration du serveur Eundem (lue par systemd).
NODE_ENV=production
EUNDEM_PORT=$PORT
EUNDEM_HOST=0.0.0.0
EUNDEM_DATA_DIR=/var/lib/eundem
EUNDEM_PUBLIC_URL=http://$HOST_LAN_IP:$PORT
EUNDEM_WEB_DIR=/opt/eundem/server/web
EUNDEM_UPDATES_DIR=/var/lib/eundem/updates
EUNDEM_BROWSE_ROOTS=/srv:/mnt:/media
EUNDEM_ZONES='Musique=$MUSIC_CT_DIR|$ACCESS_HINT'
EOF
pct push "$CTID" "$(dirname "$0")/eundem.service" /etc/systemd/system/eundem.service 2>/dev/null || \
  pct exec "$CTID" -- bash -c "cat > /etc/systemd/system/eundem.service" < "$(dirname "$0")/eundem.service"
pct exec "$CTID" -- systemctl daemon-reload
pct exec "$CTID" -- systemctl enable eundem >/dev/null 2>&1 || true

# ---------------------------------------------------------------- 4. accès LAN (DNAT, comme le SMB du NAS)
RULE=(-t nat PREROUTING -i vmbr0 -d "$HOST_LAN_IP" -p tcp --dport "$PORT" -j DNAT --to-destination "$CT_IP:$PORT")
iptables -t nat -C "${RULE[@]:2}" 2>/dev/null || iptables -t nat -A "${RULE[@]:2}"
if ! grep -q -- "--dport $PORT -j DNAT" /etc/network/interfaces; then
  cp /etc/network/interfaces "/root/interfaces.bak-$STAMP-eundem"
  awk -v ip="$HOST_LAN_IP" -v port="$PORT" -v dst="$CT_IP:$PORT" -v ct="$CTID" '
    { print }
    /post-down iptables -t nat -D PREROUTING .*--dport 445 -j DNAT/ && !done {
      print "\t# Eundem (CT " ct ") pour le LAN"
      print "\tpost-up   iptables -t nat -A PREROUTING -i vmbr0 -d " ip " -p tcp --dport " port " -j DNAT --to-destination " dst
      print "\tpost-down iptables -t nat -D PREROUTING -i vmbr0 -d " ip " -p tcp --dport " port " -j DNAT --to-destination " dst
      done = 1
    }' "/root/interfaces.bak-$STAMP-eundem" > /etc/network/interfaces.new
  if grep -q -- "--dport $PORT -j DNAT" /etc/network/interfaces.new; then
    mv /etc/network/interfaces.new /etc/network/interfaces
    log "DNAT persistant ajouté dans /etc/network/interfaces (sauvegarde : /root/interfaces.bak-$STAMP-eundem)"
  else
    rm -f /etc/network/interfaces.new
    echo "Ancre SMB introuvable dans /etc/network/interfaces : règle DNAT appliquée seulement en mémoire" >&2
  fi
fi

# ---------------------------------------------------------------- 5. eundem.lab (Caddy + dnsmasq)
if ! grep -q 'eundem.lab' /etc/caddy/Caddyfile; then
  cp /etc/caddy/Caddyfile "/root/Caddyfile.bak-$STAMP-eundem"
  cat >> /etc/caddy/Caddyfile <<EOF

# Eundem (CT $CTID) : streaming audio maison
http://eundem.lab, https://eundem.lab {
	request_body {
		max_size 0
	}
	reverse_proxy $CT_IP:$PORT {
		flush_interval -1
	}
}
EOF
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 \
    && systemctl reload caddy && log "Caddy : eundem.lab ajouté" \
    || { cp "/root/Caddyfile.bak-$STAMP-eundem" /etc/caddy/Caddyfile; echo "Caddyfile invalide, restauré" >&2; }
fi
for inst in lan tailnet; do
  conf="/etc/lab-dns/$inst.conf"
  [ -f "$conf" ] || continue
  if ! grep -q 'eundem.lab' "$conf"; then
    ip=$([ "$inst" = lan ] && echo "$HOST_LAN_IP" || echo "$HOST_TAILNET_IP")
    cp "$conf" "/root/lab-dns-$inst.bak-$STAMP-eundem"
    echo "address=/eundem.lab/$ip" >> "$conf"
    dnsmasq --test --conf-file="$conf" >/dev/null 2>&1 && systemctl restart "lab-dns@$inst" \
      || { cp "/root/lab-dns-$inst.bak-$STAMP-eundem" "$conf"; echo "dnsmasq $inst invalide, restauré" >&2; }
  fi
done

log "Terminé. CT $CTID prêt ; déployer l'application avec deploy/proxmox/deploy.sh depuis le PC de dev."
