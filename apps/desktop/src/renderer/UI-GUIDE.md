# Renderer d'Eundem : guide de passation (vues)

Pour les agents qui codent les vues. **Référence visuelle et microcopie : `docs/DESIGN.md`** (fait foi) ; architecture :
`docs/ARCHITECTURE.md` §6. Ce guide dit **ce qui existe, comment s'en servir et où écrire**. Chemins relatifs à
`apps/desktop/src/renderer/src/` sauf mention contraire. Alias d'import `@/…` = ce dossier (imports relatifs aussi OK).

## 0. État de la fondation

Fait et vérifié (web 5174 + rendu « desktop » simulé) : connexion, « Qui écoute ? » (pavé de code), coque desktop
(barre latérale + rail, barre de titre, pastille de contexte, liseré Salon, barre de lecture en bas ou « LCD » en haut,
panneau droit poussé/superposé, contrôles de fenêtre, bandeaux, zone de dépôt, toasts, menus, dialogues, info-bulles),
coque mobile (< 720 px), fond tiré de la pochette, 5 thèmes, moteur audio perso, Mode Enceinte, mods.
Déjà branché (ne pas refaire dans les vues) : contexte d'écoute annoncé au serveur (`hello.context` + message `context`,
dans `app/lifecycle.ts`), état du Mode Enceinte annoncé au processus principal et case de la zone de notification
(`audio/speaker.ts`), retour à « Qui écoute ? » dès que le profil courant disparaît (`app/gate.ts`), profils rechargés
sur `profiles.changed`, Media Session routée comme les touches multimédia (`audio/media.ts`).

**Placeholders à remplacer** (fichier = contrat ; garder le nom exporté) :

| Domaine | Fichiers |
|---|---|
| Bibliothèque | `views/home/HomeView.tsx`, `views/search/SearchView.tsx`, `views/library/{Recent,Artists,Artist,Albums,Album,Songs,Genres,Genre,Favorites}View.tsx`, `views/playlists/{Playlists,Playlist}View.tsx`, `features/library/menus.ts` (menus minimaux → DESIGN §8.1 complet) |
| Salon | `views/salon/SalonView.tsx`, `features/panel/{Queue,History,Lyrics,Activity}Tab.tsx`, `features/salon/OutputPicker.tsx` (§7.3), `views/fullscreen/FullscreenPlayer.tsx` (§6.14), `views/kiosk/KioskView.tsx` (§6.3) |
| Réglages / envois | `views/settings/SettingsView.tsx` (§6.15 ; slugs déjà utilisés : `/settings/profils`, `/settings/enceintes`), `features/upload/UploadPanel.tsx` (§8.2) |

Les routes existent déjà (`app/App.tsx`, `AppRoutes`) avec leur clé `data-route` (`app/routeMeta.ts`) :
`/` home · `/salon` · `/search` · `/library/recent|artists|albums|songs|genres|favorites` · `/artist/:id` · `/album/:id` ·
`/genre/:name` · `/playlists` · `/playlist/:id` · `/settings/:section?`. Plein écran et kiosque ne sont pas des routes :
`useUi().fullscreen` / `useUi().kiosk` (rendus en surcouche par la coque, Échap géré globalement).
« Genres » n'est **pas** dans la barre latérale (liste exacte DESIGN §10.2) : `/library/genres` et `/genre/:name` se
rejoignent depuis Rechercher (« Parcourir par genre », §6.4) — c'est à la vue Recherche d'y mener.

Classes de DESIGN §11.2 **sans CSS** (à écrire par la vue concernée) : `.eu-shelf(__track)`, `.eu-alpha-index`,
`.eu-selection-bar`, `.eu-salon-banner`, `.eu-presence` (popover), `.eu-output-option`, `.eu-queue`, `.eu-queue-item`,
`.eu-added-by`, `.eu-fair-round`, `.eu-salon`, `.eu-salon-status`, `.eu-salon-now`, `.eu-salon-add`, `.eu-host-status`,
`.eu-activity`, `.eu-fullscreen__art|meta|controls`, `.eu-lyrics(__line|__interlude)`, `.eu-lyrics-offset`,
`.eu-upload-item`, `.eu-settings(__nav)`, `.eu-setting-group`, `.eu-setting-row`, `.eu-theme-card`, `.eu-theme-editor`,
`.eu-mod-card`, `.eu-storage-zone`, `.eu-speaker-card`, `.eu-permission-matrix`. Déjà stylées (réutiliser) :
`.eu-reactions`/`.eu-reaction` (envol), `.eu-vote-skip`, `.eu-host-banner`, `.eu-invite-qr`, `.eu-badge-explicit`,
`.eu-scrim`, `.eu-eq`, `.eu-empty`, `.eu-skeleton*`, `.eu-list-panel`, `.eu-hero*`, `.eu-card*`, `.eu-grid`.

## 1. Ajouter / remplacer une vue

```tsx
// views/library/AlbumView.tsx
import './album.css';                       // feuille de la vue (facultative), importée PAR LE TSX
export function AlbumView() {
  return <div className="eu-page" data-route="album">…</div>;   // racine obligatoire (animation d'entrée §9)
}
```
- Feuille de vue : `views/<vue>/<vue>.css`, **tout dans `@layer eu.views { … }`** (gagne sur `eu.components`, perd
  contre thèmes/éditeur/mods). Ne jamais l'`@import`er depuis `styles/index.css` (voir §9, piège Vite).
- Structure : `.eu-page` > `PageHeader` (titre `--eu-type-page`) **ou** `Hero` > contenu. Sur mobile, le titre est dans
  la barre du haut : le `.eu-page-title` d'un `PageHeader` y est masqué automatiquement (les actions restent).
- Défilement : la vue défile dans `.eu-main` (fourni). Listes/grilles virtualisées : `useScrollElement()` (déjà branché
  dans `TrackList` et `CardGrid`). Le défilement revient en haut à chaque changement de route.
- Fond et accent qui suivent la page (Album, Playlist, Artiste) : `usePageArt(entity?.coverId, entity?.colors)`.
- Titre compact de la barre de titre (pochette 28 + titre + Lire, quand le héros sort de l'écran) : prop `compact` de
  `<Hero>` (`{ title, coverId?, onPlay?, playLabel? }`).
- Ctrl+F / F2 / −,+ : écouter `window` `eu:filter`, `eu:rename`, `eu:lyrics-offset` (detail ±100 ms).

## 2. Données : stores (zustand) et hooks

Lire avec un sélecteur fin (`usePlayer((s) => s.context)`), agir avec `useX.getState().action()` hors rendu.

- **`state/player.ts` — `usePlayer`** : `context: 'local'|'salon'`, `current: LocalItem|null` (`{uid, track, origin}`),
  `upNext`, `queue`, `history`, `source`, `shuffle`, `repeat`, `status`, `volume`, `muted`, `unavailable` (trackId→true).
  Transport (route seul vers perso ou Salon) : `play() pause() toggle() next() previous() seek(ms) seekBy(ms)
  setVolume(0..1) toggleMute() toggleShuffle() cycleRepeat()`. Haut niveau : voir §3. File perso :
  `playLocalItem(uid) removeLocalItems(uids) moveLocalItem(uid, toIndex, 'upNext'|'queue') clearUpNext()`.
  Aussi : `useNowPlayingTrack()`, `usePlayingTrackId()` → `{trackId, playing, context}`, `salonCommand(cmd, perm?)`.
- **`state/playerView.ts` — `usePlayerView()`** : modèle du lecteur pour le contexte actif (`track, entry, addedBy,
  status, playing, volume, muted, shuffle, repeat, hasNext, error, outputState, waitingForOutput, playback: {ok, reason},
  shuffleAllowed: {ok, reason}, vote, queueLength`). `waitingForOutput` (Salon : sortie hors ligne, occupée ou enceinte
  déconnectée) = lecture désactivée + libellé `OUTPUT_WAITING_LABEL` (« En attente de l'enceinte », à réutiliser).
- **`state/position.ts`** : `usePlaybackTime(ctx)` → `{positionMs, durationMs}` à 4 Hz (sans re-rendu global) ;
  `subscribePlaybackTime(cb)` + `getPlaybackTime(ctx)` pour écrire `--eu-progress` à la main.
- **`state/salon.ts` — `useSalon`** (miroir WS du serveur) : `session: SessionState|null`, `devices: OutputDevice[]`,
  `events: SessionEvent[]` (100), `reactions: LiveReaction[]`, `libraryStats`, `scan`. Sélecteurs : `useActiveOutput()`,
  `activeOutput()`, `shortOutputName(name)` (« PC du salon · Hisense » → « Hisense »), `outputHostName(name)`,
  `usePresence()` → `{people, devicesByProfile, anonymous, elsewhere}` (`people` = « À L'ÉCOUTE DANS LE SALON » :
  connexions en contexte Salon seulement, une fois par personne, sortie exclue ; `elsewhere` = « EN LIGNE AILLEURS »,
  en écoute perso, sans autre détail), `otherListenersCount()`, `salonAlert(session, wsOpen)` +
  `SALON_ALERT_LABELS`, `salonPositionMs(session)`, `findInSalon(trackId)`, `useSalonTrackIndex()` (trackId → entrée),
  `onSalonEvent(cb)`, `onReaction(cb)`. **Droits** : `salonCan(perm, entry?)` / `useSalonCan(perm, entry?)` →
  `{ok, reason?}` ; `ADMIN_ONLY_REASON`.
- **`state/profiles.ts` — `useProfiles`** : `profiles, currentId, admin` ; `load() select(id) signOut() unlock(id, pin?)
  lock() create(body) update(id, body) remove(id)`. Aides : `useCurrentProfile()`, `useIsAdmin()`, `isAdminNow()`,
  `profileRef(p)`. `signOut()` (et un profil courant supprimé) ramène tout seul à « Qui écoute ? ».
  Code admin hors de l'accueil : `app/adminCode.tsx` — `unlockAdminInteractive(profile)` (pavé de code en dialogue,
  garde le jeton) et `verifyAdminCode()` (vérifie seulement, pour un profil non admin) ; le pavé `PinPad` est exporté
  par `views/onboarding/OnboardingView.tsx` (`{profile, onCancel, onDone, verify?, inDialog?}`).
- **`state/ui.ts` — `useUi`** : `panelOpen, panelTab, fullscreen, kiosk, outputPicker, selection {scope, tracks},
  uploadRequest, uploadToSalon, scrolled, heroHidden` ; `openPanel(tab?) closePanel() togglePanel(tab) setFullscreen(b)
  setKiosk(b) openOutputPicker(rect|null) closeOutputPicker() setSelection(sel) requestUpload(files, {toSalon})
  clearUploadRequest()`. Fonctions : `toast({message, description?, kind?: 'activity'|'success'|'warning'|'error'|'info',
  icon?, profile?, action?: {label, onClick}, duration?, mergeKey?, merge?(n)})` (« Annuler » → Ctrl+Z),
  `toastError(err)`, `confirmDialog({title, body?, actions: [{id, label, variant?, default?, icon?}], cancelLabel?,
  cancelPosition?: 'start'|'end', size?})` → id|null (l'action `default`, toujours la plus sûre, a le focus initial ;
  sinon « Annuler » ; ordre §10.5 « [Plutôt en suivant] [Lire maintenant] [Annuler] » = `cancelPosition: 'end'`),
  `confirmSimple({title, body?, confirmLabel, danger?})` → bool, `promptDialog({title, label, confirmLabel,
  initialValue?, placeholder?, multiline?, validate?})` → string|null, `customDialog({title?, label?, size?, render:
  (close) => node})` (focus initial : attribut `data-autofocus` sur l'élément voulu, **pas** `autoFocus`, que React
  applique avant l'ouverture du `<dialog>` ; `label` = nom accessible sans titre), `openMenu(items, anchor, {label?,
  returnFocus?})`.
- **`state/theme.ts` — `useTheme`** : `themeId, user (UserThemeSettings), registered, pageArt` ; `setTheme(id) setUser(patch)
  resetUser() registerTheme(def, source) saveCustomTheme(def) removeCustomTheme(id)` ; `allThemes()`, `resolveTheme()`,
  `effectiveOptions()`, `usePageArt()`. Application au DOM : `theme/apply.ts` (automatique).
- **`state/viewport.ts` — `useViewport`** : `width, height, viewport: 'desktop'|'tablet'|'mobile', railForced (<1100),
  panelPushed (≥1280), wide (≥1440), short (<700)` ; `useIsMobile()`.
- Autres : `state/speaker.ts` (`useSpeaker` : `enabled, name, sinkId, latencyMs, maxVolume, pinProtect, …, setEnabled,
  setOptions` ; `setEnabled(on)` → `Promise<boolean>` : désactiver avec `pinProtect` sans droits admin demande le code
  admin et résout false si refusé — c'est LA bascule à utiliser partout, Réglages compris),
  `state/connection.ts` (`useConnection` : `serverUrl, status, info, ws, connectTo, refresh` ; `useWsOpen()`),
  `state/mods.ts` (`useMods`) + `mods/runtime.tsx` (`enableMod disableMod reloadMods installMod removeMod`),
  `state/library.ts` (`toggleFavorite(track, value?)`, `canEditPlaylist(p)`, `addToPlaylist(pl, tracks)`,
  `createPlaylistInteractive(tracks?)`).
- **REST (TanStack Query, `lib/queries.ts`)** — invalidé par le WS, rien à faire : `useHome() useSearchQuery(q)
  useTracks(query) useTrackPages(query, 500)` (`data.pages.flatMap(p => p.items)`) `useTrack(id) useLyrics(id)
  useAlbums(q) useAlbum(id) useArtists(q) useArtist(id) useGenres() useFavorites() usePlaylists() usePlaylist(id)
  useZones() useServerSettings() useDevices() useScanStatus() useLibraryStats() useServerInfoQuery()` ; clés `qk.*`,
  `queryClient`, `patchTrackInCache(id, patch)`. Appels directs : `api.*` (`lib/api.ts`, toutes les routes du contrat),
  `uploadFiles(files, {zoneId, onProgress, signal})`, `coverUrl(id, 96|300|600|1200)`, `coverSizeFor(px)`.
- **Utilitaires** : `lib/format.ts` (`formatNumber`, `count(n, 'morceau', 'morceaux')`, `tracksLabel`, `formatDuration`
  « 3:09 », `formatDurationText` « 40 min 27 s », `formatDate`, `formatDateSmart`, `formatRelative`, `formatTimeOfDay`,
  `quote('x')` → « x » insécables, `greeting(name)`, `NBSP`, `NNBSP`), `lib/storage.ts` (`useSetting(key, fallback)`,
  `getSetting/setSetting` ; **toute nouvelle clé se déclare dans `SettingsSchema`**), `lib/dom.ts` (`cx`, `tip(label,
  shortcut)`, `copyText`), `lib/hooks.ts` (`useDebounced`, `useDelayedFlag` (squelettes après 150 ms), `useElementWidth`,
  `useCssVarPx`), `lib/dnd.ts` (`startTrackDrag(e, tracks)` / `endTrackDrag()` pour glisser vers playlists, Salon,
  carte « En cours » ; `@dnd-kit` pour réordonner une liste), `lib/reactions.ts` (`REACTION_LIST`), `lib/ws.ts`
  (`ws.on(type, cb)`, `ws.command(cmd)` : passer plutôt par §3), `lib/navigation.ts` (`navigate(path)` hors React).

## 3. Actions Perso / Salon (DESIGN §7) — à respecter partout

Toujours passer par `usePlayer.getState()` : ces actions appliquent les règles (ajout par défaut en Salon, doublons,
toasts de position, confirmations, droits, Mode Enceinte).

| Geste | Appel |
|---|---|
| Clic Lire / Entrée sur un morceau | `activateTrack(list, index, { source })` (Perso : lit ; Salon : **ajoute en fin**) |
| Double-clic sur un morceau | `doubleClickTrack(list, index, { source })` (Perso : lit ; Salon : **lit tout de suite pour tout le monde** via `playNowSalon`) |
| Bouton principal d'une page (« Lire » / « Ajouter au Salon ») | `playTracks(tracks, startIndex?, { source, shuffle? })` |
| Lire ensuite / Lire en dernier (contexte actif) | `enqueue(tracks, 'next' \| 'last', { source, context? })` |
| « Ajouter à la file du Salon » depuis n'importe quel contexte (Ctrl+Maj+Entrée) | `addToSalon(tracks, { source, position? })` |
| « Lire maintenant pour tout le monde… » | `playNowSalon(tracks, i?, { source })` (dialogue §10.5 intégré si d'autres écoutent) |
| Ctrl+Entrée (contexte actif) | `playNow(tracks, { source })` |
| « Passer à ce morceau… » (file du Salon) | `jumpSalon(entry)` |
| Voter / réagir | `voteSkip()`, `react(emoji)` |
| Changer de contexte (sélecteur « Écouter sur ») | `setContext('local' \| 'salon')` (jamais automatiquement ailleurs) |
| Retirer / déplacer / vider / réglages / sortie | `salonCommand({ type: 'remove', entryIds }, 'remove')`, `{type:'move', entryId, toIndex}` + `'reorder'`, `{type:'clear'}` + `'clear'` **après** `confirmDialog` §10.5, `{type:'settings', patch}`, `{type:'output', outputId}` + `'output'` |

- `source: QueueContext` = `{ type: 'album'|'playlist'|'artist'|'search'|'library'|'favorites'|'genre'|'home', id?, name? }`.
- Libellés selon `usePlayer((s) => s.context)` : Perso → `<Button variant="primary" icon={Play}>Lire</Button>` ;
  Salon → `<SplitButton variant="salon" icon={ListPlus} label="Ajouter au Salon" menu={() => [Lire ensuite dans le
  Salon, Lire maintenant pour tout le monde…]} />` ; boutons ronds `Play` → `ListPlus`, `aria-label` « Ajouter « titre » au Salon ».
- Action non autorisée : **visible mais désactivée** avec la raison (`disabled` + `disabledReason={perm.reason}` sur les
  boutons, `disabled`/`disabledReason` sur les entrées de menu). Le Mode Enceinte bloque l'écoute perso
  (« Indisponible : Mode Enceinte actif »).
- Couleur Salon = `--eu-salon` (jamais l'accent) ; texte posé dessus = `--eu-salon-contrast`.

## 4. Composants partagés (`components/index.ts`)

- `Button` `{variant?: 'primary'|'salon'|'glass'|'ghost'|'accent'|'danger', size?: 'sm'|'md'|'lg', icon?, iconEnd?,
  loading?, disabled?, disabledReason?, tooltip?, shortcut?, …<button>}` — désactivé = `aria-disabled` (reste focalisable).
- `IconButton` `{icon, label (obligatoire : aria-label + info-bulle), shortcut?, size?: 24|28|32|36|40, shape?:
  'square'|'circle', pressed? (bascule), filled?, badge?, disabled?, disabledReason?, tooltip?: string|false}`.
- `PlayButton` `{playing, size?: 32|40|44|56|64, state?: 'buffering'|'loading', label?, icon?, disabled?, disabledReason?}`.
- `SplitButton` `{label, icon?, variant?, size?, onClick, menu: () => MenuItem[], menuLabel?, disabled?, disabledReason?}`.
- `Chip` `{pressed?, selected?, icon?, kind?: 'meta', onRemove?, removeLabel?}` · `Kbd` · `Switch` `{checked, onChange,
  label?, disabled?, disabledReason?}` · `Select<T>` `{value, options: {value, label, icon?}[], onChange, label, size?}` ·
  `Segmented<T>` `{options: {value, label, icon?, disabled?, disabledReason?}[], value, onChange, label, asTabs?,
  iconOnly?, size?: 'sm'|'md'}` · `SearchField` `{value, onChange, placeholder?, label?, size?: 'md'|'lg', shortcutHint?,
  onSubmit?, onEscape?, onKeyDown?, autoFocus?, inputRef?, width?}` (Échap vide puis `onEscape`).
- `Slider` `{value, max, min?, step?, onChange?, onCommit?, label, valueText?(v), bubble?(v), disabled?, disabledReason?,
  kind?: 'progress'|'volume'}`.
- `Avatar` `{profile, size?: 16|18|20|24|28|32|36|40|64|72|96, admin? (cadenas 12 px), badge?, title?, decorative?}`
  (`decorative` dans un bouton ou une ligne déjà nommés par le prénom : masqué aux lecteurs d'écran, sinon le nom est lu
  deux fois) · `AvatarStack` `{profiles, size?: 20|24|32, max? (3), onClick? (→ bouton, popover de présence), label?}`.
- `Cover` `{coverId, colors?, size (px affichés → taille servie), alt?, radius?: 'card'|'hero'|'sm'|'xs'|'round'|'none',
  eager?, transitionName?}` (largeur 100 % du parent : **donner la taille au conteneur**) · `CoverMosaic` `{coverIds,
  size, radius?}` · `GeneratedCover` `{kind: 'favorites'|'recent'|'salon'|'empty'|'playlist', radius?}`.
- `Card` `{kind: 'album'|'artist'|'playlist'|'generated', title, subtitle?, cover, to? | onOpen?, onPlay?, menu?: () =>
  MenuItem[], badge?, current?}` (bouton Lire/Ajouter au Salon selon le contexte) · `CardGrid<T>` `{items, getKey,
  renderCard, label, minWidth?, textHeight? (52), static? (étagères)}` (virtualisée par rangées).
- `TrackList` `{rows: Track[] | TrackRow[], label, columns?: ('index'|'cover'|'title'|'artist'|'album'|'genre'|'year'|
  'plays'|'addedBy'|'addedAt'|'like'|'duration'|'more')[], source?, scope?, header?, sort?, sortable?, onSortChange?,
  onActivate?, menu?(tracks, rows), onRemove?(rows) (Suppr), onMove?(row, ±1) (Alt+↑/↓), draggableRows?, emptyState?,
  rowAttributes?(row) (ex. `data-mine`, `data-drop`)}` ; `TrackRow = {key, track, addedBy?, addedAt?, number?,
  divider?}` ; `albumRows(tracks)` (intercalaires « DISQUE 2 »). Clavier, sélection (publiée dans `useUi().selection`
  sous `scope`), états `data-playing|in-salon|unavailable`, colonnes réduites < 1100 px et sur mobile : intégrés.
- `Hero` `{label, title, subtitle?, meta?, cover, onCoverClick?, actions?, actionsEnd?, compact?}` · `ListPanel`
  `{children, footer?}` · `PageHeader` `{title, subtitle?, actions?}` · `SectionHeader` `{title, action?: {label, onClick}}`.
- `EmptyState` `{icon, title, text?, action?: {label, onClick, icon?, variant?}}` (textes §10.4) · `Banner` `{kind?,
  children, detail?, action?}` (`children` annoncé une fois — status, ou alert pour warning/error ; ce qui change souvent,
  comme un compte à rebours, va dans `detail`, hors de la région annoncée) · `Equalizer` `{playing, tone?: 'salon'}` ·
  `Skeleton`, `SkeletonRows {rows?, art?}`, `SkeletonCards {count?}` · `QrCode` `{value, size?, label?}` · `Dialog`
  `{title?, label?, size?, onCancel, actions?, children}` (focus initial : `[data-autofocus]`, sinon `[data-default]`).
- `NavItem` (barre latérale) : avec `to` = lien ; sans `to` = `<button>` (éléments des mods, accessibles au clavier).
- Info-bulle : aucun composant, attribut `data-tooltip="…"` (+ `data-shortcut`, `data-tooltip-placement="right|bottom"`).

## 5. Menus contextuels

- Entrées : `MenuItem` (`lib/ui-types.ts`) = `{label, icon?, shortcut?, onSelect?, disabled?, disabledReason?, danger?,
  default? (gras), checked?, radio?, submenu?: MenuItem[] | () => MenuItem[], tone?: 'salon'|'warning'}` |
  `SEPARATOR` | `{kind: 'label', label, tone?}`. Mobile : rendu automatiquement en feuille d'actions.
- Ouvrir : `useContextMenu(() => items, label?)` → `{onContextMenu, onKeyDown}` à étaler sur l'élément (clic droit,
  touche Menu, Maj+F10) ; bouton ⋯ : `openMenuFromButton(e, items, label?)` ; ailleurs `openMenu(items, {x, y} |
  {rect: rectOf(el), placement}, {label, returnFocus})`.
- Menus par défaut des composants (`TrackList`, `Card`, playlists de la barre latérale) : `features/library/menus.ts`
  (`trackMenu`, `albumMenu`, `artistMenu`, `playlistMenu`, enregistrés au démarrage par `registerLibraryMenus()` via
  `lib/menus-registry.ts`). **Les compléter là** (ordre exact DESIGN §8.1 : Ajouter à une playlist ›, favoris, Aller à
  l'album/l'artiste, Infos du morceau → `showTrackInfo(track)` de `app/shortcuts.tsx`, Copier le lien, Retirer de la
  playlist via `TrackMenuOptions.playlistId/entryIds`, Supprimer… admin). Un menu propre à une vue se passe en prop `menu`.

## 6. Panneau droit et surcouches

- `layout/SidePanel.tsx` rend l'onglet `useUi().panelTab` : `features/panel/QueueTab|HistoryTab|LyricsTab|ActivityTab`
  (Activité seulement en Salon ; l'en-tête « À SUIVRE · SALON » est déjà là). Le contenu va dans `.eu-side-panel__body`
  (défilant, padding 4 8 12, largeur 300–420). **Ajouter un onglet** : étendre `PanelTab` (`lib/storage.ts`), l'option
  dans `options` et la branche de rendu de `SidePanel`. Ouvrir : `useUi.getState().openPanel('lyrics')`.
- `OutputPicker` `{anchor: AnchorRect, onClose}` : popover 340 px (`.eu-output-picker` déjà stylé, position calculée
  dans le placeholder) ; ouvert par la pastille, le bouton de sortie et Ctrl+Maj+O.
- `FullscreenPlayer` / `KioskView` : `.eu-fullscreen` / `.eu-kiosk` = calque fixe plein écran (z 36) opaque, `__top`
  56 px draggable (réserve déjà la place des contrôles de fenêtre). Le reste du style dans la feuille de la vue.
- `UploadPanel` : consommer `useUi().uploadRequest` (+ `uploadToSalon`), puis `clearUploadRequest()` ;
  `.eu-upload-tray` est positionné (360 px, en bas à droite au-dessus du lecteur).

## 7. Conventions CSS

- Couches : `eu.reset, eu.tokens, eu.base, eu.components, eu.views, eu.themes, eu.user, eu.mods`. Composants partagés
  → `styles/components/*.css` (`eu.components`) ; coque → `styles/layout.css` (`eu.components`, importée par `main.tsx`) ;
  vues → `@layer eu.views`. Pas de `!important`.
- Nommage : `.eu-bloc`, `.eu-bloc__element` ; variantes `data-variant|size|kind` ; états `data-*` / ARIA
  (`aria-current|selected|pressed|expanded|disabled`). **Ni classe utilitaire, ni modificateur `--`**, ni couleur, taille
  ou durée en dur : tokens `--eu-*` (`styles/tokens.css`, `styles/themes.css`, DESIGN §2–§3, §11.4). Il n'y a ni
  `.eu-spin` (chargement = `[data-loading]`, géré par `Button`) ni `.eu-selectable` (un texte à copier, ex. un chemin,
  reçoit `user-select: text` sur son propre bloc sémantique). Texte « masqué visuellement » : règle sur l'élément de la
  vue (ex. `.eu-pin-pad__status`), pas de classe générique.
- Tokens en plus de la liste de DESIGN §11.4 (un ajout = version mineure, §11.1) : `--eu-warning-contrast`
  (icône/texte posé sur `--eu-warning` : #1d1300, blanc en Pomme) et
  `--eu-overlay-border` (bordure des surcouches : menus, dialogues, toasts, popovers, info-bulles, feuilles ; OLED :
  `--eu-border-strong`). OLED : `--eu-shadow-*` valent `0 0 #0000`, jamais `none` (dans une liste d'ombres, `none`
  invalide tout le `box-shadow`) — combiner librement une ombre utile et `var(--eu-shadow-2)`.
- Surfaces : dans `.eu-main`, **aucun `backdrop-filter`** (budget de 4 verres §2.4, et le masque de `.eu-main` coupe le
  flou) : panneaux en `--eu-panel-bg`, survols en `--eu-fill-2`, sélection `--eu-fill-3`/`--eu-accent-soft`.
- Variables de gabarit (posées par la coque) : `--eu-content-top` (haut utile sous la barre de titre / la barre mobile :
  `position: sticky; top: var(--eu-content-top)`), `--eu-chrome-bottom` (hauteur occupée en bas par le lecteur ou les
  onglets + mini-lecteur : pour un élément `fixed` flottant, ex. `.eu-selection-bar` à
  `bottom: calc(var(--eu-chrome-bottom) + 16px)`), `--eu-page-pad-x`, `--eu-gutter`, `--eu-panel-w`. Conteneurs nommés
  pour les requêtes : `eu-player` (barre du bas), `eu-titlebar` (barre de titre « LCD » ; largeur utile ≈ 850 px à
  1280×800 et 1010 px à 1440×900 dans l'appli Windows). Repli de la barre « LCD » : ‹ › (≤ 960), pile d'avatars (≤ 900),
  ligne artiste du LCD (≤ 820), Aléatoire/Répéter (≤ 760), Plein écran (≤ 720) ; la pastille garde toujours son détail
  (nom de la sortie, ou raison d'une alerte), tronqué seulement en dernier recours.
- Ordre du DOM de la coque = ordre de tabulation (§12.2) : barre de titre (+ contrôles de fenêtre) → barre latérale →
  vue → panneau droit → barre de lecture. `.eu-titlebar` est un enfant direct de `.eu-app` (positionnée à
  `--_content-left`) ; ne pas la remettre dans `.eu-content`.
- Attributs utiles : `.eu-app[data-context="local|salon"][data-shell="desktop|mobile"][data-rail][data-player-top]
  [data-panel-pushed][data-route]` ; `:root[data-theme][data-color-scheme][data-viewport][data-density][data-glass]
  [data-motion][data-platform]`. Mobile : `.eu-app[data-shell='mobile'] …` ou `:root[data-viewport='mobile'] …`.
- Mouvement : seulement `opacity`/`transform` (+ couleurs) ; le mode réduit et la fenêtre masquée sont gérés par
  `styles/base.css`. Toujours vérifier Pomme (clair) et OLED (sans verre ni ombre, bordures `--eu-border-strong`).
- Typographie (§10.1) : espace fine insécable U+202F avant `; : ! ?` (aussi dans les `aria-label`), guillemets via
  `quote()`, apostrophe droite `'` partout (comme DESIGN : « l'enceinte », « J'adore ») ; tutoiement.

## 8. Vérification visuelle

Serveurs déjà lancés : API http://localhost:4747, web http://localhost:5174 (Vite, HMR). Depuis la racine du dépôt :

```sh
node_modules/electron/dist/electron.exe scripts/dev/capture.js --url=http://localhost:5174/ --out=<png> \
  --size=1440x900 --wait=4000 \
  --storage='{"eundem.profile.id":"3W3nasaOYgcH","eundem.theme.id":"verre","eundem.player.context":"salon","eundem.ui.panelOpen":false}' \
  --before="location.hash='#/album/2c6Ejdh776YiZEJd'"
```
puis ouvrir le PNG (outil Read). Clés utiles : `eundem.profile.id` (`null` → « Qui écoute ? »), `eundem.theme.id`
(`verre|pomme|emeraude|oled|nocturne`), `eundem.player.context` (`local|salon` ; le Salon a un morceau en cours et
7 en file), `eundem.ui.panelOpen`, `eundem.ui.panelTab` (`queue|history|lyrics|activity`). Tailles à couvrir :
1440×900, 1280×800 (panneau poussé), 1000×700 (rail, panneau superposé), 820×700 (tablette), 390×844 (mobile).

- `--desktop` : rendu « appli Windows » (faux `window.eundem`, `scripts/dev/fake-bridge.cjs`, à tenir aligné sur
  `src/shared/bridge.ts`) : contrôles de fenêtre, `data-platform="electron"` ; `--storage` remplit alors les réglages
  du pont (préfixe `eundem.` facultatif),
  `--server=<url>` (défaut http://localhost:4747 ; un port mort montre le bandeau « Connexion au serveur perdue »).
- Transitions et animations sont neutralisées pendant la capture (fenêtre cachée ≈ 2 images/s) ; `--transitions` les garde.
- Lancer les captures **une par une** (même profil Electron, même localStorage partagé entre exécutions).
- Erreurs et avertissements de la page s'affichent en `[page] …` : il ne doit y en avoir aucun (hors avertissement CSP
  d'Electron). Diagnostic : `--before="console.warn(getComputedStyle(document.querySelector('.x')).width)"`.
- Forcer un état du Salon sans toucher au serveur (dans `--before`) : importer le module à l'URL réellement chargée,
  `const u = performance.getEntriesByType('resource').map(e => e.name).find(n => /\/src\/state\/salon\.ts/.test(n));
  const m = await import(u); const s = m.useSalon.getState().session;
  m.useSalon.setState({ session: { ...s, version: s.version + 100000, outputState: 'offline' } });`
  (version augmentée sinon la prochaine diffusion du serveur écrase le patch).
- Données de démo : profils Kinam `3W3nasaOYgcH` (admin sans code), Léa `AutsirSYAtRj`, Tom `rz8OW35T4mBl`,
  Inès `Mel8Ida8tqQZ` ; albums `t4MhKPzqsnU1cJXt` Basse fréquence, `2c6Ejdh776YiZEJd` Cartes postales, `zPazmr4mEdP_UZ-U`
  Néons de minuit, `IkpI8s6TGTf4N2ZO` Pluie d'été, `XY9OOwl6QpMjTc30` Satellite Hearts, `PwiX2czOV6tn-Jga` Velours ;
  playlists `q1e9HpkXaRJe` Électro du dimanche (Inès), `h09Ayffe8GZ5` Road trip (Tom), `XrjZSJOqwNut` Focus (Léa),
  `S7OOUe4FGkYp` Soirée au salon (collaborative, Kinam) ; artistes `M8B10nav1Bzuw4V3` Mira Sol, `jPiR0iN-KzGtHdDG` Lumen Drive.
- Avant de rendre : `npx tsc -p apps/desktop/tsconfig.web.json`, `npm run build:web -w @eundem/desktop`,
  `npm run build -w @eundem/desktop`.

## 9. Pièges connus

- **Vite (serveur de dev)** : un `@import` CSS vers un fichier qui n'existait pas encore reste en échec jusqu'au
  redémarrage du serveur (cache du résolveur CSS). D'où : feuilles de vue importées par le TSX, et `layout.css`
  importée par `main.tsx`. Créer le fichier CSS **avant** d'ajouter son import.
- **CORS (serveur, hors renderer — à corriger dans `apps/server/src/index.ts`)** : la prévol renvoie
  `Access-Control-Allow-Methods: GET,HEAD,POST` (défaut de @fastify/cors) ; un renderer d'une autre origine (Electron en
  dev sur localhost, capture `--desktop`, et selon l'en-tête Origin l'appli installée en file://) voit PUT/PATCH/DELETE
  bloqués (favoris, playlists, profils, réglages, zones, PIN, enceintes), signalés à tort comme « Impossible de joindre
  le serveur ». Correctif côté serveur : `methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']`. La version web
  (même origine) n'est pas concernée.
- Sortie « enceinte déconnectée » : le serveur met le Salon en pause (`errorKind: 'output'`) et diffuse alors
  `playback.status: 'paused'` sans l'erreur : les autres appareils voient « EN PAUSE », pas « Enceinte déconnectée »
  (l'alerte `sink-lost` de `salonAlert()` n'apparaît que brièvement). Seul l'hôte affiche bandeau, toast et notification.
- `PinPad` est exporté par `views/onboarding/OnboardingView.tsx` ; `ProfileFields` y reste interne (styles
  `.eu-pin-pad`, `.eu-profile-form` globaux) : l'exporter si Réglages › Profils en a besoin.
- Scripts de mods : exécutés seulement s'ils ont été confirmés (réglage `mods.scriptConfirmed`, écrit par `enableMod`) ;
  un mod qui gagne un script par édition sur disque est désactivé avec un toast « Activer… ».
- Raccourcis à chiffres : Ctrl+1…8 testent `e.code` (touche physique, AZERTY) ; les réactions 1…6 testent `e.key`
  (en AZERTY : Maj + chiffre, ou pavé numérique — la touche 6 sans Maj reste « − » pour le décalage des paroles).
- La sélection de `TrackList` est interne : `useUi().selection` la publie mais ne la pilote pas (une barre de sélection
  avec ✕ devra ajouter un moyen de la vider).
- La visite `--screenshot-tour` (ARCHITECTURE §5) n'est pas encore implémentée côté renderer (`launchArgs.screenshotTour`).
