<div align="center">

<img src="apps/desktop/build/icon.png" width="96" alt="Logo Eundem" />

# Eundem

**Le streaming audio de la maison : ta musique sur ton NAS, l'ergonomie d'Apple Music, et une file d'attente commune façon Jam pour l'enceinte du salon.**

*Eundem* (latin) : « le même ». Tout le monde écoute la même chose, au même endroit.

[Captures](#captures) · [Fonctionnalités](#fonctionnalités) · [Le Salon](#le-salon-et-lenceinte) · [Installation](#installation) · [Modding](#modding) · [Architecture](#architecture) · [Développement](#développement)

</div>

---

<img src="docs/screenshots/album.png" alt="Page d'un album" width="100%" />

## Captures

| | |
|---|---|
| <img src="docs/screenshots/accueil.png" alt="Accueil" /> <br/><sub><b>Accueil</b> : écoutés récemment, ajouts, favoris</sub> | <img src="docs/screenshots/salon.png" alt="Salon" /> <br/><sub><b>Salon</b> : la file commune sur l'enceinte, lecture automatique, réactions</sub> |
| <img src="docs/screenshots/plein-ecran.png" alt="Plein écran et paroles" /> <br/><sub><b>Plein écran</b> : pochette, paroles, suite de la file</sub> | <img src="docs/screenshots/playlist.png" alt="Playlist" /> <br/><sub><b>Playlists</b> collaboratives</sub> |
| <img src="docs/screenshots/theme-pomme.png" alt="Thème Pomme" /> <br/><sub>Thème <b>Pomme</b> (clair, barre en haut)</sub> | <img src="docs/screenshots/apparence.png" alt="Éditeur de thème" /> <br/><sub><b>Apparence</b> : 5 thèmes, éditeur, mods</sub> |
| <img src="docs/screenshots/stockage.png" alt="Zones de stockage" /> <br/><sub><b>Stockage</b> : zones, scan, envoi de fichiers</sub> | <img src="docs/screenshots/mobile.png" alt="Version mobile" width="45%" /> <br/><sub><b>Téléphone</b> : télécommande du Salon</sub> |

> Captures d'une vraie installation (version 0.4.4) : thème perso avec image de fond, bibliothèque du NAS. Elles se régénèrent avec `bash scripts/dev/readme-screenshots.sh --perso` ; sans option, le script utilise la bibliothèque de démonstration de `scripts/demo` (musique synthétique, artistes fictifs).

## Fonctionnalités

- **Bibliothèque** : albums, artistes, morceaux, genres, favoris, ajouts récents, recherche instantanée (accents ignorés), pochettes et couleurs extraites, paroles synchronisées (`.lrc` ou tags).
- **Playlists** : création, glisser-déposer, réordonnancement, playlists collaboratives.
- **Deux façons d'écouter**, toujours visibles :
  - **Écoute perso** : ta file privée, le son sur ton PC ou ton casque.
  - **Salon** : LA file commune, jouée par l'enceinte du salon et pilotée par tout le monde.
- **Le Salon, façon Jam** : ajouter sans jamais couper le morceau en cours, « qui a ajouté quoi », file équitable (chacun son tour), vote pour passer, réactions, lecture automatique, permissions réglables par l'admin, QR code pour rejoindre depuis un téléphone.
- **Sorties façon Spotify Connect** : le PC branché à l'enceinte (*Mode Enceinte*), un lecteur sans écran (Raspberry Pi), ou une enceinte **Chromecast** pilotée directement par le serveur.
- **Appli Windows** installable (fenêtre sans bordure, zone de notification, touches multimédia, mises à jour depuis ton serveur) **et version web** servie par le serveur, pensée pour les téléphones.
- **Zones de stockage** : un ou plusieurs dossiers du serveur (le NAS) ; ajout de musique par glisser-déposer dans l'appli ou via le partage réseau ; scan automatique ; garde-fou si le NAS n'est pas monté.
- **Moddable** : 5 thèmes intégrés (Verre, Pomme, Émeraude, OLED, Nocturne), éditeur de thème, mods CSS/JS rechargés à chaud.
- **Profils** sans mot de passe (« Qui écoute ? ») ; administration protégée par un PIN.

## Le Salon et l'enceinte

L'enceinte du salon, une **Hisense Party Rocket 160**, n'accepte qu'une source à la fois : en Bluetooth ou par câble AUX, sans Wi-Fi ni Cast.
Eundem s'organise donc autour d'**un seul appareil branché** et de **tous les autres en télécommande** :

```
 Téléphones / PC ──┐                        ┌── PC du salon (Mode Enceinte) ──Bluetooth/AUX──▶ Hisense
   (ajoutent,      ├──▶ serveur Eundem ─────┤
   votent, réagis- │    (file commune)      └── ou JBL Link Music (Chromecast, pilotée par le serveur)
   sent)         ──┘
```

1. Sur le PC branché à l'enceinte, active **Mode Enceinte** (Réglages ou sélecteur « Écouter sur »). Si possible, coche aussi « Lancer Eundem au démarrage de Windows » et « Activer le Mode Enceinte au démarrage ».
2. Sur les autres appareils, passe en contexte **Salon** : chaque « Lire » ajoute à la file sans couper le morceau en cours.
3. Pour un hôte toujours allumé sans PC, utilise l'agent sans écran (`apps/speaker-agent`) sur un Raspberry Pi branché en jack, ou bien un dongle Bluetooth.

> **Conseil** : le câble AUX est plus fiable que le Bluetooth pour un hôte fixe (pas de latence, pas d'appairage à refaire).

## Installation

### Serveur (Proxmox)

Le serveur tourne dans un conteneur LXC Debian 13 (Node 24). La musique vient du NAS, montée en CIFS.

```bash
# Sur l'hôte Proxmox (une fois) : conteneur, montage du NAS, Node 24, service, redirection du port 4747, eundem.lab
bash deploy/proxmox/provision.sh

# Depuis le PC de dev : construit et déploie le serveur + l'interface web (+ l'installeur Windows pour les mises à jour)
bash deploy/proxmox/deploy.sh --with-installer
```

L'interface web est alors sur **http://192.168.1.67:4747**. Les variables sont décrites en tête des scripts et dans `/etc/eundem/eundem.env`.

### Ajouter de la musique

- dépose tes fichiers dans `\\192.168.1.67\kinam\Musique` (Explorateur Windows) : le serveur les indexe tout seul (scan toutes les 10 minutes, ou « Analyser maintenant ») ;
- ou glisse-les directement dans la fenêtre d'Eundem : ils sont envoyés et rangés en `Artiste/Album/NN Titre`.

Formats pris en charge : MP3, FLAC, M4A/AAC, OGG/Opus, WAV, AIFF. Pochettes intégrées ou `cover.jpg`, paroles intégrées ou `.lrc` du même nom.

### Appli Windows

Télécharge `Eundem-Setup-x.y.z.exe` sur la page web du serveur (ou dans les releases GitHub), installe-la, puis indique l'adresse du serveur au premier lancement.
Les mises à jour suivantes sont proposées automatiquement depuis le serveur.

> L'installeur n'est pas signé : Windows SmartScreen peut afficher « Windows a protégé votre ordinateur ». Clique sur « Informations complémentaires », puis « Exécuter quand même ».

## Modding

Les thèmes et les mods vivent dans `%APPDATA%\Eundem\mods\<id>\` (Réglages › Mods › « Ouvrir le dossier ») et sont rechargés à chaud.

- **Thème** : un `manifest.json` (`kind: "theme"`) avec des variables `--eu-*`, plus un CSS facultatif ; ou un thème créé dans l'éditeur, puis exporté.
- **Mod** : du CSS et/ou un script qui reçoit l'API `EundemModAPI` : événements de lecture, analyseur audio, éléments de barre latérale, toasts…

Tout est expliqué dans **[docs/MODDING.md](docs/MODDING.md)**, avec des exemples dans [`mods-examples/`](mods-examples/).

## Architecture

```
Eundem/
├── packages/shared/     types, protocole WebSocket et contrat REST partagés
├── apps/server/         Node 24 · Fastify · SQLite (FTS5) · music-metadata · sharp · Chromecast (CASTV2 maison)
├── apps/desktop/        Electron + React 19 (le même rendu sert la version web)
├── apps/speaker-agent/  lecteur sans écran (mpv) pour Raspberry Pi
├── deploy/              provisionnement Proxmox et déploiement
└── docs/                ARCHITECTURE.md · DESIGN.md · MODDING.md
```

- **Le serveur est la source de vérité** de la bibliothèque et du Salon. Les clients suivent l'état complet en WebSocket et envoient des commandes, validées selon les permissions.
- **Une seule sortie joue le Salon** à un instant donné. Elle reçoit un « état désiré » idempotent et lit le flux HTTP du serveur.
- Détails : [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (technique) et [docs/DESIGN.md](docs/DESIGN.md) (spec visuelle et interactions).

## Développement

Prérequis : Node 24, ffmpeg (pour la bibliothèque de démo et les tests).

```bash
npm install
npm run demo:library                 # génère .demo/library (musique 100 % synthétique)
npm run dev:server                   # serveur sur http://localhost:4747 (voir apps/server/.env)
node scripts/demo/seed.mjs           # profils, playlists et Salon de démonstration
npm run dev -w @eundem/desktop       # appli Electron avec rechargement à chaud
npm run dev:web -w @eundem/desktop   # version web sur http://localhost:5174

npm test                             # tests (serveur, coque, agent)
npm run typecheck
npm run dist:win                     # installeur Windows (apps/desktop/release/)
```

---

<sub>Projet personnel. La musique diffusée est celle que tu possèdes et poses toi-même sur ton serveur.</sub>
