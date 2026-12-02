# Eundem : spécification de design (DESIGN.md)

> Version 1.0 · 29 nov. 2026 · **Ce document fait foi pour l'apparence, les interactions et la microcopie** (cf. ARCHITECTURE.md §6).
> Cibles : appli Windows Electron (fenêtre sans bordure, min. 960×600) et le même rendu React 19 servi en web (mobile < 720 px).
> CSS global à variables `--eu-*`, classes sémantiques `eu-*`, états en `data-*` / ARIA, **aucune classe utilitaire**, pas de Tailwind.
> Polices embarquées hors ligne : Archivo variable (texte en largeur normale, titres élargis). Icônes : `lucide-react`.
> **Révision 0.3 (30 nov. 2026)** — refonte « plus sombre, moins générique » ; en cas d'écart avec le reste du document, ces points font foi :
> Verre presque noir (`--eu-bg` #050506), accent neutre qui suit la pochette, Salon orange (#ff8a3d, plus de violet), rayons réduits
> (`--eu-r-pill` = 6 px, plus de gélules), îlots sans bordure ni reflet, étiquettes en casse de phrase sans interlettrage,
> `--eu-display-stretch` (mot-clé de `font-stretch` uniquement : `normal`, `semi-expanded`, `expanded`) pour la largeur des titres,
> compte en avatar seul dans la barre de titre, « Nouveau thème » rapide dans Réglages › Apparence.
> Fusion de trois propositions (« apple », « liner », « jam ») : ergonomie Apple Music, aspect inspiré de Liner (sans le copier),
> mécanique sociale façon Jam de Spotify. Les arbitrages sont signalés par **Arbitrage**.

Vocabulaire imposé dans toute l'interface :
- **Écoute perso** : file privée, son sur cet appareil. Valeur technique `local` (cf. `ModEvents`, `data-context="local"`).
- **Salon** : LA file commune détenue par le serveur, jouée par **une seule sortie à la fois** (valeur `salon`).
- **Sortie** : l'appareil qui produit le son (Ce PC, « PC du salon · Hisense » en Mode Enceinte, agent sans écran, JBL en Cast).
- **Hôte** : l'appareil en *Mode Enceinte* branché à la Hisense Party Rocket 160 (Bluetooth A2DP ou AUX jack 3,5 mm).
- « morceau(x) » (jamais « piste », « track », « titre(s) » au sens d'unité) ; « titre » = le nom d'un morceau. Tutoiement partout.

---

## 1. Principes

1. **Le contexte se voit en permanence.** Écoute perso ou Salon, et sur quelle sortie, sont affichés à 5 endroits : pastille de contexte (barre de titre), liseré Salon en haut de la fenêtre, contour et étiquette de la barre de lecture, en-tête du panneau
   « À suivre », libellé des boutons d'action. Jamais la couleur seule : toujours libellé + icône (+ avatars en Salon).
2. **Ne jamais couper les autres par accident.** En Salon, le geste par défaut (clic sur Lire, Entrée) **ajoute à la file** ; seul le **double-clic** lance le
   morceau sur l'enceinte (« Lire maintenant pour tout le monde », choix du propriétaire le 2026-12-03). Tout ce qui change le son immédiatement pour les autres est soumis aux permissions, puis à une confirmation si
   quelqu'un d'autre écoute, ou à un toast « Annuler » si c'est réversible.
3. **Architecture Apple Music.** Barre latérale Bibliothèque / Playlists, pages Album / Artiste / Playlist soignées, menus contextuels partout, chaque action fréquente a un raccourci affiché dans son info-bulle et son menu.
4. **La pochette est la lumière, le chrome reste neutre.** Le fond est tiré de la pochette (flou pré-calculé), sous un voile qui garantit l'AA. Le chrome (barre latérale, barre de lecture, panneaux) est un verre neutre ; aucune couleur codée en dur.
5. **Verre sur couleur, jamais verre sur verre.** Trois niveaux : fond, îlots (chrome et panneaux), surcouches (menus, toasts, dialogues). Dans un îlot on utilise des *fills* (teintes à faible opacité), pas un second verre.
6. **Social mais calme.** On voit qui a ajouté quoi et qui est là ; l'activité est regroupée (toasts fusionnés, mode Discret). L'écoute perso reste privée : les autres voient que tu es en ligne, jamais ce que tu écoutes.
7. **Clavier d'abord, souris partout.** Navigation complète au clavier, raccourcis à modificateur (compatibles AZERTY), aucune action accessible uniquement au survol.
8. **Fluide à 10 000 morceaux.** Listes et grilles virtualisées à hauteur fixe, vignettes à la demande, animations limitées à `opacity` et `transform`, au plus 4 `backdrop-filter` simultanés.
9. **Tout est un token, tout est stylable.** Classes `eu-*` et attributs `data-*` = API publique versionnée (§11).

---

## 2. Tokens

### 2.1 Organisation

| Niveau | Rôle | Exemples | Modifié par |
|---|---|---|---|
| Réglages | boutons de l'éditeur de thème | `--eu-accent`, `--eu-glass`, `--eu-radius-k`, `--eu-font-text` | thème, éditeur, mod |
| Sémantiques | rôles de couleur | `--eu-text-2`, `--eu-fill-3`, `--eu-salon`, `--eu-border` | thème |
| Composants | dimensions, recettes | `--eu-player-h`, `--eu-row-h`, `--eu-btn-radius` | mod |
| Runtime | injectés par l'appli (lecture seule) | `--eu-art-vibrant`, `--eu-art-url`, `--eu-progress` | appli |

- Couches CSS : `@layer eu.reset, eu.tokens, eu.base, eu.components, eu.views, eu.themes, eu.user, eu.mods;`. Un thème vit dans `eu.themes` (`:root[data-theme="verre"]{…}`), les réglages de l'éditeur dans `eu.user`
  (`<style id="eu-user-theme">`), les mods dans `eu.mods` : un mod gagne sans `!important`.
- `ThemeDefinition.vars` (packages/shared/src/theme.ts) stocke les clés **sans** le préfixe : `{ "accent": "#d70f2c" }` → `--eu-accent`.
- `ThemeOptions` se reflète en attributs sur `<html>` : `data-color-scheme`, `data-background`, `data-sidebar`, `data-player-position`, `data-density`, `data-dynamic-accent` (liste complète §11.3).

### 2.2 Couleurs des 5 thèmes intégrés

**Arbitrage — couleur du Salon : violet** (proposition jam). L'ambre (apple) se confondait avec `--eu-warning` (hôte hors ligne, enceinte déconnectée) et l'accent braise de Nocturne ; le cyan (liner) avec `--eu-focus` et l'accent bleu. Le violet n'entre en
collision avec aucun état ni accent fixe. L'accent dynamique de Verre est décalé de 40° s'il tombe à moins de 30° de la teinte Salon (≈ 285° OKLCH).

| Token | Verre (défaut) | Pomme | Émeraude | OLED | Nocturne |
|---|---|---|---|---|---|
| `color-scheme` | dark | light | dark | dark | dark |
| `--eu-bg` | #0b0d12 | #f5f5f7 | #07110d | #000000 | #0a0a0c |
| `--eu-bg-elevated` (surfaces opaques) | #1b1d24 | #ffffff | #13201a | #0e0e0e | #151518 |
| `--eu-tint-rgb` (base des fills) | 255 255 255 | 0 0 0 | 225 255 238 | 255 255 255 | 253 252 247 |
| `--eu-fill-a1` / `a2` / `a3` / `a4` | .04 / .07 / .11 / .16 | .04 / .06 / .09 / .12 | .04 / .07 / .11 / .16 | .06 / .09 / .13 / .18 | .04 / .06 / .09 / .13 |
| `--eu-border` | rgb(255 255 255/.10) | rgb(0 0 0/.08) | rgb(225 255 238/.10) | #1f1f1f | rgb(253 252 247/.09) |
| `--eu-border-strong` | rgb(255 255 255/.18) | rgb(0 0 0/.16) | rgb(225 255 238/.18) | #333333 | rgb(253 252 247/.16) |
| `--eu-text-1` | #ffffff | #1d1d1f | #effaf4 | #ffffff | #fdfcf7 |
| `--eu-text-2` | rgb(255 255 255/.78) | #48484c | rgb(239 250 244/.78) | #c7c7c7 | rgb(253 252 247/.78) |
| `--eu-text-3` | rgb(255 255 255/.64) | #5c5c61 | rgb(239 250 244/.64) | #a3a3a3 | rgb(253 252 247/.64) |
| `--eu-text-4` (déco, désactivé) | rgb(255 255 255/.40) | #8e8e93 | rgb(239 250 244/.40) | #6b6b6b | rgb(253 252 247/.40) |
| `--eu-glass-rgb` (teinte des îlots) | 22 24 31 | 250 250 252 | 12 26 20 | 0 0 0 | 17 17 20 |
| `--eu-overlay-rgb` (menus, toasts) | 30 32 40 | 252 252 253 | 18 34 27 | 14 14 14 | 21 21 24 |
| `--eu-glass` (intensité 0–1) | .75 | .60 | .70 | 0 | .40 |
| `--eu-accent` | pochette (repli #8fa8ff) | #d70f2c | #3ddc97 | #ff5c93 | #ff7a45 |
| `--eu-accent-text` (texte accent) | pochette, L ≥ .80 (repli #b3c3ff) | #c40d2a | #5ee3a8 | #ff8fb4 | #ffa47f |
| `--eu-accent-contrast` (sur accent) | #0b0d12 | #ffffff | #04140c | #000000 | #0a0a0c |
| `--eu-accent-soft` | accent à 18 % | rgb(215 15 44/.10) | rgb(61 220 151/.16) | rgb(255 92 147/.18) | rgb(255 122 69/.16) |
| `--eu-btn-primary-bg` / `-fg` | #f2f2f4 / #0b0d12 | #d70f2c / #ffffff | #3ddc97 / #04140c | #ffffff / #000000 | #fdfcf7 / #0a0a0c |
| `--eu-salon` | #b49cff | #6d28d9 | #b49cff | #b49cff | #c4b2ff |
| `--eu-salon-contrast` | #14092e | #ffffff | #14092e | #000000 | #0a0a0c |
| `--eu-salon-soft` | rgb(180 156 255/.16) | rgb(109 40 217/.10) | rgb(180 156 255/.16) | rgb(180 156 255/.18) | rgb(196 178 255/.14) |
| `--eu-danger` | #ff8a8a | #c10013 | #ff8a8a | #ff6b6b | #ff7a6b |
| `--eu-warning` | #ffc857 | #8f4700 | #ffc857 | #ffc857 | #ffd27a |
| `--eu-success` | #4cd987 | #146c33 | #4cd987 | #4cd987 | #7ee2a8 |
| `--eu-focus` / `--eu-focus-halo` | #ffffff / rgb(0 0 0/.55) | #0062c4 / rgb(255 255 255/.9) | #ffffff / rgb(0 0 0/.55) | #ffffff / rgb(0 0 0/.7) | #fdfcf7 / rgb(0 0 0/.55) |
| `--eu-scrim` (voile des dialogues) | rgb(0 0 0/.5) | rgb(0 0 0/.25) | rgb(0 0 0/.5) | rgb(0 0 0/.7) | rgb(10 10 12/.6) |
| `--eu-art-tint` / `-tint-amount` | none / 0 % | #ffffff / 86 % | #0f3b2a / 35 % | none / 0 % | none / 0 % |
| `--eu-art-dim` / `--eu-art-blur` | .35 / 64px | 0 / 90px | .40 / 64px | .45 / 48px | .40 / 72px |
| `background` par défaut | `artwork` | `gradient` (lavis) | `gradient` | `solid` | `solid` + décor |
| `sidebar` / `playerPosition` | full / bottom | full / **top** | full / bottom | rail / bottom | full / bottom |
| `dynamicAccent` | true | false | false | false | false |
| `--eu-radius-k` | 1 | .85 | 1 | .75 | 1.2 |
| Titres (`--eu-font-display`) | Bricolage 800 | Inter 700 | Bricolage 700 | Inter 700 | Bricolage 700–800 |
| `--eu-label-tracking` | .08em | .06em | .08em | .08em | .25em |

Dérivés communs (identiques pour tous les thèmes) :
- `--eu-fill-N: rgb(var(--eu-tint-rgb) / var(--eu-fill-aN))` pour N = 1 à 4 (survol = 2, actif = 3, pressé = 4).
- Contrastes AA vérifiés sur le fond « gardé » le plus clair autorisé (§2.3) : `--eu-text-3` ≥ 4,9:1 (sombres), 6,1:1 (Pomme) ; `--eu-accent-text` ≥ 4,7:1 ; Pomme : blanc sur #d70f2c 5,3:1, #6d28d9 sur blanc 7,1:1 ; Verre : #b49cff sur #0b0d12 8,5:1 ;
  Nocturne : #ff7a45 sur #0a0a0c 7,6:1 ; boutons primaires ≥ 7:1. `--eu-text-4` est réservé au décoratif et au désactivé.
- Texte posé sur `--eu-accent` ou `--eu-salon` : toujours `--eu-accent-contrast` / `--eu-salon-contrast`.

Particularités par thème :
- **Verre** (défaut, sombre, inspiré de Liner) : fond « Pochette floue », accent tiré de la pochette, bouton « Lire » en pilule claire #f2f2f4 à texte noir, chips et boutons secondaires en `--eu-fill-2`, grain actif.
- **Pomme** (clair, façon Apple Music) : lavis de pochette (dégradé mélangé à 86 % de blanc), chrome #fafafc en verre .6, accent rouge, barre de lecture **en haut** (« écran LCD »), item de navigation actif en `--eu-fill-3` avec icône rouge.
- **Émeraude** (sombre, accent vert) : dégradé `radial-gradient(120% 80% at 20% 0%, #0f3d27 0%, #07110d 60%)` enrichi des couleurs de pochette teintées à 35 % de #0f3b2a ; bouton primaire vert à texte #04140c ; égaliseurs verts.
- **OLED** (noir pur) : #000 partout, verre 0 (aucun `backdrop-filter`), fond uni, aucune ombre (remplacée par `1px solid var(--eu-border-strong)`), dérive coupée ; le plein écran garde la pochette nette sur noir.
- **Nocturne** (charte maison) : fond #0a0a0c uni + `.eu-backdrop__decor` = halo `radial-gradient(60% 45% at 50% -8%, color-mix(in oklab, var(--eu-accent) 32%, transparent), transparent 72%)` flouté de 40 px + grille 44 px
  (`linear-gradient(rgb(253 252 247/.035) 1px, transparent 1px)` sur les deux axes, `background-size: 44px 44px`, `mask-image: linear-gradient(180deg, #000, transparent 65%)`). Boutons primaires en pilule crème #fdfcf7 texte #0a0a0c 600,
  secondaires en contour 1px `--eu-border-strong` pilule ; titres Bricolage 600–800 à -0.02em ; étiquettes 11 px 700 MAJUSCULES tracking .25em ; accent braise réservé au halo, à l'égaliseur et à la progression.

### 2.3 Fond dynamique (pochette)

Le serveur fournit pour chaque pochette `CoverColors { dominant, vibrant, muted, dark, light, isDark }` et des tailles 96 / 300 / 600 / 1200 (WebP). Le client pose les variables runtime `--eu-art-dominant`, `--eu-art-vibrant`, `--eu-art-muted`,
`--eu-art-dark`, `--eu-art-light`, `--eu-art-url`, enregistrées en `@property` (`syntax:'<color>'`) pour un fondu de 900 ms.

| `data-background` | Libellé | Rendu |
|---|---|---|
| `artwork` | Pochette floue | Pochette 96 px dessinée une fois dans un canvas 320×200 (dans un Worker), flou `--eu-art-blur`/4 + `saturate(1.4)`, garde de luminance par pixel, résultat en blob URL sur 2 calques `.eu-backdrop__art` (A/B) en fondu croisé de 900 ms. Ensuite seuls `transform: scale(1.25)` et la dérive bougent : **aucun `filter` CSS animé**. |
| `gradient` | Dégradé | 4 `radial-gradient(closest-side)` sur `--eu-bg` : dominant à 12% 8%, vibrant à 88% 14%, muted à 22% 92%, dark à 84% 86%, mélangés à `--eu-art-tint`. Thème sans pochette : valeur `backgroundValue` du thème. |
| `solid` | Uni | `--eu-bg` + `.eu-backdrop__decor` si le thème en a un. |
| `image` | Image | Fichier choisi, même pipeline canvas (flou 0–40 px, garde, `--eu-art-dim`). |

- **Garde OKLCH** : thèmes sombres L ∈ [.14 ; .38], C ≤ .14 ; Pomme L ∈ [.93 ; .985], C ≤ .05. Plein écran : L ≤ .32.
- **Voile** `.eu-backdrop__scrim` : `linear-gradient(180deg, rgb(0 0 0/calc(var(--eu-art-dim)*.6)), rgb(0 0 0/var(--eu-art-dim)) 70%)`
  (blanc en thème clair). **Grain** `.eu-backdrop__grain` : tuile SVG `feTurbulence` 160 px, opacité .035, `mix-blend-mode: overlay`.
- **Accent dynamique** (`dynamicAccent`) : depuis `vibrant`, sombre L ∈ [.72 ; .84], C ∈ [.08 ; .20] ; clair L ∈ [.48 ; .56] ; C < .04 → repli du thème ; décalage de teinte anti-Salon (§2.2).
- **Le fond suit** : la page d'entité (Album, Playlist, Artiste prennent leur pochette) ou, ailleurs, le morceau en cours du contexte actif. Réglage « Le fond suit : la page / le morceau en cours ».
- **Dérive** : 48 s `alternate infinite`, `scale(1.25)` → `scale(1.34) rotate(4deg) translate(-2%, 1.5%)` ; en pause si fenêtre masquée, mouvement réduit, OLED ou mobile.

### 2.4 Verre, élévation, ombres

| Token | Valeur | Usage |
|---|---|---|
| `--eu-chrome-bg` | `rgb(var(--eu-glass-rgb) / calc(1 - var(--eu-glass) * .55))` | barre latérale, barre de lecture, barre de titre défilée |
| `--eu-panel-bg` | `rgb(var(--eu-glass-rgb) / calc(1 - var(--eu-glass) * .70))` | panneau de liste, panneau droit, cartes Salon |
| `--eu-overlay-bg` | `rgb(var(--eu-overlay-rgb) / calc(1 - var(--eu-glass) * .30))` | menus, popovers, toasts |
| `--eu-blur-chrome` | `calc(var(--eu-glass) * 40px)` | îlots |
| `--eu-blur-overlay` | `calc(16px + var(--eu-glass) * 24px)` | surcouches |
| `--eu-saturate` | `calc(1 + var(--eu-glass) * .6)` | tous les verres |
| `--eu-highlight` | sombre `inset 0 1px 0 rgb(255 255 255/.08)` · clair `inset 0 1px 0 rgb(255 255 255/.8)` | liseré spéculaire |
| `--eu-shadow-1` | `0 1px 2px rgb(0 0 0/.30)` · clair `/.08` | boutons, chips |
| `--eu-shadow-2` | `0 8px 24px -8px rgb(0 0 0/.45)` · clair `0 6px 20px -8px rgb(0 0 0/.14)` | îlots, carte survolée |
| `--eu-shadow-3` | `0 18px 48px -12px rgb(0 0 0/.55)` · clair `/.18` | menus, popovers, toasts |
| `--eu-shadow-4` | `0 32px 80px -16px rgb(0 0 0/.65)` · clair `/.22` | dialogues, pochette plein écran |
| `--eu-shadow-art` | `0 24px 64px -16px color-mix(in oklab, var(--eu-art-dark) 80%, #000)` | pochette héros |

- Recette d'un îlot : `background: var(--eu-chrome-bg)`, `backdrop-filter: blur(var(--eu-blur-chrome)) saturate(var(--eu-saturate))`, `border: 1px solid var(--eu-border)`, `box-shadow: var(--eu-highlight), var(--eu-shadow-2)`.
- `data-glass="off"` (aucun `backdrop-filter`, surfaces opaques) si `--eu-glass` < .05, option « Économie d'effets », sur batterie (Electron `powerMonitor`) ou `prefers-reduced-transparency`.
- Budget : 4 `backdrop-filter` maximum à l'écran (barre latérale, barre de lecture, panneau droit, barre de titre défilée) + 1 surcouche. Jamais dans une ligne, une carte ou un chip.

### 2.5 Espacements, rayons, densité, mouvement, couches

- **Espacements** : `--eu-space-1` 4 · `-2` 8 · `-3` 12 · `-4` 16 · `-5` 20 · `-6` 24 · `-8` 32 · `-10` 40 · `-12` 48 · `-16` 64 px.
- **Rayons** (× `--eu-radius-k`, 0 à 1,5) : `--eu-r-xs` 4 · `--eu-r-sm` 8 · `--eu-r-md` 12 · `--eu-r-lg` 16 · `--eu-r-xl` 24 · `--eu-r-pill` 999px. `--eu-window-radius` 8px (coins DWM Windows 11, 0 si maximisée).

| Rayon par composant | Verre | Pomme | Émeraude | OLED | Nocturne |
|---|---|---|---|---|---|
| `--eu-btn-radius` | 10px | 8px | 10px | 8px | 999px |
| `--eu-chip-radius` | 10px | 999px | 10px | 6px | 999px |
| `--eu-cover-radius` (cartes) | 8px | 6px | 8px | 4px | 10px |
| `--eu-hero-cover-radius` | 12px | 10px | 12px | 6px | 14px |
| `--eu-island-radius` | 16px | 12px | 16px | 12px | 20px |
| `--eu-menu-radius` | 12px | 10px | 12px | 10px | 14px |

**Arbitrage — densité à 2 niveaux** (« Compacte » / « Confortable ») pour coller à `ThemeOptions.density` (`compact | comfortable`) ; le 3e niveau « aéré » des propositions n'apportait rien de décisif.

| Token (densité) | Compacte | Confortable (défaut) |
|---|---|---|
| `--eu-row-h` (liste sans vignette) | 36px | 44px |
| `--eu-row-h-art` (liste avec vignette) | 48px | 56px |
| `--eu-thumb` | 32px | 40px |
| `--eu-control-h` (bouton md, champ) | 30px | 34px |
| `--eu-nav-item-h` | 32px | 36px |
| `--eu-page-pad-x` | 24px | 32px |
| `--eu-grid-gap` | 16px | 24px |
| `--eu-card-min` | 152px | 176px |
| `--eu-section-gap` | 32px | 44px |

- **Mouvement** : `--eu-dur-press` 90ms · `--eu-dur-fast` 150ms · `--eu-dur-base` 240ms · `--eu-dur-slow` 400ms · `--eu-dur-color` 900ms · `--eu-dur-loop` 2000ms ; `--eu-ease` cubic-bezier(.22,1,.36,1) (défaut) · `--eu-ease-inout`
  cubic-bezier(.65,0,.35,1) · `--eu-ease-in` cubic-bezier(.4,0,1,1) · `--eu-ease-spring` cubic-bezier(.34,1.56,.64,1).
- **Couches** : `--eu-z-sidebar` 10 · `--eu-z-player` 20 · `--eu-z-panel` 30 · `--eu-z-dropzone` 40 · `--eu-z-menu` 50 · `--eu-z-toast` 60 · `--eu-z-dialog` 70 · `--eu-z-window-controls` 80.

---

## 3. Typographie

- **Fichiers** (woff2 locaux dans `src/styles/fonts`, sous-ensembles latin + latin-ext, `font-display: swap`, licence OFL) : `InterVariable.woff2` (wght 100–900, opsz) + italique ; `BricolageGrotesque-Variable.woff2` (wght 200–800, opsz, wdth).
- **Familles** : `--eu-font-text: "Inter", "Segoe UI Variable Text", system-ui, sans-serif` ; `--eu-font-display: "Bricolage Grotesque", "Inter", system-ui, sans-serif` (Pomme, OLED : Inter) ;
  `--eu-font-mono: "Cascadia Mono", Consolas, monospace` (chemins, adresses).
- **Tokens composés** à utiliser avec `font: var(--eu-type-…)` ; l'interlettrage est un token séparé (`--eu-track-…`).
- Chiffres en `font-variant-numeric: tabular-nums` (durées, compteurs, numéros, votes). `text-wrap: balance` sur les titres, `pretty` sur les paragraphes. Coupure : ellipse sur 1 ligne (lignes, cartes), 2 lignes max pour les titres héros.

| Token | Valeur (`font`) | Interlettrage | Usage |
|---|---|---|---|
| `--eu-type-label` | 700 11px/14px text, MAJUSCULES | `--eu-label-tracking` | « ALBUM », sections de barre latérale, en-têtes de colonnes |
| `--eu-type-caption` | 500 12px/16px text | 0 | temps, badges, raccourcis dans les menus |
| `--eu-type-meta` | 400 13px/18px text | 0 | artiste, sous-titres de cartes, descriptions |
| `--eu-type-body` | 400 14px/20px text | 0 | texte courant, réglages |
| `--eu-type-row` | 500 14px/20px text | 0 | titres de lignes et de cartes, items de menu |
| `--eu-type-strong` | 600 14px/20px text | 0 | boutons, titre de la barre de lecture |
| `--eu-type-dialog` | 700 18px/24px display | -0.01em | titres de dialogues et d'états vides |
| `--eu-type-heading` | 700 20px/26px display | -0.01em | titres de section (« Écoutés récemment ») |
| `--eu-type-page` | 800 30px/36px display | -0.02em | titres de vue (« Albums », « Réglages ») |
| `--eu-type-hero` | 800 clamp(28px, 1.6vw + 14px, 44px)/1.1 display | -0.02em | album, playlist, Salon |
| `--eu-type-display` | 800 clamp(40px, 4vw, 64px)/1.0 display | -0.03em | artiste, salutation de l'Accueil, Mode Enceinte |
| `--eu-type-lyrics` | 700 clamp(28px, 2.2vw + 10px, 48px)/1.25 display | -0.01em | paroles plein écran |
| `--eu-type-lyrics-bg` | 500 0.6em/1.3 display | 0 | chœurs, lignes entre parenthèses |

Règles de composition : une page = 1 titre `page` ou `hero` ; sections en `heading` + lien « Tout afficher » (`--eu-type-strong`
13px, `--eu-accent-text`) aligné à droite ; méta en `--eu-text-2`, compléments en `--eu-text-3` ; jamais de texte utile en `--eu-text-4`.

---

## 4. Gabarit de la fenêtre et zones de drag

Electron : `frame:false`, `thickFrame:true` (ombre DWM, coins arrondis, Aero Snap), 1280×800 par défaut, min **960×600**, fenêtre opaque, `backgroundColor` = `--eu-bg` du dernier thème mémorisé (pas de flash blanc). Web : ni drag ni contrôles de fenêtre.

```
┌─ liseré Salon 2 px (contexte Salon) ──────────────────────────────────────────────────────┐
│ [logo]   drag │ ‹ ›  (titre compact au défilement)     [PASTILLE CONTEXTE]   [ – ▢ ✕ ]       │ 48
│ [Rechercher ] ├─────────────────────────────────────────────────┬─────────────────────────┤
│ Accueil       │                                                 │ Panneau droit 340 px    │
│ Salon    ● 4  │   Vue (défile sous la barre de titre)           │ À suivre · Historique · │
│ BIBLIOTHÈQUE  │   padding latéral --eu-page-pad-x                │ Paroles · Activité      │
│ PLAYLISTS     │                                                 │ (300–420, poignée)      │
│ [◉ Profil] ⋯  ├─────────────────────────────────────────────────┴─────────────────────────┤
│ 240 (rail 72) │ ▣ Titre · Artiste ♡ │ ⇄ ⏮ ▶ ⏭ ↻  0:42 ━━━○── 3:09 │ Sortie · ≡ ♪ Vol ⛶     │ 72
└───────────────┴──────────────────── barre de lecture flottante, marges 8 ─────────────────┘
```

| Zone | Valeur |
|---|---|
| Marge des îlots `--eu-gutter` | 8px (0 en plein écran) |
| Barre latérale `.eu-sidebar` | `--eu-sidebar-w` 240px (redimensionnable 200–320 par `.eu-sidebar__resizer` de 6 px, `col-resize`) ; rail `--eu-rail-w` 72px. Îlot de verre à 8 px des bords gauche/haut/bas, rayon `--eu-island-radius`. Sous 1100 px de large, affichage forcé en rail (le réglage `full` est conservé). |
| Barre de titre `.eu-titlebar` | `--eu-titlebar-h` 48px, toute la largeur de la colonne contenu, transparente ; devient verre (`--eu-chrome-bg`) + bordure basse quand la vue a défilé de plus de 8 px (`data-scrolled="true"`). |
| Contrôles de fenêtre `.eu-window-controls` | îlot de verre 3 × (40×32) + padding 4 = 128×40, à 8 px du haut et de la droite, rayon 10, `z-index: var(--eu-z-window-controls)`. |
| Barre de lecture en bas (défaut) | `--eu-player-h` 72px, flottante : bas 8, gauche = barre latérale + 8, droite 8 ; rayon `--eu-island-radius`. |
| Barre de lecture en haut (`data-player-position="top"`) | intégrée à la barre de titre qui passe à `--eu-player-top-h` 56px : transport à gauche, « écran LCD » central clamp(420px, 40vw, 600px), sortie/file/paroles/volume à droite. |
| Panneau droit `.eu-side-panel` | `--eu-panel-w` 340px (300–420, poignée 6 px), haut 56, bas au-dessus de la barre de lecture, rayon `--eu-island-radius`. Poussé (la vue rétrécit) si la fenêtre ≥ 1280 px, sinon superposé avec `--eu-shadow-3` et voile `--eu-scrim` à 60 % (Échap ferme). |
| Colonne contenu `.eu-main` | padding horizontal `--eu-page-pad-x`, haut 56, bas `--eu-player-h + 32` (0 + 32 en mode haut) ; `mask-image: linear-gradient(to bottom, transparent 0, #000 40px)` sous la barre de titre. |
| Hauteur < 700 px | pochette héros 160 px, pochette plein écran 38vh max. |

**Barre de titre, contenu de gauche à droite** : boutons ‹ › (`ChevronLeft`/`ChevronRight`, 28 px, alignés sur `--eu-page-pad-x`), titre compact (pochette 28 + titre 15/700 + bouton Lire 32 px, apparaît en 150 ms quand le héros sort de l'écran), espace de
drag, **pastille de contexte** `.eu-context-pill` + pile de présence, puis les contrôles de fenêtre.

**Zones de drag** (`-webkit-app-region: drag`) : `.eu-titlebar`, `.eu-sidebar__header` (48 px du haut, contient le logo), `.eu-fullscreen__top` (56 px), `.eu-onboarding__top` (48 px), `.eu-kiosk` (bande haute de 48 px).
- Exception obligatoire : `:is(button, a, input, select, [role="button"], [tabindex], .eu-window-controls, .eu-context-pill)` en `-webkit-app-region: no-drag`.
- Rien qui dépende du survol dans une zone de drag (Electron y intercepte la souris) : les info-bulles y sont portées par des éléments `no-drag`.
- Double-clic sur une zone de drag : agrandir / restaurer (natif). Boutons souris 4 / 5 : navigation précédente / suivante.

**Contrôles de fenêtre** (lucide `Minus`, `Square` / `Copy` si maximisée, `X` ; 16 px, trait 1,75) : survol `--eu-fill-3` ; Fermer au survol #c42b1c icône #ffffff (5,7:1), pressé #b22a1b ; info-bulles « Réduire », « Agrandir » / « Restaurer »,
« Fermer ». Snap Layouts non natifs avec des boutons custom (Win+Z et l'ancrage aux bords restent disponibles). Si l'option « Fermer réduit dans la zone de notification » est active (forcée en Mode Enceinte), Fermer masque la fenêtre.

**Points de rupture**

| Largeur | Comportement |
|---|---|
| ≥ 1440 px | `--eu-card-min` + 16 px, colonnes de listes complètes |
| 1280–1439 px | gabarit de référence, panneau droit poussé |
| 1100–1279 px | panneau droit superposé |
| 960–1099 px | barre latérale en rail, héros réduit, colonne « Album » masquée, volume replié en icône + popover |
| 720–959 px (web) | tablette : rail, panneau superposé, barre de lecture en bas imposée |
| < 720 px (web) | mobile : coque §6.0, déclinaison dans chaque vue |

---

## 5. Composants (états)

### 5.1 États communs
- **Focus** : `:focus-visible { outline: 2px solid var(--eu-focus); outline-offset: 2px; box-shadow: 0 0 0 5px var(--eu-focus-halo); }`
  (lisible sur n'importe quelle pochette). Dans les lignes et items de liste : `outline-offset: -2px`, sans halo. Jamais retiré.
- Survol `--eu-fill-2`, actif/sélectionné `--eu-fill-3`, pressé `--eu-fill-4` + `scale(.97)` (90 ms).
- Désactivé `[aria-disabled="true"]` : opacité .4, `cursor: not-allowed`, **info-bulle donnant la raison** (permission, hôte hors ligne).
- Chargement `[data-loading]` : `LoaderCircle` 16 px en rotation (800 ms, linéaire) à la place de l'icône, `aria-busy="true"`.

### 5.2 Boutons
`.eu-btn[data-variant][data-size]` — tailles `sm` 28 / `md` `--eu-control-h` / `lg` 44 px ; padding horizontal 10 / 14 / 20 ; icône 14 / 16 / 18 ; libellé `--eu-type-strong` (sm : 13 px) ; espacement 8 ; rayon `--eu-btn-radius`.

| Variante | Repos | Survol | Usage |
|---|---|---|---|
| `primary` | `--eu-btn-primary-bg` / `-fg` | `color-mix(in oklab, bg 92%, fg)` | « Lire », « Tout lire » (pilule claire façon « Play all ») |
| `salon` | `--eu-salon` / `--eu-salon-contrast` | mélange 90 % avec blanc | « Ajouter au Salon » (remplace `primary` en contexte Salon) |
| `glass` | `--eu-fill-2` + bordure `--eu-border` | `--eu-fill-3` | « Aléatoire », actions secondaires |
| `ghost` | transparent | `--eu-fill-2` | barres d'outils, liens d'action |
| `accent` | `--eu-accent` / `--eu-accent-contrast` | mélange 90 % avec blanc | confirmations non destructives |
| `danger` | texte `--eu-danger`, bordure `--eu-border-strong` ; en dialogue fond `--eu-danger` texte #fff (#1a0606 en sombre) | fond danger à 14 % | supprimer, vider |

- `.eu-icon-btn[data-size="28|32|40"]` : carré (ou `data-shape="circle"`), icône 16 / 18 / 20, rayon `--eu-r-sm`. Bascule : `aria-pressed="true"` → icône `--eu-accent-text` + point de 4 px sous l'icône (forme + couleur). Info-bulle obligatoire
  « Libellé  Raccourci ».
- `.eu-play-btn` : cercle 40 (barre), 44 (cartes), 64 (plein écran), fond `--eu-btn-primary-bg`, icône `Play`/`Pause` pleine ; survol `scale(1.04)` ; `data-state="buffering"` : arc de 2 px en rotation autour. En Salon sans droit `playback` : désactivé.
- `.eu-split-btn` : action principale + chevron 28 px (`ChevronDown`). En Salon : « Ajouter au Salon » ▾ { Lire ensuite dans le Salon · Lire maintenant pour tout le monde… }.

### 5.3 Champs et contrôles
- **Chip** `.eu-chip` : 30 px, padding 0 14, `--eu-type-row` 13 px, `--eu-fill-2`, rayon `--eu-chip-radius` ; `aria-pressed` / `aria-selected` → couleurs du bouton primaire (comme « All » de Liner). `data-kind="meta"` : non interactif, `--eu-fill-1`,
  `--eu-text-2`, 12/500, icône 12 (« 14 morceaux · 40 min 27 s »).
- **Contrôle segmenté** `.eu-segmented` : 32 px, padding 3, `--eu-fill-1` ; segment actif `--eu-fill-4` + `--eu-shadow-1`, indicateur qui glisse en 240 ms `--eu-ease`.
- **Recherche** `.eu-search-field` : hauteur `--eu-control-h` (44 px dans la vue Recherche), rayon `--eu-r-sm`, `--eu-fill-2`, icône `Search` 16 px à 10 px du bord, placeholder `--eu-text-3`, bouton `X` dès qu'il y a une valeur, indication `kbd`
  « Ctrl K » masquée au focus. Échap vide le champ puis rend le focus à la liste.
- **Curseur** `.eu-slider` (progression, volume) : piste 4 px (6 au survol), `--eu-fill-3`, remplissage `--eu-slider-fill` (`--eu-text-1` ; accent pour Pomme et Nocturne), poignée 12 px `scale(0→1)` au survol/focus/glisser (150 ms), zone de clic
  24 px, bulle de temps au-dessus du pointeur. Lecture seule (`aria-disabled`, sans poignée) en Salon sans droit `playback`.
- **Interrupteur** `.eu-switch` : piste 36×20, bouton 16 ; allumé : piste accent, bouton blanc ; 150 ms.
- **Liste déroulante** `.eu-select` : apparence d'un bouton `glass` + `ChevronDown`, ouvre un `.eu-menu`.

### 5.4 Navigation `.eu-nav-item`
Hauteur `--eu-nav-item-h`, padding 0 10, icône 18 + libellé `--eu-type-row` `--eu-text-2`, espacement 12, rayon `--eu-r-sm`. Survol `--eu-fill-2` texte `--eu-text-1` ; `aria-current="page"` : `--eu-fill-3`, icône `--eu-accent-text` ;
`data-drop="valid"` : `--eu-accent-soft` + anneau 2 px (`--eu-salon` sur l'item Salon) ; `data-drop="invalid"` : `not-allowed`. Item **Salon** : point « en direct » 6 px `--eu-salon` qui pulse pendant la lecture + compteur de présents 12/600.
Rail : cases 48×48, icône 20, info-bulle à droite après 400 ms. `.eu-nav-section` : `--eu-type-label`, `--eu-text-3`, marge 20 10 6. Playlists : lignes de 32 px avec mini-mosaïque 20 px, virtualisées au-delà de 50.

### 5.5 Pastille de contexte `.eu-context-pill[data-context]`
32 px, pilule, padding 0 12 0 6 ; un clic ouvre le sélecteur « Écouter sur » ; présente sur toutes les vues, plein écran compris.
- `local` : cercle 24 `--eu-fill-3` avec `Headphones`, « PERSO » (`--eu-type-label`) + « Ce PC » (13/600, `--eu-text-2`).
- `salon` : fond `--eu-salon-soft`, bordure 1 px `--eu-salon` à 50 %, cercle `--eu-salon` avec `Speaker`, « SALON » en `--eu-salon` + nom court de la sortie (« Hisense »), point « en direct » qui pulse, pile d'avatars 20 px (3 + « +2 »).
- `data-alert="host-offline|sink-lost|busy|server-lost"` : fond `--eu-warning` à 16 %, icône `TriangleAlert`, texte « SALON · Hôte hors ligne » (resp. « Enceinte déconnectée », « Enceinte occupée », « Serveur injoignable »).
- **Liseré Salon** `.eu-salon-edge` : 2 px en haut de la fenêtre, `linear-gradient(90deg, transparent, var(--eu-salon) 20% 80%, transparent)`, opacité .8 + halo 12 px à 40 %. Affiché seulement en contexte Salon.

### 5.6 Barre de lecture `.eu-player-bar`
Grille `minmax(220px,1fr) minmax(360px,560px) minmax(220px,1fr)`, padding 8 12.
- `__now` : pochette 52 (`--eu-r-sm`, clic → plein écran), titre `--eu-type-strong`, artiste 13 `--eu-text-2` (liens artiste / album), cœur 32. En Salon : avatar 18 px « ajouté par » posé en bas à droite de la pochette (anneau 2 px, info-bulle
  « Ajouté par Léa »).
- `__controls` : ligne 1 (36 px) aléatoire 32 · précédent 36 · lecture 40 · suivant 36 · répéter 32 (cycle désactivé → toute la file → ce morceau, ce dernier marqué « 1 ») ; ligne 2 (16 px) temps 11/500 tabulaire · `.eu-slider` · durée.
- `__extras` : `.eu-output-btn` (pilule 32 px, icône de la sortie + nom court, 160 px max ; en Salon pilule `--eu-salon-soft`), `ListMusic` (À suivre), `MicVocal` (Paroles), volume (`Volume2` + curseur 96 px), `Maximize2` (plein écran).
- Mode haut : « LCD » `.eu-player-bar__lcd` (fond `--eu-fill-1`, rayon 12, pochette 40, titre 13/600 et artiste 12 centrés, progression 3 px sur le bord bas, temps au survol).

| État | Attribut | Rendu |
|---|---|---|
| contexte Salon | `data-context="salon"` | contour intérieur 1 px `--eu-salon` à 55 % ; étiquette `__tag` « SALON » (10 px, 700, .12em, pilule `--eu-salon` / `--eu-salon-contrast`, à -9 px du haut, 16 px de la gauche) |
| lecture / pause | `data-state="playing|paused"` | icône Play/Pause, égaliseur figé en pause |
| chargement | `data-state="loading|buffering"` | arc animé autour du bouton lecture |
| rien en cours | `data-state="idle"` | pochette `.eu-cover-generated[data-kind="empty"]`, « Rien en lecture » `--eu-text-3`, contrôles désactivés |
| erreur | `data-state="error"` | « Lecture impossible » `--eu-danger` + bouton ghost « Réessayer » |
| sortie du Salon hors ligne | `data-output-state="offline|busy"` | barre hachurée à 45° (8 %), lecture désactivée, chip central « En attente de l'enceinte » |
| droits limités (Salon) | selon `SessionPermissions` | aléatoire et répéter remplacés par `SmilePlus` (Réagir) ; Suivant → `.eu-vote-skip` si vote actif ; pause, progression, volume désactivés sans `playback` (info-bulle « Réservé aux admins ») |

### 5.7 Ligne de morceau `.eu-track-row` (dans `.eu-track-list`, `role="grid"`)
Hauteur `--eu-row-h` (album) ou `--eu-row-h-art` (avec vignette `--eu-thumb`), rayon `--eu-r-sm`, padding 0 12. Colonnes : `n° 40` · `vignette` (option) · `titre + badge E` (4fr) · `artiste` (option) · `album 3fr` (≥ 1100 px) ·
`ajouté par 28` (file, playlist collaborative) · `ajouté le 112` · `♡ 32` · `durée 56` (droite, tabulaire) · `⋯ 32`. Badge explicite `.eu-badge-explicit` : 16×16, « E » 10/700, `--eu-fill-3`, rayon 4, `aria-label="Explicite"`.

| État | Attribut | Rendu |
|---|---|---|
| survol | `:hover` | `--eu-fill-2` ; le n° devient `Play` (Perso) ou `ListPlus` « Ajouter au Salon » (Salon) ; ♡ et ⋯ passent de 0 à 1 (120 ms) |
| focus clavier | `:focus-visible` | mêmes boutons visibles + anneau intérieur |
| sélectionnée | `aria-selected="true"` | `--eu-accent-soft` (Ctrl / Maj pour la multi-sélection) |
| en cours | `data-playing="true"` | égaliseur 3 barres (3×12 px, accent ; `--eu-salon` en Salon) à la place du n°, titre `--eu-accent-text` |
| en cours, en pause | `data-playing="paused"` | barres figées à 40 / 80 / 60 % |
| déjà dans le Salon | `data-in-salon="true"` | icône `ListChecks` 14 px `--eu-salon` après le titre, info-bulle « Déjà dans la file du Salon · ajouté par Hugo » |
| indisponible | `data-unavailable="true"` | texte `--eu-text-4`, icône `FileX2`, info-bulle « Fichier introuvable sur le serveur » |
| déplacée | `data-dragging="true"` | opacité .4 à l'emplacement d'origine |
| cible de dépôt | `data-drop="before|after"` | trait 2 px accent (`--eu-salon` en Salon) + pastille 6 px à gauche, en `box-shadow` (aucun reflow) |

Vignettes `?size=96`, chargées dans la fenêtre virtuelle, fondu 150 ms ; en attendant, la case prend `colors.dark` de l'album.

### 5.8 Carte `.eu-card[data-kind="album|artist|playlist|generated"]`
Grille `repeat(auto-fill, minmax(var(--eu-card-min), 1fr))`, gouttière `--eu-grid-gap`. Pochette carrée `--eu-cover-radius` (artiste : cercle, texte centré), titre `--eu-type-row` 600 et sous-titre `--eu-type-meta` `--eu-text-2` sur une ligne chacun.
Survol : pochette `translateY(-3px)` + `--eu-shadow-2` (150 ms) ; `.eu-card__play` (cercle 44, en bas à droite, retrait 10) `opacity 0→1`, `scale(.9→1)` — en Salon icône `ListPlus`, `aria-label` « Ajouter « {titre} » au Salon » ; bouton ⋯ de 28 px
en verre en haut à droite. Focus clavier = mêmes boutons. Pressé `scale(.98)`. Playlist sans pochette : mosaïque 2×2 des 4 premières pochettes (`coverIds`), séparées par 1 px de `--eu-bg`.

### 5.9 Héros et panneau de liste
- `.eu-hero` : grille `[pochette] [infos]`, espacement 28, padding 72 0 28. Pochette clamp(168px, 18vw, 232px), `--eu-hero-cover-radius`, `--eu-shadow-art`, clic → visionneuse. Infos alignées en bas : `__label` (« ALBUM »), `__title`
  (`--eu-type-hero`), `__subtitle` (artiste 18/600 `--eu-accent-text`, lien), `__meta` (chips meta). `__actions` 20 px plus bas : à gauche Lire / Ajouter au Salon + Aléatoire (+ cœur, ⋯) ; à droite « Rechercher dans l'album » (220 px, Ctrl+F) et tri.
- `.eu-list-panel` : `--eu-panel-bg` (+ flou chrome), `--eu-island-radius`, padding 6 ; en-tête de colonnes collant (`top: 56px`, 32 px, `--eu-type-label` `--eu-text-3`, `aria-sort`) ; intercalaire `.eu-disc-divider` « DISQUE 2 » (32 px) ; pied
  « 14 morceaux · 40 min 27 s » en 12 `--eu-text-3`.

### 5.10 Panneau droit et file
- `.eu-side-panel[data-tab="queue|history|lyrics|activity"]` : en-tête 48 px = `.eu-segmented` (« À suivre », « Historique », « Paroles », « Activité » en Salon seulement) + Fermer. En Salon, l'onglet s'intitule « File du Salon » et l'en-tête porte
  « À SUIVRE · SALON ».
- Contenu « À suivre » : carte « En cours » (pochette 56 ; en Salon ajouté par + réactions) → section « Ensuite » (les « Lire ensuite », bouton « Effacer ») → « À suivre depuis {source} » (perso) ou « File du Salon » → interrupteur « Lecture automatique ».
- `.eu-queue-item` : hauteur `--eu-row-h-art` ; poignée `GripVertical` au survol (si droit `reorder`) · pochette 40 · titre et artiste · `.eu-added-by` (avatar 24 + prénom 12 px, « Toi » pour soi, « Lecture auto » pour `origin: 'autoplay'`) · durée · ⋯.
  `data-mine="true"` : liseré gauche 2 px à la couleur de ton profil ; `data-origin="autoplay"` : `--eu-text-3`, icône `Sparkles`. `[data-history]` : opacité .6.
- `.eu-fair-round` (file équitable) : séparateur 28 px `--eu-border` + étiquette « TOUR 2 · Léa, Hugo, Kinam ».

### 5.11 Composants du Salon
- `.eu-presence` / `.eu-avatar-stack` : avatars 20 / 24 / 32, chevauchement -6, anneau 2 px `--eu-bg-elevated`, 3 max + « +N » ; clic → popover 300 px « À L'ÉCOUTE DANS LE SALON (4) » (avatar 32, nom, appareil « Téléphone » / « PC », « a ajouté 4
  morceaux ») puis « EN LIGNE AILLEURS » (« Hugo · écoute perso », sans autre détail). Une personne sur 2 appareils compte une fois ; la sortie n'est pas comptée. L'hôte porte un badge `Speaker` 12 px.
- `.eu-vote-skip` : pilule 36 px `SkipForward` + « Passer » + compteur « 2/3 » (`skipVotes.length` / `skipVotesNeeded`), anneau SVG 2 px `--eu-salon` (`stroke-dashoffset`, 300 ms) ; `aria-pressed` une fois voté, second clic retire le vote ; info-bulle
  avec les avatars des votants. Les admins voient « Passer » direct (§7.4).
- `.eu-reactions` : 6 boutons ronds 40 px `--eu-fill-1` (survol `scale(1.1)`) = `REACTIONS` du code partagé : feu (U+1F525) « Ça chauffe », cœur (U+2764) « J'adore », rire (U+1F602) « Trop drôle », danse (U+1F57A) « Ça danse », applaudissements
  (U+1F44F) « Bravo », dodo (U+1F634) « Bof ». 1 réaction / 1,5 s par appareil (limite serveur) ; chaque réaction lance une `.eu-reaction` depuis la pochette en cours.
- `.eu-host-status[data-status="ok|offline|sink-lost|busy|connecting"]` : point + « PC du salon · Hisense · connectée » / « hors ligne depuis 2 min ».

### 5.12 Surcouches
- **Menu** `.eu-menu` (`role="menu"`) : 220–320 px, padding 6, `--eu-menu-radius`, `--eu-overlay-bg` + flou overlay, `--eu-shadow-3`. `.eu-menu__item` 32 px (28 en compacte), icône 16 `--eu-text-2`, libellé `--eu-type-row` 13 px, raccourci
  `kbd` 12 `--eu-text-3` à droite, chevron de sous-menu. États : survol / focus `--eu-fill-3` ; `data-default` libellé 600 + icône accent ; `data-danger` texte `--eu-danger` ; `aria-disabled` `--eu-text-4` + raison en info-bulle. `.eu-menu__separator`
  1 px (marges 6 4), `.eu-menu__label` 10 px. Sous-menu après 120 ms ou →, retournement auto, 8 px de marge à l'écran.
- **Dialogue** `.eu-dialog` (`<dialog>` modal) : 440 px (`md` 560, `lg` 720), `--eu-r-xl`, padding 24, `--eu-bg-elevated`, `--eu-shadow-4` ; titre `--eu-type-dialog`, corps 14/20 `--eu-text-2`, boutons à droite (écart 8) ; voile `.eu-scrim`
  `--eu-scrim` + flou 8 px. Piège de focus ; Échap = Annuler ; focus initial sur l'action **non destructive**.
- **Toast** `.eu-toast[data-kind="activity|success|warning|error"]` : pile `.eu-toast-stack` centrée en bas, 16 px au-dessus de la barre de lecture, 3 visibles max ; 44 px (56 avec description), 240–440 px, rayon 12, `--eu-overlay-bg` ; avatar ou icône 20,
  message 13/600, action ghost. 4 s (6 s avec action), pause au survol. `role="status"` (`alert` pour les erreurs). Fusion : même personne + même type en moins de 4 s (« Léa a ajouté 3 morceaux »). Mode « Discret » : seulement ce qui te
  concerne (ton morceau passe, refus, pannes).
- **Info-bulle** `.eu-tooltip` : délai 500 ms (0 si une bulle vient d'être affichée), 12/500, padding 4 8, rayon `--eu-r-xs`, raccourci en `--eu-text-3`.

### 5.13 Divers
- **Avatar** `.eu-avatar[data-size="16|20|24|32|40|64|96"]` : cercle couleur du profil, emoji à 55 % ou initiale (Bricolage 700,
  #111 ou #fff selon le meilleur contraste). 12 couleurs : #ff6b6b #ff9f43 #feca57 #1dd1a1 #10ac84 #48dbfb #2e86de #5f27cd
  #a29bfe #ff7eb6 #c8d6e5 #8395a7. Badge admin : cadenas 12 px.
- **État vide** `.eu-empty` : colonne 380 px max centrée, icône 28 dans un cercle 64 `--eu-fill-2`, titre `--eu-type-dialog`, texte 14 `--eu-text-2`, un bouton primaire.
- **Squelette** `.eu-skeleton` : `--eu-fill-2` + reflet 1200 ms, affiché seulement après 150 ms d'attente.
- **Pochette générée** `.eu-cover-generated[data-kind="favorites|recent|salon|empty"]` : 100 % CSS, deux `radial-gradient` de `--eu-gen-hue` (favoris #ff4f7b, récents #5ab0ff, salon `--eu-salon`) sur `--eu-bg`, glyphe lucide blanc à 80 % (`Heart`,
  `Clock`, `Speaker`, `ListMusic`) à 40 % de la taille.
- **Bandeau** `.eu-banner[data-kind="info|warning|error"]` : 36 px sous la barre de titre, icône, texte, action (« Réessayer »).

---

## 6. Vues

Structure commune : `.eu-page[data-route="…"]` > `.eu-page-header` (titre `--eu-type-page` + actions à droite, 64 px, marge basse 16) ou `.eu-hero` > contenu (grille ou liste virtualisée). Changement de vue : §9.

### 6.0 Coque mobile (web < 720 px)
- **Barre du haut** `.eu-mobile-topbar` 52 px : grand titre 28/800 qui se réduit à 17/700 au défilement, pastille de contexte compacte (« SALON » / « PERSO »), avatar 28 (→ profil et réglages). Pas de barre de titre ni de contrôles de fenêtre.
- **Barre d'onglets** `.eu-tabbar` 56 px + `env(safe-area-inset-bottom)` : Accueil · Salon · Rechercher · Bibliothèque ; icônes 22, libellés 10/600, onglet actif `--eu-accent-text` (`--eu-salon` pour l'onglet Salon en contexte Salon).
- **Mini-lecteur** `.eu-mini-player` 64 px, flottant à 8 px au-dessus des onglets, marges 8, rayon 16, verre : pochette 44, titre/artiste, Lecture 40 (en Salon : vote ou `ListPlus`), progression 2 px sur le bord bas, liseré violet 2 px en Salon.
  Tap ou glisser vers le haut → feuille lecteur (§6.14 mobile).
- **Contexte par défaut** : Salon si une sortie du Salon est en ligne (le téléphone est une télécommande, aucun son), sinon Écoute perso (« Ce téléphone », lecture HTML5 + Media Session ; prévenir qu'iOS peut couper le son en arrière-plan).
- Menus contextuels → feuilles d'actions `.eu-sheet` (poignée 36×4, en-tête pochette 48 + titre, items 52 px), appui long 450 ms + `navigator.vibrate(10)`. Cibles ≥ 44×44, lignes 56 px. Fond de pochette statique, flou plafonné à 20 px.
- Tablette (720–959 px) : rail 72 px, barre de lecture en bas, panneau droit superposé.

### 6.1 Accueil (`home`)
**Desktop**
- Salutation `--eu-type-display` : « Bonjour, Kinam » (5 h–18 h), « Bonsoir, Kinam » ensuite.
- **Carte Salon en direct** `.eu-salon-banner` (si le Salon joue) : pleine largeur, 160 px, `--eu-panel-bg`, liseré gauche 3 px `--eu-salon` ; pochette 112, « SALON · EN DIRECT », titre et artiste, « Ajouté par Léa », présence, boutons « Rejoindre le
  Salon » (Perso) ou « Ouvrir le Salon » (Salon) + « Ajouter des morceaux ». Salon vide : « Le Salon est calme. Ajoute un morceau pour lancer la musique sur Hisense. » Sortie hors ligne : variante `--eu-warning`.
- Étagères `.eu-shelf` (défilement horizontal par carte avec scroll-snap, flèches de verre 32 px au survol ; Tab entre dans l'étagère, ←/→ s'y déplacent), d'après `HomeFeed` : « Écoutés récemment » (`recentlyPlayed`), « Ajouts récents »,
  « Tes favoris » (`favorites`), « Les plus écoutés » (`mostPlayed`, lignes 2 colonnes × 4), « Tes artistes » (`topArtists`, cercles), « À redécouvrir » (`rediscover`), « Au hasard » (`randomAlbums`, bouton `RefreshCw`).

**Mobile** : salutation 28/800, carte Salon pleine largeur (pochette 72), étagères en cartes de 140 px, « Les plus écoutés » en liste de 4.

### 6.2 Salon (`salon`) — vue phare
**Desktop**
- **En-tête collant** : « Salon » (`--eu-type-hero`) ; puce d'état `.eu-salon-status` « EN DIRECT » (point qui pulse) / « EN PAUSE » / « ENCEINTE HORS LIGNE » ; puce de sortie « Hisense · via PC du salon » (`.eu-host-status`) ; présence ;
  bouton `glass` « Inviter » (`QrCode`) ; ⋯ (§8.1, objet « Salon »).
- **≥ 1200 px, 2 colonnes** :
  - gauche (minmax(320px, 400px)) carte « En cours » `.eu-salon-now` : pochette carrée 100 % (360 max, rayon 16, `--eu-shadow-art`) sur laquelle s'envolent les réactions ; titre 22/700, artiste, « Ajouté par ◉ Léa · il y a 3 min » ;
    progression (lecture seule sans droit) ; contrôles autorisés (Précédent · Lecture/Pause · Passer ou Voter pour passer) ; barre `.eu-reactions` ; volume du Salon (si droit `playback` et sortie avec volume).
  - droite : onglets « File (12) » · « Historique » · « Activité ».
- **File** : champ `.eu-salon-add` 40 px « Ajouter à la file… » (Ctrl+K dans cette vue) avec résultats instantanés — bouton `+` par ligne, Entrée ajoute, la liste reste ouverte pour enchaîner, compteur « 3 ajoutés » ; puis liste virtualisée
  `.eu-queue` (réordonnable selon `reorder`, Alt+↑/↓) ; pied « 12 morceaux · 41 min · ta part : 3 ». File équitable active : bandeau « File équitable : on alterne entre les personnes » + séparateurs `.eu-fair-round`.
  Lecture automatique : entrées `origin: 'autoplay'` en fin de file sous « ENSUITE, EN LECTURE AUTO ».
- **Historique** : morceaux joués (50 max) avec ajouté par et réactions reçues (« feu ×4 »), bouton « Rajouter à la file », action « Enregistrer la soirée en playlist » (nom proposé « Salon du 29 nov. »).
- **Activité** : fil horodaté `.eu-activity` (« 21:42 · Léa a ajouté « TV » »), puces Tout / Ajouts / Votes / Réactions / Arrivées.
- **< 1200 px** : une colonne ; carte « En cours » compacte (pochette 120 à gauche), onglets dessous.
- **États** : pas encore dans le Salon → bandeau « Tu écoutes en perso. » + « Rejoindre le Salon » ; sortie hors ligne → bandeau warning + « Passer sur JBL Link Music » (si droit `output`) ; file vide → `.eu-empty` (§10.4) ; aucune sortie choisie →
  « Choisis où le Salon doit jouer » + liste des sorties en ligne.

**Mobile** (la télécommande) : carte « En cours » (pochette 64 % de la largeur), bouton Voter pour passer 48 px, barre de réactions collante (boutons 44), file dessous ; pilule flottante « Ajouter des morceaux » 48 px au-dessus des onglets → feuille de
recherche (Entrée ajoute, la feuille reste ouverte, compteur) ; balayer un de ses morceaux vers la gauche = « Retirer » ; appui long = feuille d'actions ou réordonnancement (si droit).

### 6.3 Mode Enceinte — écran de l'hôte (`kiosk`)
**Desktop** (PC du salon, éventuellement relié à une TV) :
- `.eu-kiosk` plein écran : fond pochette (dérive), à gauche pochette `min(46vh, 480px)`, titre `--eu-type-display`, artiste, « Ajouté par ◉ Léa » 20 px ; à droite « ENSUITE » avec 3 morceaux et avatars ; en bas à droite QR 180 px « Scanne pour
  piloter le Salon » + `http://192.168.1.67:4747` en clair ; réactions en grand ; fil d'activité d'une ligne en bas ; état de sortie « Sortie : Hisense Party Rocket 160 (Bluetooth) · connectée ».
- Contrôles et curseur masqués après 3 s sans souris. Échap revient à l'appli **sans arrêter le Salon**.
- `.eu-host-banner` (40 px, haut de la barre latérale, hors kiosque) : « MODE ENCEINTE · Hisense connectée » + point d'état.
- Pendant le Mode Enceinte, l'écoute perso de ce PC est désactivée (ARCHITECTURE §6) : « Ce PC » apparaît désactivé dans le sélecteur avec la raison.

**Mobile** : Mode Enceinte web expérimental, même écran en portrait (pochette 70vw, QR masqué).

### 6.4 Recherche (`search`)
**Desktop**
- Champ 44 px, focus auto, placeholder « Artistes, albums, morceaux… » ; Ctrl+K y mène depuis partout ; requête serveur FTS (`/api/search`) avec anti-rebond de 150 ms.
- Avant saisie : « Recherches récentes » (chips avec ✕, 10 max) et « Parcourir par genre » (tuiles 2:1, mosaïque `coverIds`).
- Résultats : chips Tout · Morceaux · Albums · Artistes · Playlists ; « Meilleur résultat » (carte 360×200, pochette 96, nom 24/800, type, bouton Lire ou Ajouter au Salon) + 4 morceaux à côté ; puis étagères ; terme trouvé en 600.
- En Salon : chaque ligne affiche un bouton `+` permanent « Ajouter au Salon ».
- Clavier : ↓ du champ vers les résultats, Entrée = action par défaut du contexte sur l'élément focalisé, Échap revient au champ.

**Mobile** : champ collant sous la barre du haut, résultats en liste continue, filtres en chips défilantes.

### 6.5 Albums (`albums`)
**Desktop** : « Albums » + compteur (« 812 albums », 13 `--eu-text-2`) ; tri « Ajout récent · Titre · Artiste · Année » ; bascule grille / liste (`LayoutGrid` / `List`) ; champ « Filtrer » 200 px (Ctrl+F). Grille virtualisée par rangées (§5.8),
index A–Z collant à droite (16 px de large, lettres 10/700, saut au clic ou au glisser). Vue liste : lignes 56 px (pochette 40, titre, artiste, année, nombre de morceaux). Saisie au clavier : saut au titre.

**Mobile** : grille 2 colonnes (gap 16), tri dans le menu ⋯ de la barre du haut.

### 6.6 Album (`album`) — page de référence
**Desktop**
- Héros §5.9 : « ALBUM » (« COMPILATION » si `isCompilation`), titre, artiste (lien), chips « 2026 » · « 14 morceaux · 40 min 27 s » · genre. Actions : Lire (`primary`) ou `.eu-split-btn` Ajouter au Salon (`salon`) · Aléatoire · cœur · ⋯ ; à droite
  « Rechercher dans l'album » (filtre local) et tri (ordre de l'album / titre).
- Liste dans `.eu-list-panel` sans vignettes : `# 40 (droite) | Titre 1fr | Artiste (compilations) | Durée 56 | ⋯ 32`, intercalaires « DISQUE 2 ».
- Pied 12 `--eu-text-3` : « Sorti en 2026 · 14 morceaux, 40 minutes · Ajouté le 12 nov. 2026 », puis étagère « Plus de {artiste} » et « Dans le même style » (même genre). Le fond se fond vers la palette de l'album (900 ms).

**Mobile** : pochette centrée 64vw, titre 24/800, boutons pleine largeur (Lire / Ajouter au Salon + Aléatoire), lignes 52 px.

### 6.7 Artistes (`artists`)
**Desktop** : maître-détail façon Apple Music. Colonne gauche 280 px : champ « Filtrer les artistes », liste virtualisée de 52 px (avatar rond 36 = pochette de l'album le plus récent, nom 14/500) ; ↑/↓ met à jour le détail après 150 ms. Colonne
droite : page Artiste (§6.8). Bascule « Grille » (cercles de 160 px, index A–Z).

**Mobile** : liste A–Z avec sections collantes → page Artiste.

### 6.8 Artiste (`artist`)
**Desktop** : bannière 320 px sous la barre de titre (mosaïque floue de ses pochettes agrandie à 120 %, dégradé bas vers `--eu-bg`) ; nom `--eu-type-display` en bas à gauche ; boutons Lire / Ajouter au Salon (10 populaires) + Aléatoire.
Sections : « Populaires » (`topTracks`, 2 colonnes × 5 à partir de 1400 px, écoutes de la famille en `--eu-text-3`) · « Albums » · « Apparaît sur » (`appearsOn`).

**Mobile** : bannière 240 px, populaires sur 1 colonne (5), étagères.

### 6.9 Morceaux (`songs`)
**Desktop** : « Morceaux » + « 10 482 morceaux · 28 j 4 h » ; champ « Filtrer les morceaux » 240 px (filtre `q`, Ctrl+F) ; bouton « Colonnes ». Tableau virtualisé : en-tête collant 36 px, colonnes triables (clic, flèche 12 px, `aria-sort`) et
redimensionnables (séparateur 4 px, largeurs mémorisées) : Titre (vignette 32) · Artiste · Album · Genre · Année · Durée · Écoutes · Ajouté le. Tri par défaut « Ajouté le », décroissant. Multi-sélection (Ctrl/Maj + clic, Ctrl+A, Maj+↑/↓) →
`.eu-selection-bar` : pilule de verre 48 px flottant au-dessus de la barre de lecture « 3 sélectionnés · Lire (ou Ajouter au Salon) · Lire ensuite · Ajouter à une playlist · Supprimer… (admin) · ✕ ». Overscan 8 lignes, < 60 lignes dans le DOM.

**Mobile** : lignes 56 px (vignette + 2 lignes), colonnes masquées, tri et filtre dans une feuille.

### 6.10 Playlists (`playlists`)
**Desktop** : grille façon Liner ; 1re tuile « Nouvelle playlist » (bordure pointillée 2 px, `Plus`), puis « Favoris » (`.eu-cover-generated[data-kind="favorites"]`), puis les playlists (mosaïque 2×2, avatar du propriétaire 20 px en badge,
icône `Users` si collaborative). Chips « Toutes · Les miennes · Famille · Collaboratives ». **Arbitrage** : pas de dossiers de playlists (absents du modèle `Playlist` ; la barre latérale reste une liste plate triable).

**Mobile** : liste de 64 px (mosaïque 48, nom, « par Léa · 34 morceaux »).

### 6.11 Playlist (`playlist`)
**Desktop** : héros comme l'Album, « PLAYLIST » ; titre modifiable en ligne par le propriétaire (clic ou F2, Entrée valide, Échap annule) ; description sur 2 lignes (« Ajouter une description ») ; « par ◉ Léa · 34 morceaux · 2 h 10 min » ;
interrupteur « Collaborative » (propriétaire). Actions : Lire / Ajouter au Salon · Aléatoire · « Tout envoyer au Salon » · ⋯. Colonnes : `# | Titre + artiste (vignette 40, 2 lignes) | Album | Ajouté par (si collaborative) | Ajouté le | Durée | ⋯`,
lignes `--eu-row-h-art`. Réordonner par glisser seulement en tri « Ordre de la playlist » (sinon info-bulle « Trie par ordre de la playlist pour réordonner »), par le propriétaire ou tout le monde si collaborative. En bas : « Suggestions » (5 morceaux du
même genre, bouton `+`).

**Mobile** : en-tête compact, réordonnancement par appui long sur la poignée.

### 6.12 Favoris (`favorites`)
**Desktop** : propre à chaque profil ; héros `.eu-cover-generated[data-kind="favorites"]` ; liste façon Morceaux triée par date du cœur (décroissant) ; « Tout lire » / « Tout ajouter au Salon ». **Mobile** : liste 56 px, bouton « Tout lire » pleine largeur.

### 6.13 Ajouts récents (`recent`)
**Desktop** : sections « Aujourd'hui · Cette semaine · Ce mois-ci · Plus ancien » ; grille d'albums avec pastille « Nouveau » (étiquette sur `--eu-accent`, 7 jours) ; envois et analyse en cours en tête (cartes squelettes + « Analyse… 128 sur 400
fichiers », barre 3 px). Bascule « Albums / Morceaux ». **Mobile** : liste groupée par section, bandeau d'analyse collant.

### 6.14 Plein écran + paroles (`fullscreen`)
**Desktop**
- Ouverture : clic sur la pochette de la barre de lecture ou Ctrl+Maj+L ; View Transition `view-transition-name: eu-now-art` (420 ms, §9). F11 bascule en plein écran système. Fond : morceau en cours, garde L ≤ .32, dérive active (OLED : pochette nette
  sur noir, sans fond flou).
- **Barre du haut** `.eu-fullscreen__top` (56 px, zone de drag) : `ChevronDown` « Réduire le lecteur » (Échap) + pastille de contexte ; au centre `.eu-lyrics-offset` « Synchro · +0,0 s [−] [+] » (pas de 0,1 s, mémorisé par morceau, visible au survol) ;
  à droite bascules « Paroles », « File », contrôles de fenêtre.
- **Colonne gauche** (≥ 1100 px : 40 %, 520 px max, centrée verticalement) : pochette `min(42vh, 440px)`, rayon 16, `--eu-shadow-4` ; titre 24/700, artiste 16 `--eu-text-2` (liens), cœur dans un cercle 40 + ⋯ ; progression de la largeur de
  la pochette ; contrôles 36 / 44 / **64** / 44 / 36 ; volume 160 px ; pilule de sortie. En Salon : chip « Ajouté par ◉ Léa », réactions et vote sous les contrôles, réactions qui s'envolent de la pochette.
- **Colonne droite** `.eu-lyrics` (padding 35vh haut, 50vh bas) : lignes `.eu-lyrics__line` en `--eu-type-lyrics`, alignées à gauche, écart 0,6em. Ligne active `[data-active]` : `--eu-text-1`, `scale(1)`, `transform-origin: left`. Autres : opacité
  `max(.22, .42 - .06 × (distance - 1))`, `scale(.96)`, flou de profondeur `min(distance × .6px, 2.4px)` (désactivable). La ligne active est tenue à 36 % de la hauteur (défilement 600 ms). Chœurs entre parenthèses en `--eu-type-lyrics-bg`.
  Interlude > 5 s : `.eu-lyrics__interlude` (3 points qui respirent). Molette ou glisser : suivi suspendu 4 s puis pilule « Revenir à la ligne en cours ». Clic sur une ligne : aller à ce moment (en Salon : droit `playback`, sinon info-bulle).
- Paroles non synchronisées (`plain`) : texte statique 24/34 + étiquette « PAROLES NON SYNCHRONISÉES ». Sans paroles : §10.4, et la colonne affiche les 5 prochains morceaux.
- Souris immobile 3 s : chrome et curseur masqués (fondu 400 ms). Sous 1100 px : une colonne (en-tête pochette 96, paroles dessous).

**Mobile** : feuille `.eu-sheet[data-kind="player"]` plein écran (glisser vers le haut 320 ms ; vers le bas > 120 px ou 0,5 px/ms ferme), onglets « Lecture · Paroles · File » ; pochette `min(86vw, 360px)`, contrôles 56 px, paroles 26 px (ligne
active à 30 %), réactions en barre de 6 boutons 44 px en contexte Salon.

### 6.15 Réglages (`settings`)
**Desktop** : navigation `.eu-settings__nav` 200 px — Général · Apparence · Mods · Lecture · Stockage · Salon et permissions · Enceintes · Profils · Raccourcis · À propos — puis contenu 720 px max. Les sections admin portent un cadenas et demandent le PIN.
`.eu-setting-group` (panneau de lignes) ; `.eu-setting-row` 56 px min : libellé 14/500, aide 13 `--eu-text-3`, contrôle à droite.
- **Général** : adresse du serveur (`http://192.168.1.67:4747`, « Tester »), « Demander « Qui écoute ? » au démarrage », « Fermer réduit dans la zone de notification », « Lancer au démarrage de Windows », mises à jour (« Eundem 0.2.0 est
  disponible · Installer et redémarrer »).
- **Apparence** : cartes de thème `.eu-theme-card` 160×100 (mini-interface CSS qui lit les tokens du thème, pas une image) : Verre, Pomme, Émeraude, OLED, Nocturne, puis thèmes des mods et thèmes perso ; anneau 2 px accent sur l'actif ;
  « Nouveau thème… » (duplique le thème actif) ouvre l'**éditeur** `.eu-theme-editor`, tiroir de 380 px à droite, l'appli réelle servant d'aperçu en direct :
  - Couleurs : « Accent » (pastilles, hex, interrupteur « Tirer de la pochette ») ; « Fond » (segmenté Pochette floue / Dégradé / Uni / Image, puis « Flou » 0–120 px, « Assombrissement » 0–80 %) ; « Le fond suit » (la page / le morceau en cours).
  - Verre : « Intensité du verre » 0–100 % ; « Économie d'effets ».
  - Forme : « Rayons » 0–150 % ; « Densité » Compacte / Confortable.
  - Typographie : « Police du texte » (Inter / Système / polices des mods), « Police des titres » (Bricolage Grotesque / Inter).
  - Disposition : « Barre latérale » Complète / Icônes seules ; « Barre de lecture » Flottante en bas / En haut (façon Apple Music).
  - Mouvement : « Animations » Système / Complètes / Réduites ; « Mouvement du fond » ; « Flou de profondeur des paroles ».
  - Contrôle de contraste en direct : « Contraste insuffisant (3,2:1) : le texte des boutons passera en noir. » (correction auto).
  - Pied : « Exporter », « Importer… », « Réinitialiser », « Enregistrer » (format `ThemeDefinition`, §11.5).
- **Mods** : « Ouvrir le dossier des mods », « Tout recharger » (Ctrl+Maj+R), interrupteur « Rechargement à chaud », « Installer depuis un dossier ou un .zip… », « Mode sans échec » ; carte `.eu-mod-card` par mod (aperçu, nom, version, auteur, badges
  « Thème » / « CSS » / « Script », interrupteur, « Recharger », « Ouvrir le dossier », « Supprimer ») ; erreur : bordure `--eu-danger` + « Voir l'erreur ». Activer un mod avec script ouvre une confirmation (§10.5).
- **Lecture** : fondu enchaîné perso 0–12 s, « Lecture automatique quand ma file est vide », touches multimédia « Pilotent : ma lecture perso / le contexte actif ».
- **Stockage** (admin) : carte `.eu-storage-zone` par zone (nom « Musique », chemin `/srv/musique`, indication d'accès `\\192.168.1.67\kinam\Musique` en `--eu-font-mono` + « Copier », statut `ok|missing|unreadable|scanning|disabled`,
  « 10 482 morceaux · 64 Go · 1,2 To libres », « Dernière analyse il y a 3 min », « Analyser maintenant », « Modifier », « Retirer… ») ; radio « Zone d'envoi par défaut » ; interrupteur « Ranger les envois (Artiste/Album/NN Titre) » ; « Analyse
  automatique : toutes les 10 min » (0 = désactivée) ; « Seuls les admins peuvent envoyer des fichiers » ; « Taille max d'un fichier : 1024 Mo » ; progression « Nouveaux 12 · Modifiés 3 · Retirés 0 · Erreurs 1 (voir) » ; « Ajouter une zone… »
  (explorateur de dossiers du serveur).
- **Salon et permissions** (admin) : matrice `.eu-permission-matrix` (§7.5), vote pour passer (interrupteur + seuil 10–100 %, défaut 50 %), « File équitable », « Lecture automatique quand la file est vide », « Fondu enchaîné du Salon » 0–12 s,
  « Confirmer avant d'interrompre » (verrouillé sur oui pour les non-admins).
- **Enceintes** : schéma « Téléphones et PC → Serveur → PC du salon → Hisense » ; cartes `.eu-speaker-card` des sorties (`OutputDevice` : nom, type « Mode Enceinte » / « Agent » / « Chromecast », hôte, état, « Tester » = carillon 2 s,
  « Renommer », « Oublier » pour les Cast) ; « Rechercher des enceintes Cast » ; « Ajouter par adresse IP… ». Bloc **Mode Enceinte (ce PC)** : interrupteur « Faire de ce PC l'enceinte du Salon » ; « Sortie audio » (liste
  `enumerateDevices`, ex. « Hisense Party Rocket 160 (Bluetooth) ») ; « Nom de l'enceinte » (« PC du salon · Hisense ») ; « Latence de l'enceinte » 0–500 ms (pas 10 ; astuce « Bluetooth : souvent 150 à 250 ms »), retranchée de la position
  envoyée au serveur pour que les paroles des autres appareils tombent juste ; « Volume max. de l'enceinte » ; « Activer au démarrage » ; « Empêcher la mise en veille pendant le Salon » (forcé pendant la lecture) ;
  « Protéger la sortie du Mode Enceinte par le PIN admin ».
- **Profils** : grille d'avatars 64 + « Ajouter un profil » ; édition (nom, 12 couleurs, emoji en grille 8×6, aperçu 96) ; admin : « Changer le code admin » (4 à 8 chiffres), « Supprimer le profil… ».
- **Raccourcis** : tableau §8.3 en lecture seule avec champ de recherche. **À propos** : version, serveur, journal.

**Mobile** : Apparence, Profil, Salon (selon droits) et À propos seulement ; Stockage, Mods et Enceintes restent sur desktop.

### 6.16 Qui écoute ? et première configuration (`onboarding`)
**Desktop** : plein écran, carte centrale 520 px, points d'étape 6 px, bande haute de 48 px draggable.
1. **Serveur** (Electron, 1er lancement) : « Bienvenue dans Eundem » ; champ « Adresse du serveur » prérempli `http://192.168.1.67:4747`, « Se connecter » (spinner « Connexion… ») ; erreurs §10.6. Étape sautée sur le web.
2. **Première configuration** (`needsSetup`) : « Crée le premier profil » (prénom, couleur, emoji, code admin 4 à 8 chiffres saisi deux fois, ou « Pas de code ») ; ce profil devient admin.
3. **Qui écoute ?** `.eu-profile-picker` : avatars 96 en grille centrée (gap 32), prénom 15/600, cadenas 16 sur l'admin, focus sur le dernier profil utilisé, carte « Ajouter un profil » (cercle pointillé 2 px + `Plus`). L'admin ouvre `.eu-pin-pad` :
   points 12 px, touches rondes 64 px (pavé 3×4), saisie clavier, secousse en cas d'erreur.
4. **Ce PC et l'enceinte** (Electron) : « Ce PC est-il branché à l'enceinte du Salon ? » — « Non, c'est mon PC » (défaut) / « Oui, c'est le PC du salon » (ouvre la configuration du Mode Enceinte).
5. Trois bulles d'aide au plus : pastille de contexte (« Ici, tu choisis où ça joue : en perso sur ce PC, ou dans le Salon pour tout le monde. »), « Écouter sur », bouton « Ajouter au Salon ».

**Mobile** : arrivée directe sur « Qui écoute ? » (le QR code du Salon mène à `http://192.168.1.67:4747/salon`), avatars 72 en grille de 3, puis vue Salon avec le toast « Bienvenue ! Ajoute un morceau à la file. ».

---

## 7. Session Salon et sorties (règles d'interaction)

### 7.1 Ce qui est faisable avec la Hisense Party Rocket 160
- L'enceinte ne fait ni AirPlay ni Chromecast : elle reçoit **une source à la fois**, en Bluetooth (A2DP) ou par câble AUX. Le modèle « un seul appareil branché, tous les appareils télécommandent » est donc le bon et ne demande aucun matériel en plus.
- **Hôte** (au choix, un seul actif) : le PC du salon avec Eundem en **Mode Enceinte** (cas principal) ; l'**agent sans écran** (`eundem-speaker`, mpv) sur un Raspberry Pi / mini-PC branché en jack ou dongle Bluetooth ; à titre expérimental un appareil
  web en Mode Enceinte. **AUX recommandé** pour un hôte fixe : pas de latence, pas de coupure, pas d'appairage à refaire.
- **Le serveur est la source de vérité** de la file (WebSocket) : PC et téléphones envoient des commandes (ajouter, voter, réagir…), le serveur les valide selon les permissions et envoie l'état désiré à la sortie, qui lit le flux HTTP du serveur.
  Délai commande → son : < 300 ms sur le réseau local (+ latence Bluetooth ≈ 150–250 ms, inaudible sur la musique).
- **JBL Link Music** : enceinte Chromecast pilotée directement par le serveur (CASTV2), sans hôte. Elle peut **recevoir le Salon** à la place de la Hisense (transfert façon Spotify Connect). Pas de lecture synchronisée Hisense + JBL en même temps (latences
  Bluetooth et Cast incompatibles) : **une seule sortie joue le Salon**.
- Points de vigilance affichés par l'interface : veille du PC hôte (bloquée par `powerSaveBlocker` pendant le Salon), perte du Bluetooth (`devicechange` → pause), mise en veille de l'enceinte faute de signal, JBL « occupée » par une autre appli.

### 7.2 Contexte et sortie
**Arbitrage — une seule file commune, une seule sortie à la fois** (liner + jam, conforme au moteur `SessionState.outputId`). La proposition « une file commune par enceinte » (apple) multipliait les Salons pour un gain faible ; l'écoute perso sur la JBL
(jam) est repoussée : elle crée un 3e état d'enceinte (propriétaire, conflits) sans répondre au besoin principal.

| | ÉCOUTE PERSO (`local`) | SALON (`salon`) |
|---|---|---|
| File | privée, sur cet appareil | commune, sur le serveur |
| Sortie | Ce PC / Ce téléphone (périphérique audio au choix via `setSinkId`) | la sortie du Salon : Hisense via l'hôte, agent, ou JBL (Cast) |
| Clic « Lire », Entrée | **lit tout de suite** (la suite = le contexte de la vue) | **ajoute à la file du Salon** + toast avec la position |
| Double-clic | idem | **lit tout de suite pour tout le monde** (`doubleClickTrack` → `playNowSalon` : permission `playNow`, confirmation si d'autres écoutent, sinon toast « Annuler ») |
| Bouton principal des pages | « Lire » (`primary`) | « Ajouter au Salon » (`salon`, bouton partagé) |
| Espace | pause / reprise perso | pause / reprise du Salon **si droit `playback`**, puis toast « Salon en pause · Reprendre » (6 s) |
| Touches multimédia | perso | perso par défaut (réglable : « le contexte actif ») |
| Couleur | `--eu-accent` | `--eu-salon` (liseré, pastille, contour de barre, boutons d'ajout) |

- Libellé combiné partout : `PERSO · Ce PC`, `SALON · Hisense`, `SALON · JBL Link Music`. `data-context` sur `.eu-app`.
- **Passer en Salon** met en pause l'audio perso de cet appareil (toast « Ta lecture perso est en pause »), la file perso est conservée ; **revenir en Perso** n'arrête jamais le Salon (« Retour à l'écoute perso »). Quitter le Salon = revenir en Perso.
- On peut toujours ajouter au Salon depuis le contexte Perso (menu « Ajouter à la file du Salon », Ctrl+Maj+Entrée) sans changer de contexte : toast « Ajouté à la file du Salon · position 4 ».
- **Hôte** : tant que le Mode Enceinte est actif, ce PC n'a pas d'écoute perso (le sélecteur l'indique) ; ses contrôles pilotent le Salon comme n'importe quel appareil, avec les mêmes permissions.
- Téléphone arrivé par le QR : contexte Salon d'office, aucun son local.

### 7.3 Sélecteur « Écouter sur » `.eu-output-picker`
Popover 340 px (`--eu-overlay-bg`, rayon 16, padding 8), ancré à la pastille de contexte ou au bouton de sortie ; Ctrl+Maj+O.
```
ÉCOUTER SUR
SUR CET APPAREIL
 (◉) [Laptop]   Ce PC              Écoute perso · Casque (Realtek USB)        ›
SALON · FILE COMMUNE
 ( ) [Speaker]  Hisense            Via PC du salon · 4 à l'écoute       ● joue ici
 ( ) [Cast]     JBL Link Music     Chromecast · disponible              ●
──────────────────────────────────────────────────────
 Gérer les enceintes…  (Réglages › Enceintes)
```
- Lignes `.eu-output-option` 56 px (`role="menuitemradio"`) : icône 18 dans un cercle 36 `--eu-fill-2` (sélectionnée : fond accent, ou `--eu-salon` pour une sortie du Salon), nom 14/600, état 12 `--eu-text-3`, point à droite (`--eu-success` en ligne,
  `--eu-text-4` hors ligne). Les sorties viennent de `OutputDevice[]` (plusieurs PC en Mode Enceinte possibles).
- « › » sur Ce PC : sous-liste des périphériques audio Windows (`setSinkId`). Sur l'hôte : ligne désactivée « Indisponible : Mode Enceinte actif ».
- Choisir **Ce PC** → contexte Perso. Choisir **la sortie qui joue le Salon** → contexte Salon (rejoindre).
- Choisir **une autre sortie du Salon** (ex. JBL alors que le Salon joue sur Hisense) → deux choix dépliés en ligne : « Rejoindre le Salon (reste sur Hisense) » et « Déplacer le Salon ici… » (droit `output`, puis confirmation §10.5 si
  quelqu'un d'autre écoute). Transfert : l'ancienne sortie se met en pause, la nouvelle reprend à la même position.
- Aucune sortie choisie (`outputState: 'none'`) : choisir une sortie du Salon la désigne directement (droit `output`).
- États affichés : « Hôte hors ligne · la file est conservée », « Enceinte déconnectée de PC du salon », « Occupée par une autre appli » (Cast `busy`), « Introuvable sur le réseau ». Option indisponible : raison en `--eu-warning` à la place de l'état.
- Clavier : ↑/↓, Entrée, Échap. Ouverture 150 ms (`scale(.96→1)` + opacité).

### 7.4 Règles des actions dans le Salon
- **Ajouter** (`enqueue`, `position: 'last'`) : n'interrompt jamais ; si rien ne joue, la lecture démarre. Doublon déjà en file : toast « Déjà dans la file (ajouté par Léa) » + action « Ajouter quand même ».
- **Lire ensuite dans le Salon** (`enqueue`, `position: 'next'`) : met en tête de file, le lot gardant son ordre ; même droit que l'ajout (`enqueue`). File équitable active : l'info-bulle prévient « Passe devant la file équitable ». Glisser un
  morceau sur la carte « En cours » = Lire ensuite.
- **Lire maintenant pour tout le monde** (`playNow`) : droit `playNow`. S'il y a au moins un autre auditeur, dialogue §10.5 avec **« Plutôt en suivant » comme bouton par défaut** (= Lire ensuite) ; seul dans le Salon : exécution directe + toast « Annuler ».
  Même règle pour « Passer à ce morceau » (`jump`) depuis la file.
- **Passer** : vote désactivé → bouton Suivant (droit `playback`). Vote activé → les non-admins **votent** (`voteSkip`), seuil `max(1, ⌈seuil × profils connectés⌉)` ; un second clic retire le vote ; votes remis à zéro à chaque morceau ; seuil atteint →
  toast « « Gestalt » passé par vote (3/4) ». Les admins voient « Passer » direct.
- **Précédent** (droit `playback`) : > 3 s → retour au début, sinon morceau précédent de l'historique.
- **Progression et volume** : droit `playback` ; sinon lecture seule. Volume = celui de la sortie, plafonné par « Volume max. de l'enceinte » de l'hôte.
- **Retirer** (`remove`, `everyone|own|admins`) : retirer le morceau de quelqu'un d'autre ne demande pas de dialogue mais affiche « Tu as retiré « TV » (ajouté par Léa) · Annuler » (6 s ; Annuler = réinsertion à la même place). L'entrée en cours ne se
  retire pas : utiliser Passer.
- **Réordonner** (`reorder`) : poignée, glisser ou Alt+↑/↓ ; `own` = seulement ses propres ajouts (les poignées des autres sont masquées) ; « Mélanger la file » exige `everyone` ou admin.
- **Vider la file** (`clear`, admins par défaut) : confirmation §10.5 ; le morceau en cours continue.
- **File équitable** (`fairQueue`) : chaque ajout « en dernier » s'insère tour par tour (le tour d'une entrée = son rang parmi les entrées du même contributeur) ; affichage en rondes `.eu-fair-round` et toast « Ajouté en position 4 · file équitable ».
- **Lecture automatique** (`autoplay`) : quand la file est vide, le serveur ajoute 3 morceaux proches, marqués « Lecture auto », toujours en fin de file ; chacun peut les retirer.
- **Répéter** (`repeat`) : désactivé / toute la file / ce morceau, droit `playback`.

### 7.5 Permissions (admin) `.eu-permission-matrix`
Une ligne par droit de `SessionPermissions`, un contrôle segmenté par ligne ; un admin (jeton valide) peut toujours tout.

| Droit (`clé`) | Libellé | Choix | Défaut |
|---|---|---|---|
| `enqueue` | Ajouter à la file | Tout le monde / Admins | Tout le monde |
| `reorder` | Réordonner la file | Tout le monde / Ses propres ajouts / Admins | Tout le monde |
| `remove` | Retirer de la file | Tout le monde / Ses propres ajouts / Admins | Tout le monde |
| `playback` | Lecture, pause, passer, précédent, progression, volume | Tout le monde / Admins | Tout le monde |
| `playNow` | Lire maintenant (interrompre) | Tout le monde / Admins | Tout le monde |
| `clear` | Vider la file | Tout le monde / Admins | Admins |
| `output` | Changer l'enceinte du Salon | Tout le monde / Admins | Tout le monde |
| `voteSkip` | Vote pour passer | Désactivé / Activé + seuil | Désactivé, 50 % |

Règle d'affichage : une action non autorisée **reste visible mais désactivée**, avec la raison en info-bulle (« Réservé aux admins (Réglages › Salon et permissions) »), plutôt que cachée.

### 7.6 Présence, activité, réactions
- Présents = connexions identifiées en contexte Salon (`listeners`), une personne comptée une fois, sortie exclue ; la pastille, la vue Salon et le kiosque affichent la même pile.
- Activité : `SessionEvent.text` du serveur, affiché tel quel dans l'onglet Activité ; les toasts d'activité sont fusionnés côté client (4 s) et limités à 1 toutes les 10 s (mode Discret : aucun).
- Réactions : diffusées à tous, envol sur la pochette (vue Salon, plein écran, kiosque), 12 à l'écran au plus puis regroupées « feu ×5 » ; mouvement réduit → compteur en ligne sur la pochette.

### 7.7 Pannes et reprise

| Situation | Détection | Ce que voient les autres | Actions proposées |
|---|---|---|---|
| Sortie du Salon hors ligne (PC éteint, veille, réseau) | WebSocket de la sortie fermé (`outputState: 'offline'`) | pastille « SALON · Hôte hors ligne », barre figée et hachurée, file toujours modifiable | « Passer sur JBL Link Music » (droit `output`) ; retour de la même sortie en moins de 60 s → reprise auto + toast « PC du salon est de retour. Lecture reprise. » |
| Enceinte déconnectée de l'hôte (Bluetooth perdu, enceinte éteinte) | `devicechange` sur l'hôte : la sortie audio choisie disparaît | « ENCEINTE DÉCONNECTÉE », Salon en pause | sur l'hôte : notification Windows + bannière « Rallume l'enceinte ou reconnecte le Bluetooth » + « Réessayer » ; reprise auto si elle revient en moins de 10 min. **Jamais de repli sur les haut-parleurs du PC.** |
| Enceinte en veille faute de signal (fréquent en AUX après une longue pause) | indétectable par le PC : on prévient à la reprise après plus de 10 min de pause | rien | sur l'hôte et chez qui a relancé : « Pas de son ? L'enceinte s'est peut-être mise en veille. Rallume-la. » |
| JBL occupée | Cast `busy` | « Occupée par une autre appli », Salon en pause | « Reprendre sur JBL » (relance l'appli Cast) ou « Revenir sur Hisense » |
| Serveur injoignable (côté appareil) | WebSocket fermé ; reconnexion à 1, 2, 5, 10 puis 30 s | bandeau « Connexion au serveur perdue · nouvelle tentative dans 5 s » | commandes du Salon grisées ; l'écoute perso termine le morceau déjà en mémoire tampon |
| Fichier introuvable | 404 / 503 du flux | toast « « TV » est introuvable sur le serveur : passé. » | ligne marquée indisponible, morceau suivant |
| Quitter l'appli sur l'hôte | fermeture demandée en Mode Enceinte | — | dialogue « Quitter coupera la musique du Salon pour tout le monde. » [Réduire plutôt] (défaut) [Quitter quand même] |

---

## 8. Interactions

### 8.1 Menus contextuels
Ouverture : clic droit, touche Menu, Maj+F10, bouton ⋯ ; appui long 450 ms sur mobile (feuille d'actions, mêmes entrées). « — » = séparateur. Entrée **en gras** = action par défaut (`data-default`). Une entrée non autorisée reste visible, désactivée,
avec sa raison. Sélection multiple : mêmes menus, libellés au pluriel (« Ajouter 3 morceaux au Salon »).

| Objet | Entrées, dans l'ordre |
|---|---|
| Morceau — contexte Perso | **Lire** (Entrée) · Lire ensuite (Maj+Entrée) · Lire en dernier (Alt+Entrée) · — · Ajouter à la file du Salon (Ctrl+Maj+Entrée) · Ajouter à une playlist › (Nouvelle playlist… · 5 playlists récentes · Rechercher une playlist… au-delà de 8) · Ajouter aux favoris / Retirer des favoris (Ctrl+D) · — · Aller à l'album · Aller à l'artiste · Afficher les paroles · Infos du morceau (Ctrl+I) · Copier le lien · — · Retirer de la playlist (Suppr, dans une playlist modifiable) · Supprimer de la bibliothèque… (admin, danger) |
| Morceau — contexte Salon | étiquette SALON · **Ajouter à la file du Salon** (Entrée) · Lire ensuite dans le Salon (Maj+Entrée) · Lire maintenant pour tout le monde… (Ctrl+Entrée, icône `TriangleAlert` si d'autres écoutent) · — · Écouter en perso › (Lire maintenant sur ce PC · Ajouter à ma file perso) · Ajouter à une playlist › · Ajouter aux favoris / Retirer des favoris · — · Aller à l'album · Aller à l'artiste · Afficher les paroles · Infos du morceau · Copier le lien · — · Retirer de la playlist · Supprimer de la bibliothèque… (admin) |
| Album | **Lire** / **Ajouter au Salon** (selon le contexte) · Aléatoire · Lire ensuite · Lire en dernier · Lire maintenant pour tout le monde… (Salon) · — · Ajouter à la file du Salon (Perso) · Ajouter à une playlist › · Aller à l'artiste · Copier le lien · — · Supprimer de la bibliothèque… (admin) |
| Playlist (carte, page, barre latérale) | **Lire** / **Ajouter au Salon** · Aléatoire · Lire ensuite · Lire en dernier · — · Ajouter à la file du Salon (Perso) · Ajouter à une autre playlist › · Copier le lien · — · Renommer (F2) · Modifier la description · Rendre collaborative / Ne plus rendre collaborative · Dupliquer · Exporter en M3U… · — · Supprimer la playlist… (propriétaire ou admin, danger) |
| Artiste | **Lire** / **Ajouter au Salon** (morceaux populaires) · Aléatoire · Lire ensuite · — · Ajouter à la file du Salon (Perso) · Copier le lien |
| Élément de la file perso | **Lire ce morceau** · Mettre en premier · Retirer de la file (Suppr) · — · Ajouter à une playlist › · Aller à l'album · Aller à l'artiste |
| Élément de la file du Salon | Passer à ce morceau… (`playNow`) · Mettre en premier (`reorder`) · Mettre en dernier · Retirer de la file (Suppr, `remove`) · — · Ajouter à une playlist › · Aller à l'album · Voir les morceaux de Léa · — · « Ajouté par Léa · il y a 3 min » (information, désactivée) |
| Morceau en cours (carte « En cours », barre de lecture, en Salon) | Voter pour passer / Retirer mon vote (ou Passer, admin) · Réagir › (6 réactions) · — · Ajouter aux favoris · Ajouter à une playlist › · Aller à l'album · Aller à l'artiste · Afficher les paroles |
| Salon (⋯ de la vue Salon) | File équitable ✓ · Lecture automatique ✓ · Répéter › (Désactivé · Toute la file · Ce morceau) · Mélanger la file · — · Enregistrer la soirée en playlist… · Inviter (QR code) · Écouter sur… · — · Vider la file… (danger) · Réglages du Salon (admin) |
| Avatar d'un présent | Voir ses morceaux dans la file · Infos (appareil, depuis quand) |
| Profil (pied de barre latérale) | Changer de profil · Réglages du profil · — · Mode Enceinte ✓ (Electron) · Verrouiller (admin) |
| Zone de stockage (admin) | Analyser maintenant · Définir comme zone d'envoi · Copier le chemin réseau · Modifier… · Désactiver / Activer · — · Retirer la zone… (danger) |
| Mod | Activer / Désactiver · Recharger · Ouvrir le dossier · — · Supprimer… (danger) |

### 8.2 Glisser-déposer
Fantôme : pilule de verre 36 px (pochette 24 + titre), ou pile de 3 pochettes décalées de 4 px + « 3 morceaux ». Les éléments d'origine passent à opacité .4. Défilement automatique dans une bande de 48 px aux bords (8 px par image max).

| Source → cible | Effet | Retour visuel |
|---|---|---|
| Morceaux, album, playlist → playlist de la barre latérale | ajout à la fin | item `--eu-accent-soft` + anneau 2 px, bulle « Ajouter à « Soirée » » ; toast + Annuler |
| … → item « Salon » de la barre latérale | `enqueue` en dernier | item `--eu-salon-soft` + anneau `--eu-salon`, bulle « Ajouter au Salon », l'item pulse |
| … → carte « En cours » du Salon | Lire ensuite dans le Salon | carte entourée de `--eu-salon`, bulle « Lire ensuite » ; ne remplace jamais le morceau en cours |
| … → file (panneau ou vue Salon) | insertion à la position visée (Salon : ajout puis déplacement de sa propre entrée si `reorder` ≠ Admins, sinon ajout en fin) | ligne d'insertion 2 px + pastille 8 px (`--eu-salon` en Salon) |
| Ligne de playlist ou de file ↕ | réordonner (poignée, ou ligne entière après 150 ms) | les autres lignes s'écartent (FLIP 200 ms) ; annonce `aria-live` « Déplacé en position 3 sur 12 » |
| Playlist ↕ dans la barre latérale | réordonner la liste | idem |
| Fichiers de Windows → n'importe où dans la fenêtre | envoi vers la zone choisie | `.eu-dropzone` (ci-dessous) |
| Fichiers de Windows → item « Salon » | envoi **puis** ajout à la file du Salon | item Salon en surbrillance dans la zone de dépôt |
| Cible interdite (Favoris auto, pas de droit, playlist d'autrui non collaborative) | rien | `cursor: not-allowed`, `[data-drop="invalid"]`, bulle avec la raison |

Clavier : Alt+↑ / Alt+↓ déplace l'élément sélectionné (file, playlist, barre latérale).

**Envoi de fichiers**
- Survol avec des fichiers : `.eu-dropzone` plein fenêtre, `z-index: var(--eu-z-dropzone)` ; l'appli reste visible sous un givre (`rgb(0 0 0/.45)` + `backdrop-filter: blur(24px)`) ; anneau 2 px en pointillés `--eu-accent` à 12 px du bord, rayon 18 ;
  au centre icône `Upload` 48, « Dépose pour ajouter à la bibliothèque » (22/600) et « 12 fichiers · Destination : Musique › Envois ▾ » (13,5 px, `--eu-text-2`) ; plusieurs zones → une carte cible par zone (icône `HardDrive`).
- Formats : fichiers audio (MP3, FLAC, M4A, OGG, OPUS, WAV…) ; le reste est refusé avec un toast. Si `uploadsRequireAdmin` et profil non admin : zone de dépôt grisée « Seul un admin peut ajouter de la musique ».
- Après dépôt : `.eu-upload-tray` (360 px, en bas à droite au-dessus de la barre de lecture) : en-tête « Envoi de 12 fichiers · 3 restants » + barre globale 3 px + « Annuler » ; replié automatiquement après 3 s ; lignes 44 px : nom, taille, barre 4 px,
  état « En attente » · « 45 % · 2,1 Mo/s » · « Analyse… » · « Ajouté » · « Doublon ignoré » · « Refusé (format) » · « Échec » + « Réessayer » ; fin : « 12 morceaux ajoutés · Voir ».
- Mobile : bouton « Ajouter de la musique » (`<input type="file" accept="audio/*" multiple>`).

### 8.3 Raccourcis clavier (Windows)
**Arbitrage** : uniquement des raccourcis à modificateur (pas de lettres seules qui entreraient en conflit avec la saisie rapide dans les listes), aucun caractère qui exige AltGr sur un clavier AZERTY. Désactivés dans un champ texte, sauf Échap et
les touches multimédia. Affichés dans les info-bulles, les menus et l'aide (F1).

| Action | Raccourci | Action | Raccourci |
|---|---|---|---|
| Lecture / Pause (contexte actif) | Espace | Rechercher partout | Ctrl+K |
| Action par défaut (Lire / Ajouter au Salon) | Entrée |
| Lire (dans le Salon : tout de suite pour tout le monde) | double-clic | Filtrer la vue (album, playlist, morceaux) | Ctrl+F |
| Lire ensuite (dans le contexte actif) | Maj+Entrée | Aller au morceau en cours | Ctrl+L |
| Lire en dernier | Alt+Entrée | Plein écran + paroles | Ctrl+Maj+L |
| Lire maintenant (confirmation en Salon) | Ctrl+Entrée | Plein écran système | F11 |
| Ajouter à la file du Salon (tout contexte) | Ctrl+Maj+Entrée | Panneau À suivre / Historique | Ctrl+U / Ctrl+H |
| Suivant (en Salon : voter) / Précédent | Ctrl+→ / Ctrl+← | Basculer Perso ↔ Salon | Ctrl+Maj+S |
| Avancer / Reculer de 10 s | Maj+→ / Maj+← | Écouter sur… (sélecteur de sortie) | Ctrl+Maj+O |
| Volume ±5 % | Ctrl+↑ / Ctrl+↓ | Vues : Accueil, Salon, Ajouts récents, Artistes, Albums, Morceaux, Favoris, Playlists | Ctrl+1 … Ctrl+8 |
| Couper le son | Ctrl+M | Retour / Avancer | Alt+← / Alt+→, boutons souris 4 / 5 |
| Aléatoire / Répéter (cycle) | Ctrl+S / Ctrl+R (rechargement Electron désactivé) | Réglages | Ctrl+, |
| Ajouter aux favoris / Retirer | Ctrl+D | Nouvelle playlist | Ctrl+N |
| Infos du morceau | Ctrl+I | Renommer | F2 |
| Retirer (file, playlist) | Suppr | Annuler la dernière action | Ctrl+Z |
| Tout sélectionner | Ctrl+A | Déplacer l'élément | Alt+↑ / Alt+↓ |
| Réagir 1 à 6 (vue Salon, plein écran en Salon) | 1 … 6 | Décalage des paroles −/+ 0,1 s (plein écran) | − / + |
| Recharger les mods | Ctrl+Maj+R | Aide des raccourcis | F1 (ou ?) |
| Menu contextuel | Maj+F10, touche Menu | Région suivante (barre latérale, vue, panneau, lecteur) | F6 |
| Fermer menu, panneau, plein écran, kiosque | Échap | Mode sans échec (mods) | Maj maintenue au lancement |

- Touches multimédia du clavier et contrôles média Windows (SMTC, volet volume, boutons de miniature de la barre des tâches) : « ma lecture perso » par défaut, réglable sur « le contexte actif ».
- Dans les listes (`role="grid"`) : *roving tabindex* (une seule tabulation par liste), ↑/↓, Début/Fin, PgPréc/PgSuiv, saisie rapide de lettres pour sauter à un titre (500 ms), Échap vide la sélection, Maj+↑/↓ étend la sélection.

---

## 9. Animations

Une courbe principale (`--eu-ease`), 90 à 420 ms pour l'interface, 900 ms pour les fondus de couleur, boucles ≥ 1,6 s. Seulement `opacity`, `transform` et les couleurs (variables `@property`) ; jamais de propriété qui déclenche un reflow.

| Élément | Animation | Durée / easing |
|---|---|---|
| Survol (fonds, opacités, couleurs) | transition | 150 ms `--eu-ease` |
| Appui bouton, carte | `scale(.97)` / `scale(.98)` | 90 ms |
| Entrée de vue | opacité 0→1 + `translateY(6px→0)` ; la vue sortante passe à 0 en 120 ms | 240 ms `--eu-ease` |
| Carte → héros d'album | View Transition `view-transition-name: eu-art-<id>` | 360 ms `--eu-ease` |
| Ouverture plein écran | View Transition de la pochette (`eu-now-art`), contenus en cascade (40 ms d'écart) ; repli : fondu + `scale(.96→1)` 300 ms | 420 ms `--eu-ease` |
| Changement de morceau | fond en fondu croisé · pochette de la barre `translateX(8px)` + fondu · texte en fondu | 900 / 240 / 150 ms |
| Accent dynamique | fondu de `--eu-accent` (`@property`) | 900 ms `--eu-ease-inout` |
| Menu, popover, sélecteur de sortie | opacité + `scale(.96→1)` depuis le pointeur ; fermeture | 150 ms / 90 ms `--eu-ease` |
| Panneau droit | poussé : `grid-template-columns` ; superposé : `translateX(16px→0)` + opacité | 240 ms `--eu-ease` |
| Dialogue | voile en fondu · dialogue `translateY(8px) scale(.98)` → 1 | 200 ms / 400 ms `--eu-ease-spring` |
| Toast | `translateY(12px→0)` + opacité ; sortie en fondu | 240 ms / 150 ms |
| Contrôle segmenté, interrupteur | indicateur qui glisse | 240 ms / 150 ms `--eu-ease` |
| Carte survolée | `translateY(-3px)` + ombre ; bouton Lire `scale(.9→1)` + opacité | 150 ms |
| Ajout à la file | la vignette 32 px vole vers le bouton À suivre (ou l'item Salon), rebond du compteur ; dans la file : hauteur 0 → ligne + flash `--eu-salon-soft` qui s'éteint | 420 ms + 180 ms `--eu-ease-spring` ; 200 ms + 1200 ms |
| Réordonnancement | FLIP des lignes | 200 ms `--eu-ease` |
| Cœur (favori) | `scale(1→1.25→1)` | 300 ms `--eu-ease-spring` |
| Anneau de vote | `stroke-dashoffset` | 300 ms `--eu-ease` |
| Réaction | `translateY(0→-140px)`, dérive ±24 px, `scale(.8→1.2→1)`, fondu sur les 400 dernières ms ; 12 à l'écran max | 1400 ms `--eu-ease` |
| Égaliseur « en cours » | 3 barres `scaleY(.3↔1)` décalées de 0 / 150 / 300 ms ; figées en pause | 900 ms en alternance |
| Point « en direct » (Salon) | opacité 1 → .4 | 1600 ms en boucle |
| Lignes de paroles | couleur, opacité, échelle, flou · défilement vers la ligne active | 420 ms · 600 ms `--eu-ease-inout` |
| Fond « pochette » | dérive `scale` / `rotate` / `translate` | 48 s `alternate`, `--eu-ease-inout` |
| Zone de dépôt | anneau en pointillés qui tourne (`conic-gradient` ou `stroke-dashoffset`) | 6 s linéaire |
| Squelette | reflet | 1200 ms linéaire |
| Erreur de PIN | secousse ±6 px × 3 | 300 ms |
| Chrome du plein écran | masqué après 3 s d'inactivité de la souris | 400 ms |

**Mouvement réduit** (`prefers-reduced-motion: reduce` ou réglage « Réduites », `data-motion="reduced"`) : plus de translation au-delà de 4 px, d'échelle, de vol, de dérive, de reflet ni de flou de profondeur ; fondus ≤ 120 ms ; les paroles sautent
directement à la ligne active ; les réactions deviennent un compteur sur la pochette ; le point « en direct » reste fixe. **Fenêtre masquée** (`data-window="hidden"`) : `animation-play-state: paused` partout (le Mode Enceinte continue de jouer).

---

## 10. Microcopie

### 10.1 Règles
- Tutoiement, phrases courtes, verbe d'action sur les boutons (« Ajouter au Salon », pas « OK »).
- Guillemets français « » avec espaces insécables ; espace fine insécable (U+202F) avant `; : ! ?`.
- Nombres `Intl.NumberFormat('fr-FR')` (« 10 482 ») ; pluriels `Intl.PluralRules` (« 1 morceau », « 2 morceaux »).
- Durées : « 3:09 » dans les lignes, « 40 min 27 s », « 2 h 10 min », « 28 j 4 h » ailleurs ; dates « 12 nov. 2026 » ; temps relatifs « il y a 3 min ».
- Vocabulaire : morceau, file, Salon, Écoute perso, enceinte, sortie, Mode Enceinte. Les phrases d'activité du serveur (`SessionEvent.text`) suivent ce vocabulaire (« Léa a ajouté 3 morceaux ») : à harmoniser côté serveur.

### 10.2 Libellés

| Élément | Libellé exact | Remarque |
|---|---|---|
| Navigation | Accueil · Salon · Rechercher · BIBLIOTHÈQUE · Ajouts récents · Artistes · Albums · Morceaux · Favoris · PLAYLISTS · Toutes les playlists · Nouvelle playlist · Réglages | sections en `--eu-type-label` |
| Recherche | Rechercher (placeholder « Artistes, albums, morceaux… ») · Filtrer · Recherches récentes · Parcourir par genre · Meilleur résultat | |
| Lecteur | Lecture · Pause · Suivant · Précédent · Aléatoire : activé / désactivé · Répéter : désactivé / toute la file / ce morceau · Ajouter aux favoris / Retirer des favoris · Paroles · À suivre · Plein écran · Volume · Couper le son · Écouter sur… | `aria-label` et info-bulles |
| Contexte | PERSO · Ce PC · Ce téléphone · SALON · Écoute perso · Rejoindre le Salon · Quitter le Salon · Tu pilotes le Salon · Tu écoutes en perso sur ce PC | pastille, sélecteur |
| Sortie | ÉCOUTER SUR · SUR CET APPAREIL · SALON · FILE COMMUNE · Via PC du salon · Chromecast · joue ici · disponible · hors ligne · Déplacer le Salon ici… · Gérer les enceintes… | sélecteur §7.3 |
| Actions | Lire · Tout lire · Aléatoire · Lire ensuite · Lire en dernier · Lire maintenant · Ajouter au Salon · Ajouter à la file du Salon · Lire ensuite dans le Salon · Lire maintenant pour tout le monde… · Plutôt en suivant · Ajouter à une playlist · Aller à l'album · Aller à l'artiste · Afficher les paroles · Infos du morceau · Copier le lien · Tout afficher | « … » = ouvre un dialogue |
| Salon | EN DIRECT · EN PAUSE · ENCEINTE HORS LIGNE · Ajouté par · Toi · Lecture auto · À l'écoute · Passer · Voter pour passer · A voté · Retirer mon vote · Réagir · Inviter · File équitable · TOUR 2 · Activité · Mode Enceinte | |
| Réactions | Ça chauffe · J'adore · Trop drôle · Ça danse · Bravo · Bof | `aria-label` des 6 réactions |
| Permissions | Tout le monde · Ses propres ajouts · Admins · Réservé aux admins | §7.5 |
| Profils | Qui écoute ? · Ajouter un profil · Changer de profil · Code admin · Verrouiller | |
| Bibliothèque | 812 albums · 10 482 morceaux · 14 morceaux · 40 min 27 s · ALBUM · COMPILATION · PLAYLIST · DISQUE 2 · Nouveau · Explicite | |
| Envoi | Dépose pour ajouter à la bibliothèque · Destination · Envoi de 12 fichiers · En attente · Analyse… · Ajouté · Doublon ignoré · Refusé (format) · Échec · Réessayer | |
| Fenêtre | Réduire · Agrandir · Restaurer · Fermer · Réduire le lecteur | |

### 10.3 Toasts
- « Ajouté à la file du Salon · position 4 » [Annuler] · « 14 morceaux ajoutés au Salon » · « Ajouté en position 4 · file équitable »
- « Lira ensuite : « Gestalt » » · « 14 morceaux ajoutés en fin de file » · « Ajouté à « Soirée » » · « Déjà dans « Soirée » » [Ajouter quand même]
- « Déjà dans la file (ajouté par Léa) » [Ajouter quand même] · « Retiré de la file » [Annuler] · « Tu as retiré « TV » (ajouté par Léa) » [Annuler]
- « Tu pilotes le Salon » · « Ta lecture perso est en pause » · « Retour à l'écoute perso » · « Salon en pause » [Reprendre]
- Activité (fusionnée) : « Léa a ajouté 3 morceaux » · « Hugo a passé « TV » » · « Vote pour passer : 2 sur 3 » · « « Gestalt » passé par vote (3/4) » · « Léa a rejoint le Salon » · « Ton morceau « TV » passe maintenant »
- « Lien copié » · « Mod « Lueur néon » rechargé » · « 12 morceaux ajoutés à Musique » [Voir] · « Thème « Néon » enregistré »

### 10.4 États vides

| Vue | Titre | Texte | Bouton |
|---|---|---|---|
| Bibliothèque (Albums, Morceaux…) | Ta bibliothèque est vide | Glisse des fichiers audio dans cette fenêtre, ou copie-les dans \\192.168.1.67\kinam\Musique : ils apparaîtront à la prochaine analyse. | Copier le chemin |
| File du Salon | La file du Salon est vide | Ajoute un morceau : il passera dès que celui en cours sera fini. | Parcourir la bibliothèque |
| Salon sans sortie | Le Salon n'a pas d'enceinte | Choisis où le Salon doit jouer, ou active le Mode Enceinte sur le PC branché à la Hisense. | Écouter sur… |
| À suivre (perso) | Rien à suivre | Les morceaux ajoutés avec « Lire ensuite » apparaîtront ici. | — |
| Historique | Rien d'écouté pour l'instant | Tes 50 derniers morceaux s'afficheront ici. | — |
| Activité | Pas encore d'activité | Les ajouts, votes et réactions du Salon s'afficheront ici. | — |
| Favoris | Aucun favori pour l'instant | Clique sur le cœur d'un morceau pour le retrouver ici. | Parcourir les albums |
| Playlist | Cette playlist est vide | Glisse des morceaux ici ou sur son nom dans la barre latérale. | Parcourir les morceaux |
| Recherche | Aucun résultat pour « xyz » | Vérifie l'orthographe ou essaie un autre mot. | — |
| Paroles | Pas de paroles pour ce morceau | Place un fichier .lrc portant le même nom à côté du fichier audio. | — |
| Mods | Aucun mod installé | Place un dossier de mod dans le dossier des mods : il sera chargé aussitôt. | Ouvrir le dossier des mods |

### 10.5 Confirmations (bouton sûr focalisé, Échap = Annuler)
- **Lire maintenant pour tout le monde** : « Couper le morceau pour tout le monde ? » · « « Mulholland » passera tout de suite sur Hisense. 4 personnes écoutent et « TV », ajouté par Léa, sera interrompu. La file est conservée. » ·
  [Plutôt en suivant] (défaut) [Lire maintenant] [Annuler].
- **Vider la file** : « Vider la file du Salon ? » · « Les 12 morceaux en attente, ajoutés par 3 personnes, seront retirés pour tout le monde. Le morceau en cours continue. » · [Annuler] [Vider la file].
- **Déplacer le Salon** : « Déplacer le Salon sur JBL Link Music ? » · « La musique s'arrête sur Hisense et reprend au même endroit sur JBL Link Music, pour tout le monde. » · [Annuler] [Déplacer].
- **Quitter sur l'hôte** : « Quitter Eundem ? » · « Quitter coupera la musique du Salon pour tout le monde. » · [Réduire plutôt] (défaut) [Quitter quand même].
- **Supprimer de la bibliothèque** : « Supprimer « TV » de la bibliothèque ? » · « Le fichier sera effacé du serveur. Cette action est définitive. » · [Annuler] [Supprimer].
- **Supprimer une playlist** : « Supprimer « Soirée » ? » · « Les morceaux restent dans la bibliothèque. » · [Annuler] [Supprimer].
- **Retirer une zone** : « Retirer la zone « Musique » ? » · « Les fichiers restent sur le disque ; ils disparaissent seulement de la bibliothèque. » · [Annuler] [Retirer].
- **Supprimer un profil** : « Supprimer le profil « Tom » ? » · « Ses favoris, playlists et son historique seront perdus. » · [Annuler] [Supprimer le profil].
- **Activer un mod avec script** : « Activer « Lueur néon » ? » · « Ce mod contient du code qui s'exécutera dans l'appli. N'active que des mods de confiance. » · [Annuler] [Activer].

### 10.6 Erreurs
- Connexion : « Connexion au serveur perdue · nouvelle tentative dans 5 s » [Réessayer] · « Impossible de joindre http://192.168.1.67:4747. Vérifie que le serveur est allumé et que tu es sur le même réseau. » · « Ce serveur n'est pas un
  serveur Eundem. » · « Le serveur (v0.1) est plus ancien que l'appli (v0.2). Mets-le à jour. »
- Enceintes : « L'enceinte du Salon est hors ligne. Allume le PC du salon et ouvre Eundem en Mode Enceinte. La file est conservée. » · « Hisense s'est déconnectée du PC du salon. Le Salon est en pause. » · « JBL Link Music est occupée par une
  autre appli. » · « JBL Link Music ne répond pas. »
- Droits : « Réservé aux admins : réordonner la file (Réglages › Salon et permissions). » · « Le vote pour passer est activé : vote ! »
- Lecture : « Impossible de lire « TV » : fichier introuvable sur le serveur. »
- Envoi : « « photo.jpg » n'est pas un fichier audio. » · « Échec de l'envoi de « x.flac » : espace insuffisant sur « Musique ». » · « « x.mp3 » dépasse 1024 Mo. » · « Seul un admin peut ajouter de la musique. »
- Zone : « Zone « Musique » introuvable (NAS éteint ?). Ses morceaux restent dans la bibliothèque. »
- Code admin : « Code incorrect. » · « Trop d'essais. Réessaie dans 1 min. »
- Mods : « Le mod « Lueur néon » a planté et a été désactivé. » [Voir l'erreur] · « Mode sans échec : mods désactivés. »

---

## 11. Surface de modding

### 11.1 Contrat
- Les classes `eu-*`, les attributs `data-*` et les variables `--eu-*` listés ici forment une **API publique versionnée** : renommer ou supprimer = version majeure ; ajouter = version mineure.
- Nommage : bloc `.eu-<bloc>`, élément `.eu-<bloc>__<élément>` ; variantes en `data-variant` / `data-size` / `data-kind` ; états en ARIA ou `data-*`. **Jamais de classes de modificateur ni de classes utilitaires.**
- Le renderer n'écrit aucune couleur, taille ou durée en dur : tout passe par les variables ci-dessous.

### 11.2 Classes stables (liste exhaustive)
- **Coque** : `.eu-app` · `.eu-backdrop` `__art` `__scrim` `__grain` `__decor` · `.eu-salon-edge` · `.eu-titlebar` · `.eu-nav-buttons` · `.eu-window-controls` · `.eu-window-btn[data-action="minimize|maximize|close"]` · `.eu-banner` ·
  `.eu-main` · `.eu-page[data-route]` · `.eu-page-header` · `.eu-page-title`
- **Barre latérale** : `.eu-sidebar` `__header` `__footer` `__resizer` · `.eu-nav` · `.eu-nav-section` · `.eu-nav-item` · `.eu-host-banner`
- **Contexte et présence** : `.eu-context-pill` · `.eu-presence` · `.eu-avatar` · `.eu-avatar-stack`
- **Contenu** : `.eu-hero` `__cover` `__label` `__title` `__subtitle` `__meta` `__actions` · `.eu-shelf` `__track` · `.eu-grid` · `.eu-alpha-index` · `.eu-card` `__cover` `__title` `__subtitle` `__play` `__more` · `.eu-list-panel` ·
  `.eu-track-list` · `.eu-track-row` `__index` `__cover` `__title` `__artist` `__album` `__added-by` `__date` `__like` `__duration` `__more` · `.eu-disc-divider` · `.eu-badge-explicit` · `.eu-eq` · `.eu-cover-generated` ·
  `.eu-selection-bar` · `.eu-salon-banner`
- **Lecture** : `.eu-player-bar` `__now` `__controls` `__progress` `__extras` `__tag` `__lcd` · `.eu-play-btn` · `.eu-output-btn` · `.eu-output-picker` · `.eu-output-option` · `.eu-volume`
- **Panneau et file** : `.eu-side-panel` · `.eu-queue` · `.eu-queue-item` · `.eu-added-by` · `.eu-fair-round`
- **Salon** : `.eu-salon` · `.eu-salon-status` · `.eu-salon-now` · `.eu-salon-add` · `.eu-host-status` · `.eu-vote-skip` · `.eu-reactions` · `.eu-reaction` · `.eu-activity` · `.eu-invite-qr` · `.eu-kiosk`
- **Plein écran** : `.eu-fullscreen` `__top` `__art` `__meta` `__controls` · `.eu-lyrics` `__line` `__interlude` · `.eu-lyrics-offset`
- **Primitives** : `.eu-btn` · `.eu-icon-btn` · `.eu-split-btn` · `.eu-chip` · `.eu-segmented` · `.eu-search-field` · `.eu-slider` · `.eu-switch` · `.eu-select` · `.eu-kbd` · `.eu-menu` `__item` `__separator` `__label` · `.eu-dialog` ·
  `.eu-scrim` · `.eu-toast` · `.eu-toast-stack` · `.eu-tooltip` · `.eu-empty` · `.eu-skeleton`
- **Fonctions** : `.eu-dropzone` · `.eu-upload-tray` · `.eu-upload-item` · `.eu-settings` `__nav` · `.eu-setting-group` · `.eu-setting-row` · `.eu-theme-card` · `.eu-theme-editor` · `.eu-mod-card` · `.eu-storage-zone` · `.eu-speaker-card` ·
  `.eu-permission-matrix` · `.eu-profile-picker` · `.eu-pin-pad` · `.eu-onboarding` `__top`
- **Mobile** : `.eu-mobile-topbar` · `.eu-tabbar` · `.eu-mini-player` · `.eu-sheet`

### 11.3 Attributs d'état
- **Sur `<html>`** (issus de `ThemeOptions` et des préférences) : `data-theme` (`verre|pomme|emeraude|oled|nocturne|<id>`) · `data-color-scheme` (`dark|light`) · `data-background` (`artwork|gradient|solid|image`) · `data-dynamic-accent`
  (`true|false`) · `data-sidebar` (`full|rail`, état effectif) · `data-player-position` (`bottom|top`) · `data-density` (`compact|comfortable`) · `data-glass` (`on|off`) · `data-motion` (`full|reduced`) · `data-platform` (`electron|web`) ·
  `data-viewport` (`desktop|tablet|mobile`) · `data-window` (`normal|maximized|fullscreen|hidden`).
- **Sur `.eu-app`** (état de l'appli) : `data-context` (`local|salon`) · `data-output-kind` (`none|client|agent|cast`) · `data-output-state` (`none|offline|connecting|ready|busy`) · `data-speaker-mode` (`true|false`) · `data-role`
  (`admin|member`) · `data-route` · `data-panel` (`closed|queue|history|lyrics|activity`) · `data-modal-open` · `data-fullscreen`.
- **Sur les composants** : `data-variant` · `data-size` · `data-shape` · `data-kind` · `data-action` · `data-state` (`idle|loading|playing|paused|buffering|error`) · `data-playing` (`true|paused`) · `data-in-salon` · `data-unavailable` ·
  `data-dragging` · `data-drop` (`before|after|valid|invalid`) · `data-scrolled` · `data-loading` · `data-default` · `data-danger` · `data-alert` (`host-offline|sink-lost|busy|server-lost`) · `data-status` (`ok|offline|sink-lost|busy|connecting`)
  · `data-mine` · `data-origin` (`user|autoplay`) · `data-history` · `data-added-by="<profileId>"` · `data-round="<n>"` · `data-active` (ligne de paroles) · `data-tab`.
- **ARIA utilisé comme état stylable** : `aria-current` · `aria-selected` · `aria-pressed` · `aria-expanded` · `aria-checked` · `aria-disabled` · `aria-sort` · `aria-busy`.

### 11.4 Variables exposées
- **Réglages** : `--eu-accent` `--eu-accent-text` `--eu-accent-contrast` `--eu-accent-soft` `--eu-glass` `--eu-radius-k` `--eu-font-text` `--eu-font-display` `--eu-font-mono` `--eu-label-tracking` `--eu-art-dim` `--eu-art-blur` `--eu-art-tint`
  `--eu-art-tint-amount` `--eu-bg-image`.
- **Sémantiques** : `--eu-bg` `--eu-bg-elevated` `--eu-tint-rgb` `--eu-fill-a1…a4` `--eu-fill-1…4` `--eu-border` `--eu-border-strong` `--eu-text-1…4` `--eu-glass-rgb` `--eu-overlay-rgb` `--eu-chrome-bg` `--eu-panel-bg` `--eu-overlay-bg`
  `--eu-btn-primary-bg` `--eu-btn-primary-fg` `--eu-salon` `--eu-salon-contrast` `--eu-salon-soft` `--eu-danger` `--eu-warning` `--eu-success` `--eu-focus` `--eu-focus-halo` `--eu-scrim` `--eu-slider-fill`.
- **Échelles** : `--eu-space-1…16` `--eu-r-xs|sm|md|lg|xl|pill` `--eu-type-label|caption|meta|body|row|strong|dialog|heading|page|hero|display|lyrics|lyrics-bg`
  `--eu-shadow-1…4` `--eu-shadow-art` `--eu-highlight` `--eu-blur-chrome` `--eu-blur-overlay` `--eu-saturate` `--eu-dur-press|fast|base|slow|color|loop` `--eu-ease` `--eu-ease-inout` `--eu-ease-in` `--eu-ease-spring` `--eu-z-*`.
- **Composants et gabarit** : `--eu-gutter` `--eu-titlebar-h` `--eu-sidebar-w` `--eu-rail-w` `--eu-player-h` `--eu-player-top-h` `--eu-panel-w` `--eu-page-pad-x` `--eu-row-h` `--eu-row-h-art` `--eu-thumb` `--eu-control-h`
  `--eu-nav-item-h` `--eu-card-min` `--eu-grid-gap` `--eu-section-gap` `--eu-btn-radius` `--eu-chip-radius` `--eu-cover-radius` `--eu-hero-cover-radius` `--eu-island-radius` `--eu-menu-radius` `--eu-window-radius`.
- **Runtime (lecture seule)** : `--eu-art-dominant` `--eu-art-vibrant` `--eu-art-muted` `--eu-art-dark` `--eu-art-light` `--eu-art-url` `--eu-gen-hue` ; `--eu-progress` (0–1, mis à jour à 4 Hz, seulement sur `.eu-player-bar` et `.eu-fullscreen`
  pour ne pas recalculer toute la page).

### 11.5 Thèmes et mods
- **Thème** = `ThemeDefinition` (packages/shared/src/theme.ts) : `{ "id": "neon", "name": "Néon", "options": { "colorScheme": "dark", "background": "gradient", "backgroundValue": "linear-gradient(…)", "sidebar": "rail", "playerPosition": "bottom",
  "density": "comfortable", "dynamicAccent": false }, "vars": { "accent": "#39ff88", "radius-k": "1.2" }, "css": "…" }`. Compilé en `:root[data-theme="neon"]{…}` dans `@layer eu.themes`, validé avant application (texte ≥ 4,5:1, sinon
  avertissement dans l'éditeur). Exporté et importé tel quel par l'éditeur.
- **Mod** : dossier `%APPDATA%\Eundem\mods\<id>\` avec `manifest.json` (`ModManifest` : `id`, `name`, `version`, `author`, `description`, `kind: "theme" | "mod"`, `theme`, `styles[]`, `script`, `preview`, `minAppVersion`, `homepage`).
  CSS injecté en `<style data-eu-mod="<id>">` dans `@layer eu.mods` ; rechargement à chaud (surveillance du dossier, anti-rebond 250 ms, remplacement de la feuille sans recharger la page).
- **Script** (Electron uniquement, après confirmation explicite) : module ES chargé en `blob:`, `export default (api) => { …; return () => { /* nettoyage */ } }` avec `EundemModAPI` : `on('trackchange' | 'playstate' | 'queuechange' | 'themechange' |
  'route')`, `player.play|pause|toggle|next|previous|getState`, `theme.setVars|getVars|registerTheme`, `ui.addStyle|toast|addSidebarItem|navigate`, `audio.getAnalyser()` (lecture locale), `storage.get|set`. Aucun accès Node ;
  un mod agit avec les droits du profil courant (il ne contourne pas les permissions du Salon) ; un script qui lève une exception au chargement est désactivé et signalé.
- **Mode sans échec** : Maj maintenue au lancement (web : `?safe=1`) → aucun mod ni thème perso. Web : pas de scripts.

---

## 12. Accessibilité

### 12.1 Contrastes et couleur
- Texte ≥ 4,5:1, grand texte (≥ 18 px ou 14 px gras) et icônes ou bordures utiles ≥ 3:1, vérifiés pour les 5 thèmes (§2.2).
- Fond pochette : garde OKLCH + voile ; le voile se renforce si la luminance moyenne de la pochette dépasse .35 (sombres).
- Texte sur accent ou Salon : tokens `-contrast` uniquement ; accent dynamique borné (L, C) pour rester AA.
- Jamais la couleur seule : contexte (libellé + icône), états (icône + texte), vote (compteur), bascules (point sous l'icône).
- `forced-colors: active` : bordures `CanvasText`, focus `Highlight`, fonds de verre retirés, égaliseur remplacé par une icône.

### 12.2 Focus et clavier
- `:focus-visible` toujours visible (§5.1), lien « Aller au contenu » au premier Tab.
- Ordre de tabulation : barre de titre → barre latérale → vue → panneau droit → barre de lecture ; F6 passe d'une région à l'autre.
- Toute action à la souris a un équivalent clavier (§8.3) ; les boutons révélés au survol apparaissent aussi au focus.
- Menus, dialogues, popovers : piège de focus, Échap ferme et rend le focus à l'élément d'origine.

### 12.3 Lecteurs d'écran
- Repères : `nav` (barre latérale), `main` (vue), `complementary` (panneau droit), `region` « Lecture » (barre de lecture).
- Listes virtualisées : `role="grid"` + `aria-rowcount` / `aria-rowindex` ; en-têtes triables avec `aria-sort`.
- Curseurs : `role="slider"`, `aria-valuetext` (« 1 min 02 s sur 3 min 09 s », « Volume 70 % »).
- Boutons icône : `aria-label` explicite (« Ajouter « TV » au Salon ») ; bascules en `aria-pressed` ; menus en `role="menu"` / `menuitemradio` (sélecteur de sortie).
- Annonces : `aria-live="polite"` pour l'activité du Salon (au plus une annonce fusionnée toutes les 4 s) et les toasts, `assertive` pour les pannes ; déplacements annoncés (« Déplacé en position 3 sur 12 ») ; paroles en `aria-live="off"`.
- `lang="fr"` sur le document ; durées et nombres formatés en français.

### 12.4 Mouvement, transparence, taille
- `prefers-reduced-motion` et réglage « Animations : Réduites » (§9) ; `prefers-reduced-transparency` → `data-glass="off"`.
- Cibles ≥ 24×24 sur desktop (≥ 44×44 sur mobile) ; zone de clic des curseurs 24 px.
- Zoom de l'interface 80–150 % (Ctrl+molette, Ctrl+0) sans perte de contenu : gabarit en flex/grid, aucune hauteur fixe sur du texte hors lignes virtualisées (dont la hauteur suit la densité et le zoom).

### 12.5 Performance perçue (condition d'accessibilité)
- 60 images/s au défilement de 10 000 lignes ; 1er rendu de la vue Morceaux < 150 ms (données en cache) ; recherche serveur < 100 ms ; overscan 8 lignes, < 60 lignes dans le DOM ; grilles virtualisées par rangée ; `content-visibility: auto` sur les étagères.
- Pochettes 96 / 300 / 600 / 1200 px (WebP), `loading="lazy"`, `decoding="async"` ; fond flouté calculé une fois par pochette.
- Squelettes après 150 ms seulement (pas de clignotement) ; mises à jour optimistes pour les ajouts à la file, avec retour en arrière et toast si le serveur refuse.
