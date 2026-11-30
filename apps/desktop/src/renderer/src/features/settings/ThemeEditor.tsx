/**
 * Éditeur de thème `.eu-theme-editor` (DESIGN §6.15) : tiroir de 380 px à droite, l'appli réelle sert d'aperçu en
 * direct. Chaque réglage écrit dans `useTheme.user` (couche eu.user, appliquée tout de suite par theme/apply.ts).
 * Pied : Exporter · Importer… · Réinitialiser · Enregistrer (thème perso : desktop → mod via bridge.mods.saveTheme,
 * web → stockage local).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Download, ImagePlus, RotateCcw, Save, Upload, X } from 'lucide-react';
import { Button, IconButton } from '../../components/Button';
import { Segmented, Select, Switch } from '../../components/Field';
import { Slider } from '../../components/Slider';
import { errorMessage } from '../../lib/errors';
import { formatPercent, NNBSP, quote } from '../../lib/format';
import type { UserThemeSettings } from '../../lib/storage';
import { effectiveOptions, resolveTheme, useTheme } from '../../state/theme';
import { confirmDialog, promptDialog, toast } from '../../state/ui';
import { builtinTheme } from '../../theme/builtin';
import { contrastRatio, readableOn, rgbToHex } from '../../theme/color';
import { downloadTheme, freeThemeId, pickThemeFile, slugify, snapshotTheme } from './themeIo';

const ACCENTS = ['#f4f3ef', '#ffd84d', '#ff5c93', '#e879f9', '#3ddc97', '#48dbfb', '#7aa2ff', '#c8f169'];
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="eu-theme-editor__section">
      <h3 className="eu-theme-editor__section-title">{title}</h3>
      {children}
    </section>
  );
}

function Field({ label, children, inline, hint }: { label: string; children: ReactNode; inline?: boolean; hint?: ReactNode }) {
  return (
    <div className="eu-theme-editor__field" data-inline={inline || undefined}>
      <span className="eu-theme-editor__label">{label}</span>
      {children}
      {hint && <span className="eu-theme-editor__hint">{hint}</span>}
    </div>
  );
}

function readVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--eu-${name}`).trim();
}

/** « rgb(143, 168, 255) » → « #8fa8ff » (l'accent dynamique est calculé en rgb) ; un hexadécimal passe tel quel. */
function toHex(v: string): string {
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(v);
  return m ? rgbToHex([Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255]) : v;
}

/**
 * Identifiant d'enregistrement : un thème intégré n'est jamais remplacé (suffixe -2, -3…) ; un thème perso ou de mod
 * existant est remplacé seulement après confirmation (« Garder les deux » → suffixe). null = annulé.
 */
async function chooseThemeId(id: string): Promise<string | null> {
  if (builtinTheme(id)) return freeThemeId(id);
  const existing = useTheme.getState().registered.find((r) => r.def.id === id);
  if (!existing) return id;
  const r = await confirmDialog({
    title: `Remplacer ${quote(existing.def.name)}${NNBSP}?`,
    body: 'Un thème porte déjà cet identifiant. Tu peux le remplacer ou garder les deux.',
    actions: [
      { id: 'both', label: 'Garder les deux', default: true },
      { id: 'replace', label: 'Remplacer', variant: 'danger' },
    ],
  });
  if (r === 'replace') return id;
  return r === 'both' ? freeThemeId(id) : null;
}

/** Valeur d'une variable telle que le thème la définit (sans la couche de l'éditeur, qui ne vise que :root). */
function themeVar(themeId: string, name: string): string {
  const probe = document.createElement('span');
  probe.dataset.themeScope = themeId;
  probe.hidden = true;
  document.body.append(probe);
  const v = getComputedStyle(probe).getPropertyValue(`--eu-${name}`).trim();
  probe.remove();
  return v;
}

function ratioText(r: number): string {
  return `${r.toFixed(1).replace('.', ',')}:1`;
}

export function ThemeEditor({ onClose }: { onClose: () => void }) {
  const user = useTheme((s) => s.user);
  const themeId = useTheme((s) => s.themeId);
  const registered = useTheme((s) => s.registered);
  const theme = resolveTheme({ themeId, registered });
  const opts = effectiveOptions({ themeId, registered, user });
  const set = (patch: Partial<UserThemeSettings>) => useTheme.getState().setUser(patch);
  const initialUser = useRef(user);
  const [hexDraft, setHexDraft] = useState(user.accent ?? '');
  const [busy, setBusy] = useState(false);
  const [vars, setVars] = useState({ accent: '', bg: '', contrast: '', glass: 0.6, radius: 1, blur: 64, dim: 0.35 });

  // Valeurs effectives lues après application (pour les curseurs sans valeur perso et le contrôle de contraste).
  useEffect(() => {
    const id = requestAnimationFrame(() =>
      setVars({
        accent: toHex(readVar('accent')),
        bg: toHex(readVar('bg')),
        contrast: toHex(themeVar(themeId, 'accent-contrast')),
        glass: parseFloat(readVar('glass')) || 0,
        radius: parseFloat(readVar('radius-k')) || 1,
        blur: parseFloat(readVar('art-blur')) || 0,
        dim: parseFloat(readVar('art-dim')) || 0,
      }),
    );
    return () => cancelAnimationFrame(id);
  }, [user, themeId, registered]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Phase de bulle : un menu (Select de police), une feuille ou un dialogue ouvert traite Échap d'abord.
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open], .eu-menu, .eu-sheet')) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const accent = user.accent && !opts.dynamicAccent ? user.accent : vars.accent;
  const contrast = useMemo(() => {
    if (!/^#[0-9a-f]{6}$/i.test(accent)) return null;
    const onBg = /^#[0-9a-f]{6}$/i.test(vars.bg) ? contrastRatio(accent, vars.bg) : null;
    const themeText = /^#[0-9a-f]{6}$/i.test(vars.contrast) ? vars.contrast : null;
    const onBtn = themeText ? contrastRatio(accent, themeText) : null;
    return { onBg, onBtn, fixed: readableOn(accent), fixedRatio: contrastRatio(accent, readableOn(accent)) };
  }, [accent, vars.bg, vars.contrast]);

  const commitHex = (v: string) => {
    const hex = v.trim().startsWith('#') ? v.trim() : `#${v.trim()}`;
    if (/^#[0-9a-f]{6}$/i.test(hex)) set({ accent: hex.toLowerCase(), dynamicAccent: false });
    else setHexDraft(user.accent ?? '');
  };

  const pickImage = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      if (file.size > MAX_IMAGE_BYTES) {
        toast({ message: `${quote(file.name)} dépasse 4 Mo.`, kind: 'error' });
        return;
      }
      const reader = new FileReader();
      reader.onload = () => set({ background: 'image', backgroundImage: String(reader.result) });
      reader.readAsDataURL(file);
    };
    input.click();
  };

  const save = async () => {
    const name = await promptDialog({
      title: 'Enregistrer comme thème',
      label: 'Nom du thème',
      confirmLabel: 'Enregistrer',
      initialValue: theme.id.startsWith('verre') ? 'Mon thème' : `${theme.name} perso`,
      validate: (v) => (v.trim() ? null : 'Donne un nom au thème.'),
    });
    if (!name) return;
    const id = await chooseThemeId(slugify(name));
    if (!id) return;
    setBusy(true);
    try {
      const def = snapshotTheme(name, id);
      const { background, backgroundImage, palette } = useTheme.getState().user;
      await useTheme.getState().saveCustomTheme(def);
      useTheme.getState().setTheme(def.id);
      useTheme.getState().resetUser();
      // « Une seule couleur » n'est pas figée dans le thème (cf. snapshotTheme) : la palette reste un réglage.
      if (palette) useTheme.getState().setUser({ palette });
      // L'image de fond n'est pas dans le thème (cf. snapshotTheme) : on la garde sur cet appareil.
      if (background === 'image' && backgroundImage) useTheme.getState().setUser({ background, backgroundImage });
      initialUser.current = useTheme.getState().user;
      toast({ message: `Thème ${quote(def.name)} enregistré`, kind: 'success' });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const importTheme = async () => {
    try {
      const picked = await pickThemeFile();
      if (!picked) return;
      const id = await chooseThemeId(picked.id);
      if (!id) return;
      const def = { ...picked, id };
      await useTheme.getState().saveCustomTheme(def);
      useTheme.getState().setTheme(def.id);
      useTheme.getState().resetUser();
      toast({ message: `Thème ${quote(def.name)} importé`, kind: 'success' });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    }
  };

  const changed = Object.keys(user).length > 0;

  // Rendu dans .eu-app (hors de .eu-page, dont l'animation d'entrée crée un bloc conteneur pour position: fixed).
  const host = document.querySelector('.eu-app') ?? document.body;
  return createPortal(
    <aside className="eu-theme-editor" aria-label="Éditeur de thème">
      <header className="eu-theme-editor__header">
        <div className="eu-theme-editor__titles">
          <h2 className="eu-theme-editor__title">Éditeur de thème</h2>
          <span className="eu-theme-editor__subtitle">Basé sur {theme.name} · aperçu en direct</span>
        </div>
        <IconButton icon={X} label="Fermer l'éditeur" size={32} onClick={onClose} />
      </header>

      <div className="eu-theme-editor__body">
        <Section title="Couleurs">
          <Field label="Accent">
            <div className="eu-swatches" role="radiogroup" aria-label="Accent">
              {ACCENTS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  className="eu-swatch"
                  aria-label={c}
                  aria-checked={!opts.dynamicAccent && user.accent === c}
                  style={{ ['--eu-swatch' as string]: c }}
                  onClick={() => {
                    setHexDraft(c);
                    set({ accent: c, dynamicAccent: false });
                  }}
                >
                  {!opts.dynamicAccent && user.accent === c && <Check size={14} strokeWidth={3} aria-hidden="true" />}
                </button>
              ))}
            </div>
            <div className="eu-theme-editor__row">
              <input
                className="eu-input"
                data-mono
                aria-label="Accent (hexadécimal)"
                placeholder={vars.accent || '#f4f3ef'}
                value={hexDraft}
                maxLength={7}
                spellCheck={false}
                onChange={(e) => setHexDraft(e.target.value)}
                onBlur={(e) => e.target.value && commitHex(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && commitHex(hexDraft)}
              />
              <input
                type="color"
                className="eu-theme-editor__color"
                aria-label="Choisir l'accent"
                value={/^#[0-9a-f]{6}$/i.test(accent) ? accent : '#f4f3ef'}
                onChange={(e) => {
                  setHexDraft(e.target.value);
                  set({ accent: e.target.value, dynamicAccent: false });
                }}
              />
            </div>
          </Field>
          <Field label="Tirer de la pochette" inline>
            <Switch label="Tirer l'accent de la pochette" checked={opts.dynamicAccent} onChange={(on) => set({ dynamicAccent: on })} />
          </Field>
          {contrast && contrast.onBtn !== null && contrast.onBtn < 4.5 && (
            <p className="eu-theme-editor__warning" role="status">
              Contraste insuffisant ({ratioText(contrast.onBtn)}){NNBSP}: le texte des boutons passera en {contrast.fixed === '#111111' ? 'noir' : 'blanc'} ({ratioText(contrast.fixedRatio)}).
            </p>
          )}
          {contrast && contrast.onBg !== null && contrast.onBg < 3 && (
            <p className="eu-theme-editor__warning" role="status">
              Accent peu lisible sur le fond ({ratioText(contrast.onBg)}){NNBSP}: choisis une teinte plus {readableOn(vars.bg) === '#ffffff' ? 'claire' : 'foncée'}.
            </p>
          )}
          <Field label="Fond">
            <Segmented
              label="Fond"
              size="sm"
              value={opts.background}
              onChange={(v) => (v === 'image' && !user.backgroundImage ? pickImage() : set({ background: v }))}
              options={[
                { value: 'artwork', label: 'Pochette floue' },
                { value: 'gradient', label: 'Dégradé' },
                { value: 'solid', label: 'Uni' },
                { value: 'image', label: 'Image' },
              ]}
            />
          </Field>
          {opts.background === 'image' && (
            <Field label="Image" hint="L'image reste sur cet appareil : elle n'est incluse ni dans le thème enregistré, ni dans l'export.">
              <Button size="sm" icon={ImagePlus} onClick={pickImage}>
                {user.backgroundImage ? "Changer l'image…" : 'Choisir une image…'}
              </Button>
            </Field>
          )}
          <Field label="Flou" hint={`${Math.round(user.blur ?? vars.blur)} px`}>
            <Slider label="Flou du fond" min={0} max={120} step={4} value={user.blur ?? vars.blur} valueText={(v) => `${Math.round(v)} px`} onChange={(v) => set({ blur: Math.round(v) })} />
          </Field>
          <Field label="Assombrissement" hint={formatPercent(user.dim ?? vars.dim)}>
            <Slider label="Assombrissement du fond" min={0} max={0.8} step={0.05} value={user.dim ?? vars.dim} valueText={(v) => formatPercent(v)} onChange={(v) => set({ dim: Math.round(v * 100) / 100 })} />
          </Field>
          <Field label="Le fond suit">
            <Segmented
              label="Le fond suit"
              size="sm"
              value={user.backgroundFollows ?? 'page'}
              onChange={(v) => set({ backgroundFollows: v })}
              options={[
                { value: 'page', label: 'La page' },
                { value: 'track', label: 'Le morceau en cours' },
              ]}
            />
          </Field>
        </Section>

        <Section title="Verre">
          <Field label="Intensité du verre" hint={formatPercent(user.glass ?? vars.glass)}>
            <Slider label="Intensité du verre" min={0} max={1} step={0.05} value={user.glass ?? vars.glass} valueText={(v) => formatPercent(v)} onChange={(v) => set({ glass: Math.round(v * 100) / 100 })} />
          </Field>
          <Field label="Économie d'effets" inline>
            <Switch label="Économie d'effets" checked={!!user.saveEffects} onChange={(on) => set({ saveEffects: on })} />
          </Field>
        </Section>

        <Section title="Forme">
          <Field label="Rayons" hint={formatPercent(user.radiusK ?? vars.radius)}>
            <Slider label="Rayons" min={0} max={1.5} step={0.05} value={user.radiusK ?? vars.radius} valueText={(v) => formatPercent(v)} onChange={(v) => set({ radiusK: Math.round(v * 100) / 100 })} />
          </Field>
          <Field label="Densité">
            <Segmented
              label="Densité"
              size="sm"
              value={opts.density}
              onChange={(v) => set({ density: v })}
              options={[
                { value: 'compact', label: 'Compacte' },
                { value: 'comfortable', label: 'Confortable' },
              ]}
            />
          </Field>
        </Section>

        <Section title="Typographie">
          <Field label="Police du texte" inline>
            <Select
              label="Police du texte"
              size="sm"
              value={user.fontText === 'system' ? 'system' : 'inter'}
              onChange={(v) => set({ fontText: v })}
              options={[
                { value: 'inter', label: 'Archivo' },
                { value: 'system', label: 'Système (Segoe UI)' },
              ]}
            />
          </Field>
          <Field label="Titres" inline>
            <Select
              label="Titres"
              size="sm"
              value={user.fontDisplay === 'inter' ? 'inter' : 'theme'}
              onChange={(v) => set({ fontDisplay: v === 'theme' ? undefined : v })}
              options={[
                { value: 'theme', label: 'Ceux du thème' },
                { value: 'inter', label: 'Largeur normale' },
              ]}
            />
          </Field>
        </Section>

        <Section title="Disposition">
          <Field label="Barre latérale">
            <Segmented
              label="Barre latérale"
              size="sm"
              value={opts.sidebar}
              onChange={(v) => set({ sidebar: v })}
              options={[
                { value: 'full', label: 'Complète' },
                { value: 'rail', label: 'Icônes seules' },
              ]}
            />
          </Field>
          <Field label="Barre de lecture">
            <Segmented
              label="Barre de lecture"
              size="sm"
              value={opts.playerPosition}
              onChange={(v) => set({ playerPosition: v })}
              options={[
                { value: 'bottom', label: 'Flottante en bas' },
                { value: 'top', label: 'En haut' },
              ]}
            />
          </Field>
        </Section>

        <Section title="Mouvement">
          <Field label="Animations">
            <Segmented
              label="Animations"
              size="sm"
              value={user.motion ?? 'system'}
              onChange={(v) => set({ motion: v })}
              options={[
                { value: 'system', label: 'Système' },
                { value: 'full', label: 'Complètes' },
                { value: 'reduced', label: 'Réduites' },
              ]}
            />
          </Field>
          <Field label="Mouvement du fond" inline>
            <Switch label="Mouvement du fond" checked={user.backgroundMotion !== false} onChange={(on) => set({ backgroundMotion: on })} />
          </Field>
          <Field label="Flou de profondeur des paroles" inline>
            <Switch label="Flou de profondeur des paroles" checked={user.lyricsBlur !== false} onChange={(on) => set({ lyricsBlur: on })} />
          </Field>
        </Section>
      </div>

      <footer className="eu-theme-editor__footer">
        <IconButton icon={Download} label="Exporter" size={32} onClick={() => downloadTheme(snapshotTheme(theme.name, slugify(`${theme.name}-perso`)))} />
        <IconButton icon={Upload} label="Importer…" size={32} onClick={() => void importTheme()} />
        <Button
          size="sm"
          variant="ghost"
          icon={RotateCcw}
          disabled={!changed}
          onClick={() => {
            useTheme.getState().resetUser();
            setHexDraft('');
          }}
        >
          Réinitialiser
        </Button>
        <span className="eu-settings__spacer" />
        <Button size="sm" variant="accent" icon={Save} loading={busy} onClick={() => void save()}>
          Enregistrer
        </Button>
      </footer>
    </aside>,
    host,
  );
}
