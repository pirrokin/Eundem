# Eundem : guide de modding

Eundem se personnalise sans toucher au code de l'appli : **thèmes** (couleurs, fond, disposition), **CSS** et, dans
l'appli Windows, **scripts** qui reçoivent une petite API. Ce guide décrit le format des mods, la surface stylable
garantie et l'API des scripts. Des exemples complets sont dans [`mods-examples/`](../mods-examples/).

Référence de la surface stylable : [`docs/DESIGN.md` §11](DESIGN.md#11-surface-de-modding) (fait foi). Types :
[`packages/shared/src/mods.ts`](../packages/shared/src/mods.ts) et [`packages/shared/src/theme.ts`](../packages/shared/src/theme.ts).

---

## 1. Trois niveaux de personnalisation

| Niveau | Où | Pour qui |
|---|---|---|
| **Éditeur de thème** | Réglages › Apparence › Ouvrir l'éditeur | Tout le monde : accent, fond, verre, rayons, police, densité, disposition, aperçu en direct. « Enregistrer » en fait un thème (un mod de type thème sur Windows), « Exporter » produit un fichier `.json`. |
| **CSS perso** (web) | Réglages › Mods, dans le navigateur | Une feuille CSS appliquée sur cet appareil seulement. Pas de script. |
| **Mods** (Windows) | `%APPDATA%\Eundem\mods\<id>\` | Thèmes, CSS et scripts, installables, partageables, rechargés à chaud. |

## 2. Le dossier d'un mod

```
%APPDATA%\Eundem\mods\
└── halo-reactif\          ← un dossier par mod (son nom est libre, l'id vient du manifeste)
    ├── manifest.json      ← obligatoire
    ├── halo.css           ← facultatif (champ « styles »)
    ├── main.js            ← facultatif (champ « script », kind « mod » seulement)
    └── preview.svg        ← facultatif (champ « preview » : png, jpg, webp, gif ou svg)
```

- **Ouvrir le dossier** : Réglages › Mods › « Ouvrir le dossier des mods ».
- **Installer** : « Installer depuis un dossier ou un .zip… » copie le dossier (ou l'archive) au bon endroit.
- **Supprimer** : menu ⋯ de la carte du mod › « Supprimer… » (le dossier part à la corbeille).
- Tous les chemins du manifeste sont **relatifs au dossier du mod** ; impossible d'en sortir (`..` refusé).
- Un mod invalide reste listé avec son erreur (« Voir l'erreur ») mais ne peut pas être activé.

## 3. Le manifeste `manifest.json`

Type `ModManifest` (`packages/shared/src/mods.ts`) :

| Champ | Obligatoire | Description |
|---|---|---|
| `id` | oui | Identifiant stable : 2 à 48 caractères parmi `a-z`, `0-9` et `-`, sans tiret au début. Ne peut pas reprendre `verre`, `pomme`, `emeraude`, `oled`, `nocturne`. |
| `name` | oui | Nom affiché (80 caractères max). |
| `version` | oui | Texte libre, ex. `1.0.0`. |
| `kind` | oui | `"theme"` (thème, sans code) ou `"mod"` (CSS et/ou script). |
| `author`, `description` | non | Affichés sur la carte du mod (description : 500 caractères max). |
| `theme` | pour `kind: "theme"` | Un thème (voir §4), sans `id` : **l'id du thème est celui du mod**. |
| `styles` | non | Liste de fichiers `.css` (32 max), concaténés dans l'ordre. |
| `script` | non | Un fichier `.js` ou `.mjs` (module ES). Interdit pour `kind: "theme"`. |
| `preview` | non | Image d'aperçu de la carte du mod. |
| `minAppVersion` | non | Version minimale de l'appli, ex. `0.1.0`. |
| `homepage` | non | Adresse `http(s)://…`. |

Exemple minimal d'un mod CSS :

```json
{
  "id": "barre-ronde",
  "name": "Barre de lecture ronde",
  "version": "1.0.0",
  "kind": "mod",
  "styles": ["style.css"]
}
```

## 4. Thèmes

Un thème = des **options de mise en page** + des **valeurs de variables CSS** (`ThemeDefinition`,
`packages/shared/src/theme.ts`) :

```json
{
  "name": "Aurore",
  "options": {
    "colorScheme": "dark",
    "background": "gradient",
    "backgroundValue": "radial-gradient(90% 70% at 15% 0%, #12463f 0%, transparent 60%), #070b12",
    "sidebar": "full",
    "playerPosition": "bottom",
    "density": "comfortable",
    "dynamicAccent": false
  },
  "vars": { "bg": "#070b12", "accent": "#5cf2c2", "accent-contrast": "#03140e", "radius-k": "1.1" },
  "css": ":root[data-theme='aurore'] .eu-salon-edge { opacity: 1; }"
}
```

### 4.1 Options (`ThemeOptions`)

| Option | Valeurs | Effet (attribut posé sur `<html>`) |
|---|---|---|
| `colorScheme` | `dark` · `light` | `data-color-scheme` ; contrôles natifs, ombres et voiles clairs. |
| `background` | `artwork` (pochette floue) · `gradient` (dégradé) · `solid` (uni) · `image` | `data-background`. |
| `backgroundValue` | texte ou `null` | `gradient` : valeur CSS de base (`linear-gradient(…)`, `radial-gradient(…)`), sous les couleurs de la pochette ; `image` : URL (`data:`, `https:`). |
| `sidebar` | `full` · `rail` | Barre latérale complète ou icônes seules (`data-sidebar`). |
| `playerPosition` | `bottom` · `top` | Barre de lecture flottante en bas ou « écran LCD » en haut (`data-player-position`). |
| `density` | `compact` · `comfortable` | Hauteurs de lignes, marges, taille des cartes (`data-density`). |
| `dynamicAccent` | `true` · `false` | L'accent suit la couleur de la pochette en cours (`data-dynamic-accent`). |

Les réglages de l'éditeur de chaque personne s'appliquent **par-dessus** le thème choisi (couche `eu.user`).

### 4.2 Variables (`vars`)

Les clés s'écrivent **sans** le préfixe : `"accent": "#5cf2c2"` devient `--eu-accent: #5cf2c2`. Le thème est compilé en
`:root[data-theme="<id>"] { … }` dans la couche `eu.themes` ; ce que tu ne redéfinis pas reprend la valeur de
**Verre** (thème de base). Les valeurs ne peuvent contenir ni `;`, ni `{ }`, ni `< >`.

Variables utiles pour un thème (liste complète : DESIGN §11.4, valeurs des 5 thèmes : DESIGN §2.2) :

| Rôle | Variables |
|---|---|
| Fond et surfaces | `bg`, `bg-elevated` (surfaces opaques : dialogues, menus en OLED) |
| Teinte des « fills » | `tint-rgb` (ex. `255 255 255`), `fill-a1` … `fill-a4` (opacités de survol / actif / pressé) |
| Bordures | `border`, `border-strong` |
| Texte | `text-1` (titres), `text-2` (méta), `text-3` (compléments, ≥ 4,5:1), `text-4` (décoratif, désactivé) |
| Verre | `glass` (intensité 0–1 ; < 0,05 coupe tous les flous), `glass-rgb` (teinte des îlots), `overlay-rgb` (menus, toasts) |
| Accent | `accent`, `accent-text` (texte en accent, lisible sur le fond), `accent-contrast` (texte posé sur l'accent), `accent-soft` |
| Bouton principal | `btn-primary-bg`, `btn-primary-fg` |
| Salon | `salon`, `salon-contrast`, `salon-soft` (le violet du Salon : à garder distinct de l'accent et de `warning`) |
| États | `danger`, `warning`, `warning-contrast`, `success`, `focus`, `focus-halo`, `scrim` |
| Fond pochette | `art-dim` (assombrissement 0–0,8), `art-blur`, `art-tint`, `art-tint-amount` |
| Forme et texte | `radius-k` (0–1,5, multiplie tous les rayons), `font-text`, `font-display`, `display-weight`, `label-tracking` |
| Ombres | `highlight`, `shadow-1` … `shadow-4` (en OLED, une ombre « nulle » s'écrit `0 0 #0000`, jamais `none`) |

**Contraste** : le texte doit rester à 4,5:1 au moins sur le fond (3:1 pour les gros titres et icônes). Pense surtout
à `text-3`, `accent-text` et au couple `accent` / `accent-contrast`. L'éditeur affiche un avertissement en direct.

### 4.3 CSS d'un thème

Le champ `css` du thème (ou les fichiers `styles` du mod) permet d'aller plus loin. Limite tes règles au thème avec
`:root[data-theme='<id>']`, sinon elles s'appliquent à tous les thèmes tant que le mod est activé. Exemple : afficher le
décor de fond, masqué par défaut.

```css
:root[data-theme='papier'] .eu-backdrop__decor {
  display: block;
  position: absolute;
  inset: 0;
  background-image: radial-gradient(rgb(60 40 10 / 0.035) 1px, transparent 1px);
  background-size: 6px 6px;
}
```

### 4.4 Partager un thème

« Exporter » (éditeur ou menu ⋯ d'une carte de thème) produit un fichier `<id>.eundem-theme.json` au format
`ThemeDefinition`. « Importer… » accepte ce fichier ou le `manifest.json` d'un mod de type thème. Sur Windows, un thème
enregistré ou importé devient un mod dans le dossier des mods ; dans le navigateur, il reste sur l'appareil.

## 5. CSS : la surface stylable garantie

Les classes `eu-*`, les attributs `data-*` et les variables `--eu-*` de DESIGN §11 forment une **API publique
versionnée** : un renommage ou une suppression = version majeure de l'appli, un ajout = version mineure. Tout le reste
(structure interne, autres classes, ordre des éléments) peut changer sans prévenir.

### 5.1 Couches et priorité

```
@layer eu.reset, eu.tokens, eu.base, eu.components, eu.views, eu.themes, eu.user, eu.mods;
```

Le CSS d'un mod est injecté dans `<style data-eu-mod="<id>">` à l'intérieur de `@layer eu.mods` : **il gagne sans
`!important`** sur l'appli, les thèmes et l'éditeur. N'utilise pas `!important` : tu empêcherais les autres mods (et
l'éditeur) de corriger ta règle.

### 5.2 Classes stables (extrait de DESIGN §11.2)

- **Coque** : `.eu-app`, `.eu-backdrop` (`__art`, `__scrim`, `__grain`, `__decor`), `.eu-salon-edge`, `.eu-titlebar`,
  `.eu-window-controls`, `.eu-banner`, `.eu-main`, `.eu-page[data-route]`, `.eu-page-header`, `.eu-page-title`.
- **Barre latérale** : `.eu-sidebar` (`__header`, `__footer`), `.eu-nav`, `.eu-nav-section`, `.eu-nav-item`.
- **Contenu** : `.eu-hero` (`__cover`, `__title`…), `.eu-card` (`__cover`, `__play`…), `.eu-grid`, `.eu-list-panel`,
  `.eu-track-list`, `.eu-track-row` (`__title`, `__artist`, `__duration`…), `.eu-badge-explicit`, `.eu-eq`.
- **Lecture** : `.eu-player-bar` (`__now`, `__controls`, `__progress`, `__extras`, `__tag`, `__lcd`), `.eu-play-btn`,
  `.eu-output-btn`, `.eu-output-picker`, `.eu-volume`.
- **Salon** : `.eu-context-pill`, `.eu-salon`, `.eu-salon-now`, `.eu-queue`, `.eu-queue-item`, `.eu-added-by`,
  `.eu-vote-skip`, `.eu-reactions`, `.eu-reaction`, `.eu-host-status`, `.eu-kiosk`.
- **Plein écran** : `.eu-fullscreen` (`__art`, `__meta`, `__controls`), `.eu-lyrics` (`__line`), `.eu-lyrics-offset`.
- **Primitives** : `.eu-btn`, `.eu-icon-btn`, `.eu-chip`, `.eu-segmented`, `.eu-slider`, `.eu-switch`, `.eu-menu`,
  `.eu-dialog`, `.eu-toast`, `.eu-tooltip`, `.eu-empty`, `.eu-skeleton`.
- **Fonctions** : `.eu-dropzone`, `.eu-upload-tray`, `.eu-upload-item`, `.eu-settings`, `.eu-setting-group`,
  `.eu-setting-row`, `.eu-theme-card`, `.eu-theme-editor`, `.eu-mod-card`, `.eu-storage-zone`, `.eu-speaker-card`,
  `.eu-permission-matrix`, `.eu-profile-picker`, `.eu-pin-pad`.
- **Mobile** : `.eu-mobile-topbar`, `.eu-tabbar`, `.eu-mini-player`, `.eu-sheet`.

Nommage : bloc `.eu-bloc`, élément `.eu-bloc__element`, variantes en `data-variant` / `data-size` / `data-kind`. Il n'y
a ni classes utilitaires, ni modificateurs `--`. **Tes propres classes ne doivent pas commencer par `eu-`** (préfixe
réservé) : préfixe-les avec l'id de ton mod (`.halo-reactif`).

### 5.3 Attributs d'état (DESIGN §11.3)

| Où | Attributs |
|---|---|
| `<html>` | `data-theme`, `data-color-scheme`, `data-background`, `data-dynamic-accent`, `data-sidebar`, `data-player-position`, `data-density`, `data-glass` (`on`/`off`), `data-motion` (`full`/`reduced`), `data-platform` (`electron`/`web`), `data-viewport` (`desktop`/`tablet`/`mobile`), `data-window` (`normal`/`maximized`/`fullscreen`/`hidden`) |
| `.eu-app` | `data-context` (`local`/`salon`), `data-output-kind`, `data-output-state`, `data-speaker-mode`, `data-role` (`admin`/`member`), `data-route`, `data-panel`, `data-modal-open`, `data-fullscreen` |
| Composants | `data-state` (`idle`/`loading`/`playing`/`paused`/`buffering`/`error`), `data-playing` (`true`/`paused`), `data-in-salon`, `data-unavailable`, `data-drop`, `data-mine`, `data-origin`, `data-added-by="<profileId>"`, `data-active` (ligne de paroles)… |
| ARIA stylable | `aria-current`, `aria-selected`, `aria-pressed`, `aria-expanded`, `aria-checked`, `aria-disabled`, `aria-busy` |

Exemples :

```css
/* Barre de lecture plus ronde, seulement en écoute perso. */
.eu-app[data-context='local'] .eu-player-bar { border-radius: 28px; }

/* Ligne en cours de lecture : titre en italique. */
.eu-track-row[data-playing] .eu-track-row__title { font-style: italic; }

/* Morceaux que j'ai ajoutés à la file du Salon : liseré plus épais. */
.eu-queue-item[data-mine='true'] { box-shadow: inset 3px 0 0 var(--eu-accent); }

/* Respecter le mouvement réduit et l'économie d'effets. */
:root[data-motion='reduced'] .mon-mod-anim { animation: none; }
:root[data-glass='off'] .mon-mod-panneau { backdrop-filter: none; }
```

### 5.4 Variables runtime (lecture seule)

`--eu-art-dominant`, `--eu-art-vibrant`, `--eu-art-muted`, `--eu-art-dark`, `--eu-art-light` (couleurs de la pochette
affichée, en fondu de 900 ms), `--eu-art-url`, et `--eu-progress` (0–1, mis à jour 4 fois par seconde, seulement sur
`.eu-player-bar` et `.eu-fullscreen`) :

```css
.eu-player-bar::after {
  content: '';
  position: absolute; left: 0; bottom: 0; height: 2px;
  width: calc(var(--eu-progress, 0) * 100%);
  background: var(--eu-art-vibrant);
}
```

### 5.5 Bonnes manières

- Couleurs, tailles et durées : passe par les variables `--eu-*` plutôt que des valeurs en dur, ton mod suivra alors
  tous les thèmes (clair, OLED…).
- N'anime que `opacity`, `transform` et des couleurs ; pas de `backdrop-filter` dans les listes et cartes (l'appli en
  limite le nombre pour rester fluide sur 10 000 morceaux).
- Garde les contrastes (§4.2) et le focus visible (`:focus-visible`) : ne retire jamais l'anneau de focus.

## 6. Scripts (appli Windows)

Un script est un **module ES** chargé en `blob:` dans l'interface. Il exporte par défaut une fonction qui reçoit
l'API et peut renvoyer une fonction de nettoyage :

```js
/** @param {import('@eundem/shared').EundemModAPI} api */
export default function monMod(api) {
  const off = api.on('trackchange', (t) => {
    if (t.title) api.ui.toast(`En cours : ${t.title}`);
  });
  return () => off(); // facultatif : tout ce qui passe par l'API est retiré automatiquement
}
```

### 6.1 L'API `EundemModAPI`

| Membre | Description |
|---|---|
| `api.version`, `api.modId` | Version de l'appli, identifiant de ton mod. |
| `api.on(événement, cb)` | S'abonne ; renvoie une fonction de désabonnement. Événements ci-dessous. |
| `api.player.play()` · `pause()` · `toggle()` · `next()` · `previous()` | Transport du **contexte actif** (perso ou Salon), avec les droits du profil courant. |
| `api.player.getState()` | `{ playing, positionMs, durationMs, context, trackId, title, artist, coverUrl }`. |
| `api.theme.setVars({ accent: '#ff0' })` | Surcharge des variables `--eu-*` (clés sans préfixe) ; renvoie une fonction d'annulation. |
| `api.theme.getVars()` | Valeurs calculées des variables exposées (accent, fond, textes, couleurs de pochette…). |
| `api.theme.registerTheme(def)` | Ajoute un thème (`ThemeDefinition` avec `id`) aux cartes de Réglages › Apparence. |
| `api.ui.addStyle(css)` | Ajoute du CSS (couche `eu.mods`) ; renvoie une fonction de retrait. |
| `api.ui.toast(message, 'info' \| 'success' \| 'error')` | Affiche un toast. |
| `api.ui.addSidebarItem({ id, label, icon?, onClick })` | Ajoute un élément dans la barre latérale (section des mods) ; même `id` = mise à jour. `icon` : nom d'icône Lucide (`sparkles`, `timer`, `music`, `heart`, `moon`, `sun`, `radio`, `palette`, `star`, `zap`… ; repli : `sparkles`). |
| `api.ui.navigate('/album/<id>')` | Ouvre une vue (`/`, `/salon`, `/search`, `/library/albums`, `/settings/apparence`…). |
| `api.audio.getAnalyser()` | `AnalyserNode` Web Audio de la **lecture perso** (`fftSize`, `frequencyBinCount`, `getByteFrequencyData`, `getByteTimeDomainData`) ; `null` en contexte Salon (le son ne passe pas par ce PC). |
| `api.storage.get(clé)` · `set(clé, valeur)` | Petit stockage JSON propre à ton mod, conservé entre les lancements. |

Événements de `api.on` :

| Événement | Données |
|---|---|
| `trackchange` | `{ trackId, title, artist, coverUrl }` (contexte actif) |
| `playstate` | `{ playing, positionMs, durationMs, context: 'local' \| 'salon' }` |
| `queuechange` | `{ context, length }` |
| `themechange` | `{ themeId }` |
| `route` | `{ path }` (ex. `/album/2c6Ejdh776YiZEJd`) |

### 6.2 Exemples

**Horloge dans la barre latérale** (extrait de `mods-examples/horloge-laterale/main.js`) :

```js
export default function horloge(api) {
  const heure = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const afficher = () =>
    api.ui.addSidebarItem({ id: 'horloge', label: heure.format(new Date()), icon: 'timer', onClick: () => api.ui.toast('Bonne écoute !') });
  afficher();
  const minuteur = setInterval(afficher, 60_000);
  return () => clearInterval(minuteur); // les minuteurs, eux, sont à nettoyer soi-même
}
```

**Halo réactif au son** (principe de `mods-examples/halo-reactif/main.js`) :

```js
export default function halo(api) {
  const calque = Object.assign(document.createElement('div'), { className: 'halo-reactif' });
  document.body.append(calque);
  let image = 0;
  const boucle = () => {
    const a = api.audio.getAnalyser();
    if (a) {
      const d = new Uint8Array(a.frequencyBinCount);
      a.getByteFrequencyData(d);
      const basses = d.slice(0, 32).reduce((s, v) => s + v, 0) / 32 / 255;
      calque.style.setProperty('--halo', basses.toFixed(3));
    }
    image = requestAnimationFrame(boucle);
  };
  boucle();
  return () => { cancelAnimationFrame(image); calque.remove(); };
}
```

L'exemple complet va plus loin : il arrête la boucle quand rien ne joue (pause, Salon) ou quand la fenêtre est masquée,
et la relance sur les événements `playstate` et `visibilitychange`.

**Accent selon l'heure** :

```js
export default function accentHoraire(api) {
  const h = new Date().getHours();
  return api.theme.setVars({ accent: h < 18 ? '#ffb020' : '#8fa8ff' }); // renvoyer l'annulation suffit
}
```

### 6.3 Cycle de vie

- **Activation** : à la première activation d'un mod qui contient un script, Eundem demande confirmation
  (« Activer « Halo réactif » ? Ce mod contient du code qui s'exécutera dans l'appli. »). Sans cette confirmation, le
  script n'est jamais exécuté.
- **Désactivation, suppression, rechargement** : la fonction renvoyée est appelée, puis tout ce qui a été enregistré par
  l'API (abonnements, styles, variables, thèmes, éléments de barre latérale) est retiré. Ce que tu crées toi-même
  (éléments DOM, minuteurs, écouteurs `window`) doit être retiré dans ta fonction de nettoyage.
- **Erreur** : un script qui lève une exception au chargement est désactivé, avec un toast « Le mod « X » a planté et a
  été désactivé. » et un bouton « Voir l'erreur ».
- **Fenêtre masquée** : quand `<html data-window="hidden">` (réduite, zone de notification), arrête tes boucles
  d'animation (le PC du salon peut rester des heures en Mode Enceinte, fenêtre cachée).

## 7. Rechargement à chaud

Eundem surveille le dossier des mods (anti-rebond de 250 ms). Avec **Réglages › Mods › Rechargement à chaud** activé :

- un fichier CSS modifié est remplacé sans recharger la page ;
- un manifeste ou un script modifié recharge le mod (nettoyage puis nouvelle exécution), avec un toast « Mod « X »
  rechargé » ;
- un nouveau dossier apparaît aussitôt dans la liste (désactivé : active-le depuis sa carte).

« Tout recharger » (Ctrl+Maj+R) relit tous les mods activés. Si un mod qui n'avait pas de script en gagne un par
modification sur disque, il est désactivé et la confirmation est reproposée.

## 8. Sécurité

- **Les scripts s'exécutent dans l'interface d'Eundem**, avec les droits du profil courant : ils voient ce que tu vois,
  peuvent piloter la lecture et appeler le serveur comme l'appli. N'installe que des mods de confiance et lis leur code
  (un seul fichier `.js`, en général court).
- Un script n'a **aucun accès à Node.js ni aux fichiers** du PC ; il ne contourne pas les permissions du Salon (un mod
  sur un profil non admin ne peut pas vider la file si c'est réservé aux admins).
- Les thèmes et le CSS ne contiennent pas de code : ils sont sans risque, mais un CSS maladroit peut masquer des
  éléments. En cas de souci : **mode sans échec** (Maj maintenue au lancement ; dans le navigateur, ajoute `?safe=1` à
  l'adresse) démarre sans aucun mod ni thème perso.
- Dans la **version web**, les scripts de mods sont désactivés ; seul le CSS perso est disponible.

## 9. Aide-mémoire

| Je veux… | Je fais… |
|---|---|
| Changer l'accent pour moi seulement | Réglages › Apparence › Ouvrir l'éditeur |
| Partager un thème | Éditeur › Exporter, ou un mod `kind: "theme"` |
| Retoucher un composant | CSS sur une classe stable `.eu-*` + attribut `data-*` |
| Réagir à la musique | Script : `api.on('trackchange' \| 'playstate')`, `api.audio.getAnalyser()` |
| Ajouter un raccourci dans la barre latérale | Script : `api.ui.addSidebarItem` |
| Repartir de zéro | Mode sans échec, puis désactiver le mod fautif |
