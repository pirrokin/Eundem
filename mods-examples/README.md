# Exemples de mods Eundem

Quatre mods prêts à installer, à lire comme des modèles. Le guide complet est dans [`docs/MODDING.md`](../docs/MODDING.md).

| Dossier | Type | Ce qu'il montre |
|---|---|---|
| [`aurore/`](aurore/) | Thème sombre | Un `ThemeDefinition` complet dans le manifeste (options + variables `--eu-*`), fond « Dégradé » avec `backgroundValue`, CSS limité au thème (`:root[data-theme='aurore']`). |
| [`papier/`](papier/) | Thème clair | Thème `colorScheme: "light"`, barre de lecture en haut, ombres adaptées au clair, décor de fond (`.eu-backdrop__decor`) en CSS. |
| [`horloge-laterale/`](horloge-laterale/) | Mod à script | `api.ui.addSidebarItem` mis à jour chaque minute, `api.ui.toast`, `api.storage`, nettoyage des minuteurs. |
| [`halo-reactif/`](halo-reactif/) | Mod à script + CSS | `api.audio.getAnalyser()` (écoute perso), `api.on('playstate')`, calque DOM créé et retiré par le mod, pause quand la fenêtre est masquée, respect du mouvement réduit. |

## Installer

Dans l'appli Windows : **Réglages › Mods › Installer depuis un dossier ou un .zip…**, puis choisis un des dossiers
ci-dessus (ou une archive .zip qui le contient). Tu peux aussi copier le dossier tel quel dans
`%APPDATA%\Eundem\mods\` : il apparaît aussitôt (rechargement à chaud).

- Les **thèmes** s'activent avec l'interrupteur de leur carte, puis se choisissent dans **Réglages › Apparence**.
- Les **mods à script** demandent une confirmation à l'activation : leur code s'exécute dans l'appli. N'active que des
  mods de confiance. Les scripts ne fonctionnent pas dans la version web (navigateur).

## Modifier un exemple

Copie le dossier, change l'`id` du manifeste (2 à 48 caractères parmi `a-z`, `0-9` et `-`) et son `name`, puis
modifie les fichiers : avec le rechargement à chaud activé, chaque enregistrement est appliqué sans redémarrer.
