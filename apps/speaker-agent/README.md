# Agent enceinte Eundem (`eundem-speaker`)

Petit programme **sans écran** qui transforme un Raspberry Pi (ou tout Linux : serveur, mini-PC) relié à l'enceinte du
salon en **sortie du Salon**. Un seul appareil est branché à l'enceinte — l'agent — et **tout le monde pilote la
musique** depuis l'appli Eundem (PC) ou sa version web (téléphones) : ajouter à la file, pause, suivant, volume…

Cas typique : une **Hisense Party Rocket 160** reliée au Pi en **Bluetooth** (ou par câble sur son entrée AUX).
L'enceinte n'a besoin ni d'AirPlay, ni de Chromecast, ni de Wi-Fi : elle reçoit le son du Pi comme celui d'un téléphone.

```
 Téléphones (web) ──┐  commandes   ┌─────────────────────┐   flux audio   ┌──────────────────────┐  Bluetooth  ┌──────────────┐
 PC (appli Eundem) ─┴────────────▶ │ Serveur Eundem       │──────────────▶ │ Raspberry Pi          │ ──────────▶ │ Hisense Party│
                    (file commune) │ 192.168.1.67:4747    │◀── WebSocket ─▶│ eundem-speaker + mpv  │  ou jack    │ Rocket 160   │
                                   └─────────────────────┘                └──────────────────────┘             └──────────────┘
```

## Fonctionnement

- L'agent se connecte au serveur (WebSocket `/api/ws`) et se déclare comme sortie `agent:<identifiant>` : il apparaît
  dans le sélecteur de sortie du Salon sous le nom choisi (`--name`).
- Quand le Salon le choisit, le serveur lui envoie l'état désiré (morceau, position, lecture/pause, volume, morceau
  suivant). L'agent le fait jouer par **mpv** (piloté en JSON IPC), précharge le morceau suivant pour enchaîner sans
  blanc, et renvoie son état (à chaque changement et toutes les 2 s) ainsi que la fin de chaque morceau.
- Serveur injoignable : lecture en pause, reconnexion automatique (0,5 s → 10 s). mpv planté ou figé : relancé, et la
  lecture reprend à la bonne position. mpv absent : statut « erreur » visible dans l'appli. Une autre sortie choisie
  dans l'appli : l'agent s'arrête.
- mpv est lancé avec `--no-config` : ni `mpv.conf`, ni `input.conf`, ni scripts (une option comme `loop-playlist` ou
  `shuffle` perturberait le suivi des morceaux). La sortie audio se règle avec `EUNDEM_AUDIO_DEVICE`.
- L'agent mesure le temps sur une horloge monotone : un Pi sans horloge matérielle dont l'heure est corrigée d'un
  coup par NTP après le démarrage ne perturbe ni la position de lecture ni la connexion.

## Prérequis

- Raspberry Pi 3, 4 ou 5 sous **Raspberry Pi OS 64 bits** (Bookworm ou Trixie), ou Debian 12+ / Ubuntu 22.04+.
- **mpv 0.33 ou plus récent** (Debian 12 : 0.35, Debian 13 : 0.40).
- **Node.js 24**.
- Le serveur joignable depuis le Pi : `curl http://192.168.1.67:4747/api/info` doit répondre.

## 1. Installer mpv et Node.js 24 (sur le Pi)

```sh
sudo apt update
sudo apt install -y mpv curl xz-utils

# Node.js 24, archive officielle (remplacer arm64 par x64 sur un PC)
ARCH=arm64
NODE_TAR=$(curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep -o "node-v24[0-9.]*-linux-$ARCH.tar.xz" | head -n1)
curl -fsSLO "https://nodejs.org/dist/latest-v24.x/$NODE_TAR"
sudo tar -xJf "$NODE_TAR" -C /usr/local --strip-components=1
node --version    # v24.…
```

## 2. Installer l'agent et créer l'utilisateur dédié

Sur le PC de développement, dans le dépôt Eundem :

```sh
npm run build -w @eundem/speaker-agent     # → apps/speaker-agent/dist/agent.mjs (un seul fichier, sans dépendance)
scp apps/speaker-agent/dist/agent.mjs deploy/speaker-agent/eundem-speaker.service deploy/speaker-agent/eundem-speaker.env pi@raspberrypi.local:/tmp/
```

Sur le Pi :

```sh
sudo install -D -m 0755 /tmp/agent.mjs /opt/eundem-speaker/agent.mjs
sudo useradd --system --create-home --home-dir /var/lib/eundem-speaker --shell /usr/sbin/nologin eundem-speaker
sudo usermod -aG audio eundem-speaker
```

Essai à la main (Ctrl+C pour arrêter), **sous l'utilisateur du service** : l'identifiant d'appareil est alors créé dans
son dossier (`/var/lib/eundem-speaker/.config/eundem-speaker/device-id`) et sera repris tel quel par le service. Lancé
sous `pi`, l'essai créerait un autre identifiant, donc une seconde sortie du même nom (voir Dépannage).

```sh
sudo -u eundem-speaker -H node /opt/eundem-speaker/agent.mjs --server http://192.168.1.67:4747 --name "Raspberry du salon" --verbose
```

La sortie « Raspberry du salon » doit apparaître dans le sélecteur de sortie du Salon. Reste à brancher le son.

## 3. Relier l'enceinte

### Option A — Bluetooth (PipeWire)

PipeWire gère le son Bluetooth (A2DP). Le service tournant sous `eundem-speaker`, c'est **cet utilisateur** qui doit
avoir sa propre session PipeWire, active même sans personne de connecté.

1. Paquets, groupe et session permanente :

   ```sh
   sudo apt install -y bluez pipewire pipewire-pulse wireplumber libspa-0.2-bluetooth
   sudo usermod -aG bluetooth eundem-speaker
   sudo systemctl --global enable pipewire.socket pipewire-pulse.socket wireplumber.service
   sudo loginctl enable-linger eundem-speaker
   ```

2. Autoriser WirePlumber à gérer le Bluetooth sans « siège » actif (par défaut, il ne le fait que pour l'utilisateur
   connecté à l'écran). Version : `wireplumber --version`.

   ```sh
   CONF=/var/lib/eundem-speaker/.config/wireplumber
   # WirePlumber 0.5 (Debian 13, Raspberry Pi OS Trixie)
   sudo -u eundem-speaker mkdir -p $CONF/wireplumber.conf.d
   printf 'wireplumber.profiles = {\n  main = {\n    monitor.bluez.seat-monitoring = disabled\n  }\n}\n' \
     | sudo -u eundem-speaker tee $CONF/wireplumber.conf.d/80-eundem.conf >/dev/null
   # WirePlumber 0.4 (Debian 12, Raspberry Pi OS Bookworm)
   sudo -u eundem-speaker mkdir -p $CONF/bluetooth.lua.d
   echo 'bluez_monitor.properties["with-logind"] = false' \
     | sudo -u eundem-speaker tee $CONF/bluetooth.lua.d/80-eundem.lua >/dev/null

   sudo systemctl restart "user@$(id -u eundem-speaker).service"
   ```

3. Appairer l'enceinte (Hisense en mode Bluetooth / appairage) :

   ```sh
   sudo bluetoothctl
   # puis, dans bluetoothctl :
   power on
   agent on
   default-agent
   scan on                      # attendre la ligne « XX:XX:XX:XX:XX:XX Hisense … »
   pair XX:XX:XX:XX:XX:XX
   trust XX:XX:XX:XX:XX:XX      # reconnexion automatique
   connect XX:XX:XX:XX:XX:XX
   scan off
   quit
   ```

4. Vérifier que la session PipeWire de `eundem-speaker` voit l'enceinte, et tester le son :

   ```sh
   alias asu='sudo -u eundem-speaker XDG_RUNTIME_DIR=/run/user/$(id -u eundem-speaker)'
   asu wpctl status                       # la sortie « bluez_output… » doit figurer parmi les « Sinks » (* = par défaut)
   asu pw-play /usr/share/sounds/alsa/Front_Center.wav
   asu mpv --audio-device=help            # noms utilisables pour EUNDEM_AUDIO_DEVICE
   ```

   WirePlumber bascule en général tout seul sur l'enceinte Bluetooth quand elle se connecte. Sinon, fixer la sortie
   dans `/etc/default/eundem-speaker` : `EUNDEM_AUDIO_DEVICE=pipewire/bluez_output.XX_XX_XX_XX_XX_XX.1` (nom exact donné
   par `mpv --audio-device=help`).

Conseils : Pi à quelques mètres de l'enceinte, sans obstacle. Sur Pi 3 et 4, Wi-Fi 2,4 GHz et Bluetooth partagent la
même puce : un câble Ethernet (ou le Wi-Fi 5 GHz) évite les coupures du son Bluetooth.

### Option B — Câble jack (entrée AUX)

- Raspberry Pi 3 / 4 : sortie analogique 3,5 mm intégrée (un léger souffle est possible). Raspberry Pi 5 : pas de prise
  jack → DAC USB ou carte son (HAT).
- Sans PipeWire (Raspberry Pi OS Lite), mpv parle directement à ALSA : `aplay -l` liste les cartes, puis
  `EUNDEM_AUDIO_DEVICE=alsa/plughw:CARD=Headphones,DEV=0`. Monter le volume ALSA au maximum (`alsamixer -c Headphones`) :
  le volume se règle ensuite depuis l'appli.
- Avec PipeWire : choisir la sortie analogique comme sortie par défaut (`asu wpctl set-default <id>`).

## 4. Service systemd

```sh
sudo install -m 0644 /tmp/eundem-speaker.service /etc/systemd/system/eundem-speaker.service
sudo install -m 0644 /tmp/eundem-speaker.env /etc/default/eundem-speaker
sudo nano /etc/default/eundem-speaker      # EUNDEM_SERVER, EUNDEM_SPEAKER_NAME, EUNDEM_AUDIO_DEVICE…
sudo systemctl daemon-reload
sudo systemctl enable --now eundem-speaker
journalctl -u eundem-speaker -f
```

- L'identifiant d'appareil (créé lors de l'essai de l'étape 2, sinon au premier démarrage) est dans
  `/var/lib/eundem-speaker/.config/eundem-speaker/device-id` : le conserver permet au serveur de reconnaître la même
  enceinte après un redémarrage (sortie mémorisée, reprise automatique).
- L'agent fournit lui-même `XDG_RUNTIME_DIR=/run/user/<uid>` à mpv quand systemd ne le définit pas (nécessaire pour
  joindre PipeWire), même si la session PipeWire de l'utilisateur démarre après lui.
- Le service est ordonné après `time-sync.target` (sans effet tant que rien ne retarde cette cible). Facultatif :
  `sudo systemctl enable systemd-time-wait-sync` le fait attendre la première synchro NTP au démarrage — mais sans accès
  à un serveur NTP (pas d'Internet), il ne démarrerait plus du tout. L'agent n'en a pas besoin (horloge monotone).
- Mise à jour : recopier `agent.mjs` dans `/opt/eundem-speaker/`, puis `sudo systemctl restart eundem-speaker`.

## Utilisation

Dans l'appli (PC ou téléphone), contexte **Salon** → sélecteur de sortie → « Raspberry du salon ». Chacun ajoute à la
file, met en pause, passe un morceau… et la musique sort de l'enceinte reliée au Pi. Le volume de l'appli règle celui
de mpv : laisser l'enceinte à un niveau confortable (ou au maximum pour garder toute la plage dans l'appli).

## Options

| Option | Variable d'environnement | Défaut | Rôle |
| --- | --- | --- | --- |
| `--server <url>` | `EUNDEM_SERVER` | *(obligatoire)* | Adresse du serveur. `192.168.1.67` seul équivaut à `http://192.168.1.67:4747`. |
| `--name <nom>` | `EUNDEM_SPEAKER_NAME` | `Enceinte <machine>` | Nom de la sortie dans l'appli. |
| `--mpv <chemin>` | `EUNDEM_MPV` | `mpv` | Exécutable mpv. |
| `--audio-device <id>` | `EUNDEM_AUDIO_DEVICE` | sortie par défaut | Sortie audio de mpv (`mpv --audio-device=help`). |
| `--device-id <id>` | `EUNDEM_DEVICE_ID` | généré puis conservé | Identifiant stable (`~/.config/eundem-speaker/device-id`, `%APPDATA%\eundem-speaker\device-id` sous Windows). |
| `-v`, `--verbose` | `EUNDEM_VERBOSE=1` | non | Journal détaillé : synchros reçues, commandes envoyées à mpv. |
| `-h`, `--help` / `-V`, `--version` | | | Aide / version. |

Les options priment sur les variables d'environnement.

## Dépannage

- **Journal** : `journalctl -u eundem-speaker -f` (avec `EUNDEM_VERBOSE=1` pour le détail).
- **« mpv introuvable »** : `sudo apt install mpv`, ou `EUNDEM_MPV=/chemin/vers/mpv`.
- **La sortie n'apparaît pas dans l'appli** : vérifier `EUNDEM_SERVER` et `curl http://192.168.1.67:4747/api/info`
  depuis le Pi.
- **Statut « erreur » dans l'appli, « sortie audio indisponible »** : enceinte éteinte ou déconnectée, ou PipeWire absent
  pour l'utilisateur dédié (`loginctl enable-linger eundem-speaker`, puis `asu wpctl status`).
- **Pas de son mais lecture en cours** : la sortie par défaut n'est pas l'enceinte (`asu wpctl status`), fixer
  `EUNDEM_AUDIO_DEVICE`.
- **L'enceinte ne se reconnecte pas quand on la rallume** : `trust` fait ? Sinon `sudo bluetoothctl connect XX:XX:…`.
  Beaucoup d'enceintes se reconnectent d'elles-mêmes au dernier appareil appairé.
- **Deux sorties « Raspberry du salon » dans l'appli, dont une toujours hors ligne** : l'agent a tourné sous un autre
  utilisateur (typiquement un essai lancé sous `pi`), qui a son propre identifiant d'appareil
  (`/home/pi/.config/eundem-speaker/device-id`). Choisir la sortie en ligne dans le sélecteur ; ou faire reprendre au
  service l'identité de l'autre (celle que le Salon a mémorisée) : `cat /home/pi/.config/eundem-speaker/device-id`,
  puis `EUNDEM_DEVICE_ID=<identifiant>` dans `/etc/default/eundem-speaker` et `sudo systemctl restart eundem-speaker`.
- **« Nom de sortie trop long »** au démarrage (le service s'arrête, code 2) : 100 caractères au maximum pour
  `EUNDEM_SPEAKER_NAME`.

## Limites connues

- Le fondu enchaîné (`crossfadeMs`) n'est pas appliqué : enchaînement direct, sans blanc (préchargement du morceau
  suivant + `--gapless-audio`).
- mpv antérieur à 0.33 : pas d'identifiants d'entrée de playlist, suivi approximatif des fins de morceau.
- Si l'enceinte Bluetooth se déconnecte en pleine lecture, PipeWire peut basculer le son vers une autre sortie du Pi
  sans que mpv le signale : l'agent ne le détecte pas.
- Coupure du flux en cours de morceau : reprise à la bonne position (2 fois au plus), au-delà le morceau est considéré
  comme terminé. Fichier illisible : un nouvel essai après 2 s, puis statut « erreur » (le serveur décide de la suite).
- Commande refusée par mpv : renvoyée avec une attente croissante (0,5 s → 5 s) jusqu'à ce qu'elle passe. mpv qui ne
  répond plus (2 commandes d'affilée sans réponse en 10 s chacune) : tué puis relancé, soit environ 20 s de blocage.
- mpv indisponible (absent, ou en cours de relance) : statut « erreur » envoyé au serveur ; s'il dure plus de quelques
  secondes, le serveur peut passer au morceau suivant comme pour un fichier illisible.
- Seules les adresses de flux http(s) sont jouées (un faux serveur ne peut pas faire ouvrir de fichier local à mpv).

## Développement

```sh
npm run dev -w @eundem/speaker-agent -- --server http://localhost:4747 --verbose   # sans build (tsx)
cd apps/speaker-agent && npx vitest run       # tests : faux mpv (JSON IPC) + faux serveur WebSocket
npx tsc -p apps/speaker-agent/tsconfig.json    # types
npm run build -w @eundem/speaker-agent         # dist/agent.mjs
```

L'agent fonctionne aussi sous Windows (tube nommé `\\.\pipe\…`) avec mpv pour Windows :
`--mpv "C:\Program Files\mpv\mpv.exe"`. Pour un PC Windows branché à l'enceinte, le **Mode Enceinte** de l'appli reste
plus simple.

| Fichier | Rôle |
| --- | --- |
| `src/agent.ts` | Point d'entrée : ligne de commande, identifiant, signaux d'arrêt. |
| `src/cli.ts` | Options et variables d'environnement. |
| `src/device-id.ts` | Identifiant d'appareil stable. |
| `src/connection.ts` | WebSocket : hello, output.register, ping/pong, reconnexion. |
| `src/clock.ts` | Décalage d'horloge avec le serveur. |
| `src/controller.ts` | output.sync → lecteur ; rapports output.status / output.ended. |
| `src/reconcile.ts` | Réconciliation pure (état désiré → actions), testée cas par cas. |
| `src/player.ts` | Interface du lecteur. |
| `src/mpv/ipc.ts` | Client JSON IPC de mpv. |
| `src/mpv/player.ts` | Lancement et supervision de mpv, suivi de la playlist. |
| `src/mpv/options.ts` | Arguments de mpv, chemin du socket IPC, environnement. |
| `src/app.ts` | Assemblage connexion + contrôleur + lecteur. |
