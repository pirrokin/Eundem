# Architecture d'Eundem

> *Eundem* (latin : « le même ») — tout le monde écoute la même chose, au même endroit.

Eundem est une application de streaming audio **familiale et locale** : un serveur maison indexe les fichiers audio
posés sur le NAS et les diffuse ; une application Windows (et sa version web pour les téléphones) permet d'écouter
chacun de son côté **ou** de piloter ensemble **le Salon**, une file d'attente commune jouée par une seule enceinte.

## 1. Vue d'ensemble

```
                         Réseau local 192.168.1.0/24 (Freebox)
 ┌──────────────────────┐   HTTP + WebSocket    ┌─────────────────────────────────────────────┐
 │ PC Windows « hôte »  │◀─────────────────────▶│ Proxmox « fable » 192.168.1.67               │
 │ Eundem, Mode Enceinte│                       │  DNAT :4747 ─▶ CT 110 « eundem » 10.10.10.50 │
 │   │ Bluetooth / AUX  │                       │     Node 24 · Fastify · SQLite · Cast        │
 │   ▼                  │                       │     /srv/musique ◀─ bind ─ /mnt/eundem-musique│
 │ Hisense Party Rocket │                       │                     (CIFS //10.10.10.40/kinam/Musique)
 └──────────────────────┘                       │  VM 104 NAS OpenMediaVault 10.10.10.40       │
 ┌──────────────────────┐                       └───────────────┬─────────────────────────────┘
 │ Autres PC (Eundem)   │◀── pilotent le Salon ──┐               │ CASTV2 (TLS 8009) + flux HTTP
 │ Téléphones (web)     │◀── (même file) ────────┘               ▼
 └──────────────────────┘                          JBL Link Music « Enceinte Bureau » 192.168.1.12
```

- **Source de vérité unique : le serveur.** Il détient la bibliothèque, les playlists, les profils et l'état du Salon.
- **Une seule sortie joue le Salon** : un appareil Eundem en *Mode Enceinte* (PC branché à la Hisense — cas principal),
  l'*agent enceinte* sans écran (mpv, pour un serveur/Raspberry Pi branché à l'enceinte), ou une enceinte **Chromecast**
  pilotée directement par le serveur (la JBL du bureau). Tous les autres appareils sont des télécommandes.
- **Deux contextes de lecture dans l'appli** : *Écoute perso* (file locale privée, son sur ce PC/casque) et *Salon*
  (file commune). En Salon, l'action par défaut est **ajouter à la file** : on ne coupe jamais le morceau des autres par
  accident (« Lire maintenant » demande confirmation et peut être réservé aux admins).

## 2. Monorepo

```
Eundem/
├── packages/shared/        @eundem/shared — types de domaine, protocole WS, contrat REST, thèmes, mods, utilitaires
├── apps/server/            @eundem/server — Node 24, Fastify 5, node:sqlite (FTS5), music-metadata, sharp
│   └── src/
│       ├── index.ts, config.ts, context.ts, bus.ts, errors.ts, db/   (socle, orchestrateur)
│       ├── library/  routes/                                          (module « library »)
│       └── session/  outputs/  ws/                                    (module « session »)
├── apps/desktop/           @eundem/desktop — Electron 45 + electron-vite 6 + React 19 ; builder NSIS
│   └── src/ main/ preload/ shared/bridge.ts renderer/
├── apps/speaker-agent/     @eundem/speaker-agent — lecteur sans écran (mpv) qui devient sortie du Salon
├── deploy/proxmox/         scripts de provisionnement du conteneur et de déploiement
├── scripts/demo/           générateur de bibliothèque de démonstration (musique synthétique, pochettes générées)
├── mods-examples/          exemples de thèmes et de mods
└── docs/                   ARCHITECTURE.md, DESIGN.md, MODDING.md, API.md, screenshots/
```

Conventions générales :
- TypeScript strict partout, ESM, `import type` pour les imports de types (verbatimModuleSyntax).
- **Interface en français** (libellés, erreurs, événements). Code, identifiants et commentaires techniques : anglais ou français, sobres.
- `@eundem/shared` est consommé **en source** (pas de build) : il doit rester sans dépendance et sans API Node/DOM.
- Aucun secret dans le dépôt (pas d'IP+mot de passe, pas de jeton).
- Tests : `vitest` (serveur, agent). Vérification de types : `npm run typecheck`.
- Ne jamais lancer `npm install` dans un sous-agent : les dépendances sont gérées par l'orchestrateur.

## 3. Serveur — module « library »

Fichiers : `src/library/**`, `src/routes/**` (sauf session/devices/ws), `src/db/migrations/002_library.ts`.
Point d'entrée imposé : `src/library/index.ts` (signatures à respecter, voir `src/context.ts`).

### 3.1 Données (migration 002)
Tables indicatives (libre d'affiner) :
- `zones(id, name, path UNIQUE, enabled, is_upload_target, organize_uploads, access_hint, last_scan_at, last_scan_error, created_at)`
- `covers(id PK = hash du contenu, path, mime, width, height, colors_json)` — fichiers dans `<dataDir>/covers/`.
- `artists(id, name, sort_key)` · `albums(id, title, sort_key, artist_id, artist_name, year, genre, cover_id, is_compilation, added_at)`
- `tracks(id, zone_id, rel_path, size, mtime, fingerprint, title, sort_key, artist, artist_id, album_artist, album_id, track_no, disc_no, year, genre, duration_ms, codec, bitrate, sample_rate, cover_id, has_lyrics, lyrics_path, added_at, play_count, last_played_at, UNIQUE(zone_id, rel_path))`
- `tracks_fts` (FTS5, `tokenize='unicode61 remove_diacritics 2'`) sur titre/artiste/album/album artist/genre, tenu à jour.
- `playlists(id, name, description, owner_id, is_collaborative, created_at, updated_at)` · `playlist_entries(id, playlist_id, position, track_id, added_by, added_at)`
- `favorites(profile_id, track_id, created_at, PK(profile_id, track_id))` · `plays(id, profile_id, track_id, source, context_json, played_at)`
- Identifiants déterministes : `base64url(sha1(entrée)).slice(0, 16)` (piste = zone + chemin relatif à la 1re découverte ;
  album = clé normalisée artiste d'album + titre ; artiste = nom normalisé de l'artiste principal).

### 3.2 Scanner
- Parcours récursif de chaque zone active ; extensions `.mp3 .flac .m4a .aac .ogg .oga .opus .wav .aif .aiff .wma`.
  Ignorer fichiers/dossiers cachés (`.` initial), `@eaDir`, `#recycle`, `.recycle`, `$RECYCLE.BIN`, `System Volume Information`, `.eundem-tmp`.
- **Incrémental** : (taille, mtime) inchangés → rien. Nouveau/modifié → `music-metadata` `parseFile(…, { duration: true })`
  (4 en parallèle), écritures groupées en transactions.
- **Relink** : empreinte rapide `sha1(taille + 64 Kio de début + 64 Kio de fin)`. Un fichier « nouveau » dont l'empreinte
  correspond à une piste disparue reprend son id (playlists, favoris, historique conservés).
- Disparus : supprimés en fin de scan (+ `bus.emit('tracks.removed')`), albums/artistes orphelins nettoyés.
- Tags manquants : déduire de l'arborescence `Artiste/Album/NN - Titre.ext` ; replis « Artiste inconnu », « Album inconnu ».
  Compilation (tag `compilation` ou artistes multiples sans album artist) → album artist « Artistes multiples ».
  Artiste principal = partie avant ` feat. | ft. | featuring | & | , | ; | / `.
- Pochettes : image embarquée sinon `cover|folder|front|album.(jpg|jpeg|png|webp)` du dossier. Stockage dédoublonné par hash.
  **Couleurs** (`CoverColors`) calculées au scan avec sharp (64×64, k-means k=5) : dominant, vibrant, muted, dark (luminance ≤ 0,18),
  light (≥ 0,85), isDark.
- Paroles : `.lrc` de même nom (insensible à la casse) ou tags embarqués (USLT/SYLT via `common.lyrics`). Parseur LRC :
  plusieurs horodatages par ligne, `[offset:±ms]`, balises de métadonnées ignorées.
- Scan au démarrage, puis toutes les `scanIntervalMinutes` (défaut 10 ; inotify ne voit pas les écritures faites via SMB sur
  un montage CIFS, d'où le scan périodique), après chaque envoi, et sur demande. Progression : `bus.emit('scan.progress')`
  (≤ 4 fois/s), fin : `bus.emit('library.changed', { reason: 'scan', stats })`.
- Au premier démarrage sans zone : créer celles de `config.bootstrapZones`.
- **Garde-fou NAS démonté** (un montage CIFS absent ressemble à un dossier vide) :
  - fichier témoin caché `.eundem-zone` (jeton aléatoire, aussi gardé dans `kv['library.zoneMarkers']`), jamais écrit dans
    un dossier vide ; zone avec pistes dont le témoin manque → statut `missing`, envois refusés (503), aucun nettoyage ;
  - plafond : si plus de 20 pistes **et** plus de 50 % d'une zone disparaissent, rien n'est supprimé (explication dans
    `lastScanError`) sauf scan demandé explicitement par un admin (`POST /api/zones/:id/scan`, `POST /api/library/scan`) ;
  - seules `ENOENT`/`ENOTDIR` signifient « absent » : une erreur d'E/S passagère protège le fichier ; l'index est lu avant le
    parcours et seules les pistes antérieures au début du scan peuvent être supprimées (pas de course avec un envoi) ;
  - sortie de l'état `missing` : un admin réenregistre le chemin de la zone (réécrit le témoin).

### 3.3 Zones de stockage
- CRUD admin. Validation : chemin absolu, dossier existant et lisible, pas d'imbrication avec une autre zone.
- Statut : `ok | missing | unreadable | scanning | disabled` ; espace libre/total via `fs.statfs`. Une zone indisponible
  (NAS éteint) ne supprime **pas** ses pistes : on garde l'index et on réessaie au prochain scan.
- `accessHint` : texte libre affiché aux utilisateurs (ex. `\\192.168.1.67\kinam\Musique`).
- Explorateur `GET /api/fs/browse` limité à `config.browseRoots` + chemins des zones (admin).

### 3.4 Envois (upload)
- `POST /api/upload` multipart : écrire en flux dans `<zone>/.eundem-tmp/`, lire les tags, empreinte → doublon ? sinon déplacer
  vers `Artiste/Album/NN Titre.ext` (si `organizeUploads`, noms assainis pour Windows/SMB) ou `Envois/AAAA-MM/<nom>`,
  indexer immédiatement, répondre `UploadResult[]`. Refuser ce qui n'est pas de l'audio lisible. `uploadsRequireAdmin` respecté.

### 3.5 Routes REST
Toutes celles de `packages/shared/src/api.ts` sauf `/api/session*`, `/api/devices*`. Détails :
- Validation manuelle légère des corps/requêtes ; erreurs via `EundemError` (`src/errors.ts`), messages en français.
- `favorite` des pistes calculé pour le profil de la requête (`X-Eundem-Profile`).
- **Flux** `GET /api/tracks/:id/stream` : `Range` (206), `HEAD`, `Accept-Ranges: bytes`, `Content-Type` correct,
  `Access-Control-Allow-Origin: *` (lecture Web Audio cross-origin depuis l'appli et l'enceinte Cast), aucune auth.
- **Pochettes** `GET /api/covers/:id?size=96|300|600|1200` : redimensionnement sharp à la demande, cache disque, WebP (JPEG si
  le client n'accepte pas WebP — l'enceinte Cast), `Cache-Control: public, max-age=31536000, immutable`, CORS `*`.
- `GET /api/home` : voir `HomeFeed`. `GET /api/search` : FTS5 (jetons → `"jeton"*` reliés par AND) + albums/artistes/playlists par `LIKE` normalisé.
- Profils : `POST /api/setup` seulement si aucun profil (crée l'admin, fixe le PIN, renvoie un jeton admin). Couleur auto
  depuis une palette si absente. Admin : jetons aléatoires 32 octets, stockés hachés (sha256) avec expiration 30 jours dans
  `kv` ; PIN haché scrypt+sel ; `unlock` limité à 5 tentatives/minute/IP.
- `GET /api/info` : `needsSetup`, `adminPinSet`, `accessHints` (zones), `desktop.latestVersion` lu dans `updatesDir/latest.yml`
  (`version:` et `path:`), `downloadUrl` = `/updates/<path>`.
- Réglages serveur dans `kv['server.settings']` (défauts : `serverName` « Eundem », `publicUrl` = `config.publicUrl`,
  `scanIntervalMinutes` 10, `uploadsRequireAdmin` false, `maxUploadMb` 1024).
- `registerWebRoutes` : sert `config.webDir` sur `/` (repli `index.html` pour tout chemin hors `/api` et `/updates`)
  et `config.updatesDir` sur `/updates/` (types MIME `.yml`, `.exe`, `.blockmap`).

### 3.6 Implémente aussi
`LibraryService` (`pickAutoplay` : même artiste/genre/décennie que les graines, jamais exclus, compléter au hasard),
`ProfileService`, `AuthService` (cf. `src/context.ts`).

## 4. Serveur — module « session »

Fichiers : `src/session/**`, `src/outputs/**`, `src/ws/**`, `src/db/migrations/003_session.ts`.
Point d'entrée imposé : `src/session/index.ts`.

### 4.1 Moteur du Salon (logique pure, testable sans réseau)
État : `current`, `queue` (à venir), `history` (≤ 50, récent d'abord), état de lecture **désiré** (`playing`, ancre de position
`positionMs`@`at`, `seekSeq`, volume, muet), `outputId`, réglages, votes. Chaque changement incrémente `version` et `seq`.

Règles (les permissions sont celles de `SessionSettings.permissions` ; un acteur est admin s'il a présenté un jeton admin valide) :
- **enqueue** (`enqueue`) : crée des entrées `origin: 'user'`, `addedBy` = profil de l'acteur.
  - `last` : sans file équitable → avant la première entrée `autoplay` (les entrées de lecture automatique restent toujours en
    fin de file). Avec file équitable → insertion **tour par tour** : le *tour* d'une entrée = son rang parmi les entrées du même
    contributeur (le morceau en cours compte comme le premier tour de celui qui l'a ajouté). Une nouvelle entrée de X au tour k
    s'insère juste après la dernière entrée utilisateur de tour ≤ k (en tête de file s'il n'y en a pas).
  - `next` : en tête de file, le lot gardant son ordre.
  - Si rien ne joue (`current === null`), la première entrée devient `current` et la lecture démarre.
- **playNow** (`playNow`) : `trackIds.slice(startIndex)` ; la 1re devient `current` (l'ancienne passe dans l'historique),
  les suivantes en tête de file.
- **next** (`playback`) : si `voteSkip.enabled` et acteur non admin → refus (`forbidden`, « Le vote pour passer est activé : vote ! »).
  `current` → historique ; l'entrée suivante devient `current`. File vide : `repeat: 'all'` → reconstruire la file depuis
  l'historique (ordre de lecture) ; sinon `autoplay` → `library.pickAutoplay({ seedTrackIds: 5 derniers, excludeIds: 50 derniers + file, count: 3 })`
  ajoutées en `origin: 'autoplay'`, `addedBy: null` ; sinon arrêt (`current: null`, statut `idle`).
- **previous** (`playback`) : position > 3 s → retour au début (`seekSeq++`) ; sinon le dernier de l'historique redevient
  `current` et l'ancien `current` repasse en tête de file ; historique vide → retour au début.
- **fin naturelle** (`output.ended` de l'entrée courante) : comme `next` sans permission ; `repeat: 'one'` → rejouer.
  Si `startedNext` correspond à la tête de file, avancer sans recharger.
- **Écoutes** : à la fin naturelle, ou à un passage après ≥ 50 % ou ≥ 4 min → `library.recordPlay({ profileId: entry.addedBy?.id ?? null, source: 'session' })`.
- **seek** (`playback`) borné à [0, durée], `seekSeq++`. **play/pause/toggle** (`playback`) : `play` sans `current` démarre la
  tête de file (ou la lecture automatique si la file est vide et l'option active).
- **remove** (`remove`) / **move** (`reorder`) : `'own'` = seulement ses propres entrées (celles de la lecture automatique sont
  à tout le monde). L'entrée courante ne se retire pas (utiliser `next`). **clear** (`clear`) vide la file, garde `current`.
- **jump** (`playNow`) : l'entrée choisie devient `current`, celles d'avant restent en file. **shuffleQueue** (`reorder` = `everyone`
  ou admin) : Fisher-Yates sur les entrées utilisateur, l'autoplay reste en fin.
- **settings** : repeat/autoplay/fairQueue/crossfadeMs → permission `playback` ; `permissions` et `voteSkip` → admin.
- **output** (`output`) : transfert façon Spotify Connect — l'ancienne sortie est libérée (pause), la nouvelle reçoit l'état
  courant et reprend à la même position. `null` = plus de sortie (pause).
- **voteSkip** : profil requis ; `skipVotesNeeded = max(1, ceil(threshold × profils distincts connectés))` ; atteint → `next`
  (événement « passé par vote »). Votes remis à zéro à chaque changement de morceau.
- Pistes retirées de la bibliothèque (`bus 'tracks.removed'`) → retirées de la file (et `current` passé s'il est concerné).
- **Persistance** : état (file, courant, position, réglages, sortie) dans `kv['session.state']` (anti-rebond 1 s + à l'arrêt) ;
  au redémarrage, reprise **en pause** à la même position.
- **Événements** (`SessionEvent`, 100 derniers en mémoire) en français neutre, ex. « Léa a ajouté « Titre » », « Léa a ajouté 3 titres »,
  « Léa a mis « Titre » juste après », « Léa a retiré « Titre » », « Léa a passé « Titre » », « « Titre » passé par vote (3/4) »,
  « Léa a mis en pause », « Léa a relancé la lecture », « Léa a basculé la lecture sur « JBL Link Music » »,
  « L'enceinte « Hisense (PC du salon) » est déconnectée », « … est de retour », « Léa a rejoint le Salon », « Léa a quitté le Salon »,
  « Léa vote pour passer (2/3) », « Léa a activé la file équitable ». Acteur inconnu → « Quelqu'un ».
- **Réactions** : `react` → diffusion `reaction` + événement ; 1 réaction / 1,5 s / connexion ; emoji ≤ 8 caractères sans espace.
- **Erreurs de sortie** : `output.status` en `error` avec `errorKind: 'track'` (ou absent) → le morceau est passé après un court
  délai, pause après 3 morceaux illisibles d'affilée ; `errorKind: 'output'` (enceinte déconnectée `sink-lost`, lecteur absent)
  → le Salon se met en pause **sans rien passer**.
- **Limites** : file à venir ≤ 2000 entrées ; `repeat: 'all'` reboucle sur les morceaux de la boucle en cours (copies conservées,
  pas seulement les 50 derniers de l'historique).
- **Présence** : chaque connexion annonce son contexte (`hello.context`, puis message `context`) ; « à l'écoute dans le Salon »
  et le seuil du vote ne comptent que les profils distincts en contexte `salon`, hors sortie active.

### 4.2 Passerelle WebSocket (`/api/ws`)
- Implémente `packages/shared/src/protocol.ts` : `hello` → `welcome` ; `ping` → `pong` ; `cmd` → `ack` ; diffusion `session`
  à chaque changement (+ toutes les 15 s en lecture) ; relais des événements du bus (`library.changed`, `scan`, `playlists.changed`,
  `favorites.changed`, `profiles.changed`) ; `listeners` = connexions identifiées (profil, appareil, plateforme, `isOutput`).
- Messages invalides → `error` (sans couper la connexion). Fermeture → retrait des auditeurs (+ événement « a quitté » si c'était
  sa dernière connexion), et si c'était la sortie active : `outputState: 'offline'`, lecture en pause, événement. Retour de la
  même sortie (même `deviceId`) dans les 60 s → reprise automatique si elle jouait.
- `POST /api/session/command`, `GET /api/session`, `GET /api/session/events` (REST de repli) ; acteur = `auth.actorFrom(req)`.
- **Origines** (`src/ws/origin.ts`, sans mot de passe sur le LAN) : acceptées = sans en-tête Origin (appli installée en
  `fetch`, agent, scripts), `file://` (WebSocket de l'appli installée), même hôte (version web servie par le serveur ou via
  Caddy), localhost (dev), `publicUrl` et `EUNDEM_ALLOWED_ORIGINS`. Le CORS suit cette liste (flux et pochettes : `*`) et un
  garde refuse toute écriture (méthodes autres que GET/HEAD/OPTIONS) venue d'une autre origine, même sans préflight.

### 4.3 Sorties
Abstraction commune : le moteur publie un **état désiré** (`OutputSyncMessage` sans le `t`) ; chaque pilote le réconcilie et
remonte statut / fin / erreur.
- **client** et **agent** : connexions WS ayant envoyé `output.register` ; id `client:<deviceId>` / `agent:<deviceId>` (stable).
  Le serveur leur envoie `output.sync` (URL **relative**, résolue par la sortie contre l'adresse du serveur) et applique leurs
  `output.status` / `output.ended` (ignorer les rapports dont `seq`/`entryId` sont périmés).
- **cast** (Chromecast, ex. JBL Link Music) — pilote côté serveur, sans dépendance externe :
  - CASTV2 : TLS vers `host:8009` (certificat auto-signé accepté), trames = longueur 4 octets big-endian + protobuf `CastMessage`
    (champs 1 protocol_version=0, 2 source_id, 3 destination_id, 4 namespace, 5 payload_type=0, 6 payload_utf8) — encodeur/décodeur
    protobuf minimal maison. Espaces de noms `tp.connection` (CONNECT/CLOSE), `tp.heartbeat` (PING/PONG toutes les 5 s),
    `receiver` (LAUNCH `CC1AD845` = Default Media Receiver, GET_STATUS, SET_VOLUME, STOP), `media` (LOAD avec
    `MusicTrackMediaMetadata` titre/artiste/album/image, PLAY, PAUSE, SEEK, STOP, GET_STATUS).
  - URL de flux/pochette absolues construites sur `ServerSettings.publicUrl` (ex. `http://192.168.1.67:4747`).
  - `IDLE` + `idleReason: FINISHED` → fin naturelle ; `ERROR` → erreur ; une autre appli lancée sur l'enceinte → `outputState: 'busy'`,
    Salon en pause. Reconnexion avec backoff ; hors ligne après 3 échecs.
  - Découverte : enceintes connues dans `kv['outputs.cast']` ; ajout manuel par IP ; `POST /api/devices/scan` = balayage TCP du
    port 8009 sur les /24 des interfaces locales **et** de `publicUrl` (le conteneur est derrière un NAT : le LAN 192.168.1.0/24
    n'est pas « local »), 64 connexions en parallèle, 400 ms de délai, identification via `http://ip:8008/setup/eureka_info?params=name,device_info`
    (`name`, `ssdp_udn`, `device_info.model_name`) ; fusion des `devices.report` envoyés par les clients (mDNS) — seulement
    avec l'identifiant Cast de 32 chiffres hexadécimaux, 32 enceintes au plus, le nom choisi par l'utilisateur n'est jamais écrasé.
- `GET/POST/DELETE /api/devices*` selon le contrat.

### 4.4 Tests attendus
Moteur (insertion équitable, permissions, next/previous/repeat/autoplay, votes, persistance), encodage/décodage CASTV2
(avec un faux appareil TLS local), passerelle WS (hello/welcome, cmd/ack, sortie client qui enchaîne).

## 5. Appli Windows — processus principal et preload

Fichiers : `apps/desktop/src/main/**`, `apps/desktop/src/preload/**`, `apps/desktop/build/**`, `apps/desktop/resources/**`,
`electron-builder.yml`, script de génération d'icônes. Contrat : `apps/desktop/src/shared/bridge.ts`.
- Fenêtre sans bordure (`frame: false`), 1280×800 par défaut, min 960×600, fond opaque sombre, `show` à `ready-to-show`,
  bornes/maximisation mémorisées ; `webPreferences` : preload CJS, `sandbox: true`, `contextIsolation: true`,
  `nodeIntegration: false`, **`backgroundThrottling: false`** (le Mode Enceinte doit rester réactif fenêtre réduite).
- Instance unique (une 2e ouverture ramène la fenêtre). Liens externes → navigateur. Navigation hors appli interdite.
- Zone de notification : Afficher, Lecture/Pause, Suivant, Précédent, ☐ Mode Enceinte, Quitter. Option « fermer = réduire ».
- Boutons de miniature de la barre des tâches (précédent / lecture-pause / suivant) + titre de fenêtre « Titre — Artiste ».
- Touches multimédia : `HardwareMediaKeyHandling` de Chromium reste actif (contrôles média Windows / SMTC) ; en plus,
  `globalShortcut` (MediaPlayPause/NextTrack/PreviousTrack/Stop) relayé au renderer (`media.onCommand`), seulement tant
  qu'Eundem a quelque chose à piloter.
- Mode Enceinte : le renderer annonce son état (`bridge.speaker.setState`) ; la zone de notification affiche une case
  « Mode Enceinte » (`speaker.onToggleRequest`) et quitter l'hôte demande confirmation (« Quitter coupera la musique du Salon »).
- Réglages JSON atomiques dans `userData/settings.json`.
- Mods : dossier `userData/mods` (créé au besoin, exemples de `mods-examples/` copiés au 1er lancement, désactivés),
  surveillance récursive (anti-rebond 250 ms), validation des manifestes (`MOD_ID_PATTERN`), lecture CSS/JS/aperçu,
  activation mémorisée (`mods.enabled`), `saveTheme`, installation depuis un dossier ou un `.zip` (Expand-Archive PowerShell),
  suppression vers la corbeille.
- Mises à jour : `electron-updater`, fournisseur `generic` réglé à l'exécution sur `<serveur>/updates/` (adresses du
  réseau local ou Tailscale uniquement), sans téléchargement automatique, avec confirmations natives avant de télécharger et
  avant d'installer, jamais d'installation à la fermeture. Actif seulement si `app.isPackaged`.
- Découverte Chromecast : `bonjour-service` (`_googlecast._tcp`) → `discovery.onCastDevices`.
- `setKeepAwake` : `powerSaveBlocker` (`prevent-app-suspension`). `setOpenAtLogin` : démarrage avec `--hidden` (fenêtre cachée).
- Visite pour captures : `--screenshot-tour [--screenshot-dir=…] [--server=…]` → fenêtre 1440×900, `screenshots.capture`
  écrit des PNG (`webContents.capturePage`), `finish` quitte.
- Icônes : logo SVG maison → `build/icon.ico` (16→256), `build/icon.png` (512), icônes de zone de notification et de miniature
  (PNG) dans `resources/`. Installeur NSIS français, par utilisateur, raccourcis bureau + menu Démarrer.

## 6. Appli — renderer (React)

Fichiers : `apps/desktop/src/renderer/**`. Le même code tourne dans Electron **et** en version web servie par le serveur
(`window.eundem` absent → pas de contrôles de fenêtre, pas de mods JS, réglages en `localStorage`, serveur = même origine).
Spécification visuelle et interactions : **docs/DESIGN.md** (fait foi pour l'apparence et la microcopie).

Organisation : `src/app` (racine, routes, fournisseurs) · `src/lib` (api, ws, horloge, plateforme, stockage, formatage) ·
`src/state` (stores zustand) · `src/audio` (moteur) · `src/theme` · `src/mods` · `src/components` · `src/layout` ·
`src/views` · `src/styles` (CSS global, classes `eu-*`, variables `--eu-*`, états en `data-*`, **aucune classe utilitaire**).

Points d'architecture :
- **Connexion** : adresse du serveur (défaut `http://192.168.1.67:4747` sur desktop, même origine en web), `deviceId` stable
  généré une fois, client WS avec reconnexion, horloge synchronisée (ping/pong), données REST via TanStack Query
  invalidées par les messages WS (`library.changed`, `playlists.changed`…).
- **Profils** : écran « Qui écoute ? » ; le profil admin avec PIN obtient un jeton (`/api/admin/unlock`) gardé localement.
- **Contexte de lecture** (`local` | `salon`) toujours visible ; les commandes de transport passent par une API unique qui
  route vers le moteur local ou vers les commandes du Salon.
- **Moteur audio local** : deux `<audio crossOrigin="anonymous">` (préchargement du suivant, fondu enchaîné optionnel),
  graphe Web Audio (gain + analyseur exposé aux mods), `navigator.mediaSession`, file locale (lire ensuite / en dernier,
  aléatoire, répétition), historique envoyé au serveur (`POST /api/plays` à ≥ 50 % ou 4 min).
- **Mode Enceinte** : instance séparée du moteur ; `output.register` ; applique `output.sync` (charger / seek si `seekSeq` change /
  lecture-pause / volume / préchargement de `next`), renvoie `output.status` (changement + toutes les 2 s) et `output.ended` ;
  `setKeepAwake(true)` ; option « activer au démarrage » ; pendant qu'il est actif l'écoute perso de ce PC est désactivée.
- **Sorties** : sélecteur façon Spotify Connect (« Ce PC — écoute perso », sorties du Salon : clients, agent, Cast) ;
  relais des enceintes Cast découvertes (`devices.report`).
- **Thèmes** : 5 thèmes intégrés + thèmes des mods ; application = variables CSS sur `:root` + `data-*` ; couleurs de la
  pochette en cours exposées (`--eu-art-*`).
- **Mods** : CSS injecté (`<style data-eu-mod>`), scripts chargés en module `blob:` et appelés avec `EundemModAPI`,
  désactivation propre, confirmation avant d'activer un script.
- **Envois** : glisser-déposer de fichiers n'importe où → panneau d'envoi avec progression (XHR) vers la zone choisie.
- **Web mobile** (< 720 px) : barre d'onglets en bas, mini-lecteur, contexte Salon par défaut (le téléphone est une télécommande),
  écoute locale possible, Mode Enceinte web possible (expérimental).

## 7. Agent enceinte (sans écran)

`apps/speaker-agent` : `eundem-speaker --server http://192.168.1.67:4747 --name "Raspberry du salon"`.
Client WS (`hello` `app: 'agent'`, `output.register`), lecture via **mpv** en IPC JSON (`--idle --no-video --input-ipc-server`,
socket Unix ou tube nommé Windows), réconciliation de `output.sync`, rapports `output.status`/`output.ended`, reconnexion,
journalisation sobre, unité systemd d'exemple. Couvre le cas « serveur ou Raspberry Pi branché à l'enceinte » (dongle
Bluetooth ou câble jack).

## 8. Déploiement (homelab Proxmox)

- Conteneur LXC **110 « eundem »** (Debian 13, non privilégié, 2 vCPU, 1 Gio RAM, disque 8 Gio sur `vm-data`), sur `vmbr1`
  en **10.10.10.50** (passerelle 10.10.10.2), comme les autres VM du homelab.
- Musique : `//10.10.10.40/kinam/Musique` monté sur l'hôte en CIFS (`/mnt/eundem-musique`, uid/gid mappés sur l'utilisateur
  `eundem` du conteneur) puis monté dans le conteneur en `/srv/musique` (zone « Musique », indication
  `\\192.168.1.67\kinam\Musique`).
- Service systemd `eundem` (utilisateur dédié), Node 24 (archive officielle), données dans `/var/lib/eundem`.
- Accès : DNAT `192.168.1.67:4747 → 10.10.10.50:4747` (même mécanique que le SMB du NAS) ; nom `eundem.lab` via Caddy et
  dnsmasq (utile via Tailscale ; sur le LAN la Freebox ne résout pas `.lab`, l'appli utilise donc l'IP).
- `deploy/proxmox/` : `provision.sh` (sur l'hôte, idempotent), `deploy.sh` (depuis le PC de dev : build, envoi, redémarrage,
  publication de l'installeur Windows dans `/var/lib/eundem/updates` pour les mises à jour automatiques).
