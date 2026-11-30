/**
 * Réglages › Apparence (DESIGN §6.15) : cartes de thème `.eu-theme-card` 160×100 (mini-interface en CSS qui lit les
 * tokens du thème via `[data-theme-scope]`, pas une image) — 5 thèmes intégrés, puis thèmes des mods et thèmes perso ;
 * « Nouveau thème… » ouvre l'éditeur `.eu-theme-editor` (aperçu en direct sur l'appli réelle).
 */
import { useState } from 'react';
import { Check, Download, MoreHorizontal, Palette, Plus, SlidersHorizontal, Trash2, Upload } from 'lucide-react';
import type { ThemeDefinition } from '@eundem/shared';
import { Button } from '../../../components/Button';
import { openMenuFromButton } from '../../../components/Menu';
import { bridge } from '../../../lib/env';
import { errorMessage } from '../../../lib/errors';
import { NNBSP, quote } from '../../../lib/format';
import { SEPARATOR, type MenuItem } from '../../../lib/ui-types';
import { allThemes, useTheme } from '../../../state/theme';
import { confirmSimple, toast } from '../../../state/ui';
import { BUILTIN_THEMES } from '../../../theme/builtin';
import { ThemeEditor } from '../../../features/settings/ThemeEditor';
import { downloadTheme, pickThemeFile } from '../../../features/settings/themeIo';
import { removeMod } from '../../../mods/runtime';
import { SettingGroup, SettingRow } from '../parts';

function ThemeCard({ def, source, active, onSelect }: { def: ThemeDefinition; source: string | null; active: boolean; onSelect: () => void }) {
  const builtin = source === null;
  const menu = (): MenuItem[] => {
    const items: MenuItem[] = [{ label: 'Exporter', icon: Download, onSelect: () => downloadTheme(def) }];
    if (source === 'custom' || (source?.startsWith('mod:') && bridge)) {
      items.push(SEPARATOR, {
        label: 'Supprimer…',
        icon: Trash2,
        danger: true,
        onSelect: async () => {
          const ok = await confirmSimple({
            title: `Supprimer le thème ${quote(def.name)}${NNBSP}?`,
            body: source === 'custom' ? 'Il disparaît de cet appareil.' : 'Le dossier du mod part à la corbeille.',
            confirmLabel: 'Supprimer',
            danger: true,
          });
          if (!ok) return;
          try {
            if (source === 'custom') useTheme.getState().removeCustomTheme(def.id);
            else await removeMod(source!.slice(4));
            if (useTheme.getState().themeId === def.id) useTheme.getState().setTheme('verre');
            toast({ message: `Thème ${quote(def.name)} supprimé`, kind: 'success' });
          } catch (err) {
            toast({ message: errorMessage(err), kind: 'error' });
          }
        },
      });
    }
    return items;
  };
  return (
    <div className="eu-theme-card" data-active={active || undefined} data-source={builtin ? 'builtin' : source?.startsWith('mod:') ? 'mod' : 'custom'}>
      <button type="button" className="eu-theme-card__button" role="radio" aria-checked={active} onClick={onSelect} aria-label={`Thème ${def.name}`}>
        <span
          className="eu-theme-card__preview"
          data-theme-scope={def.id}
          data-color-scheme={def.options.colorScheme}
          data-sidebar={def.options.sidebar}
          data-player-position={def.options.playerPosition}
          aria-hidden="true"
        >
          <span className="eu-theme-card__sidebar">
            <i />
            <i />
            <i />
          </span>
          <span className="eu-theme-card__main">
            <span className="eu-theme-card__title" />
            <span className="eu-theme-card__tiles">
              <i />
              <i />
              <i />
            </span>
            <span className="eu-theme-card__pill" />
          </span>
          <span className="eu-theme-card__player">
            <i />
            <b />
          </span>
          {active && (
            <span className="eu-theme-card__check">
              <Check size={12} strokeWidth={3} />
            </span>
          )}
        </span>
        <span className="eu-theme-card__name">{def.name}</span>
        <span className="eu-theme-card__meta">{builtin ? (def.options.colorScheme === 'light' ? 'Clair' : 'Sombre') : source?.startsWith('mod:') ? 'Mod' : 'Perso'}</span>
      </button>
      {!builtin && (
        <button type="button" className="eu-theme-card__more" aria-label={`Plus d'options pour ${def.name}`} data-tooltip="Plus d'options" onClick={(e) => openMenuFromButton(e, menu(), def.name)}>
          <MoreHorizontal size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function AppearanceSection() {
  const themeId = useTheme((s) => s.themeId);
  const registered = useTheme((s) => s.registered);
  const userChanged = useTheme((s) => Object.keys(s.user).length > 0);
  const [editing, setEditing] = useState(false);
  const themes = allThemes({ registered });
  const sourceOf = (id: string) => (BUILTIN_THEMES.some((t) => t.id === id) ? null : (registered.find((r) => r.def.id === id)?.source ?? 'custom'));

  const importTheme = async () => {
    try {
      const def = await pickThemeFile();
      if (!def) return;
      await useTheme.getState().saveCustomTheme(def);
      useTheme.getState().setTheme(def.id);
      toast({ message: `Thème ${quote(def.name)} importé`, kind: 'success' });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    }
  };

  return (
    <>
      <SettingGroup
        title="Thème"
        kind="bare"
        description={userChanged ? "Tes réglages de l'éditeur s'appliquent par-dessus le thème choisi." : undefined}
      >
        <div className="eu-settings__themes" role="radiogroup" aria-label="Thème">
          {themes.map((t) => (
            <ThemeCard key={t.id} def={t} source={sourceOf(t.id)} active={t.id === themeId} onSelect={() => useTheme.getState().setTheme(t.id)} />
          ))}
          <div className="eu-theme-card" data-kind="new">
            <button type="button" className="eu-theme-card__button" onClick={() => setEditing(true)}>
              <span className="eu-theme-card__preview" data-kind="new" aria-hidden="true">
                <Plus size={22} strokeWidth={1.75} />
              </span>
              <span className="eu-theme-card__name">Nouveau thème…</span>
              <span className="eu-theme-card__meta">Duplique le thème actif</span>
            </button>
          </div>
        </div>
      </SettingGroup>
      <SettingGroup title="Personnalisation">
        <SettingRow label="Éditeur de thème" help={`Accent, fond, verre, rayons, police, densité, disposition${NNBSP}: l'appli sert d'aperçu en direct.`} icon={Palette}>
          <Button size="sm" variant={editing ? 'accent' : 'glass'} icon={SlidersHorizontal} aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
            {editing ? "Fermer l'éditeur" : "Ouvrir l'éditeur"}
          </Button>
        </SettingRow>
        <SettingRow label="Importer un thème" help="Fichier .json exporté depuis Eundem (ou manifeste d'un mod de thème).">
          <Button size="sm" icon={Upload} onClick={() => void importTheme()}>
            Importer…
          </Button>
        </SettingRow>
        {userChanged && (
          <SettingRow label="Réinitialiser" help="Revenir aux réglages du thème, sans retouche.">
            <Button size="sm" variant="ghost" onClick={() => useTheme.getState().resetUser()}>
              Réinitialiser
            </Button>
          </SettingRow>
        )}
      </SettingGroup>
      {editing && <ThemeEditor onClose={() => setEditing(false)} />}
    </>
  );
}
