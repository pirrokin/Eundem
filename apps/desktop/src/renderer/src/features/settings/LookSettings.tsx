/**
 * Réglages › Apparence › « Couleurs et fenêtre » : réglages directs, sans ouvrir l'éditeur.
 *  - palette complète ou « une seule couleur » (le Salon suit alors la couleur principale) ;
 *  - couleur principale (ou celle de la pochette), couleur du Salon, couleur des boutons ;
 *  - image de fond (PNG, JPEG, WebP) ;
 *  - transparence de la fenêtre (appli Windows) : le bureau se devine, flouté, derrière tout le fond, image comprise.
 * Tout est rangé dans les retouches de l'utilisateur (`theme.user`) : cela s'applique par-dessus le thème choisi.
 */
import { useRef } from 'react';
import { Check, ImageOff, ImagePlus, Pipette } from 'lucide-react';
import { Button } from '../../components/Button';
import { Segmented } from '../../components/Field';
import { Slider } from '../../components/Slider';
import { bridge } from '../../lib/env';
import { errorMessage } from '../../lib/errors';
import { quote } from '../../lib/format';
import { effectiveOptions, useTheme } from '../../state/theme';
import { toast } from '../../state/ui';
import { SettingRow } from '../../views/settings/parts';
import { ThemePreview } from './ThemePreview';

const COLORS = ['#f4f3ef', '#ffd84d', '#ff8a3d', '#ff5c93', '#e879f9', '#3ddc97', '#48dbfb', '#7aa2ff', '#c8f169'];
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/** Nuancier : « valeur du thème » (ou autre choix automatique) + couleurs proposées + couleur libre. */
function ColorChoice({ label, autoLabel, value, onChange }: { label: string; autoLabel: string; value: string | null; onChange: (v: string | null) => void }) {
  return (
    <div className="eu-swatches" role="radiogroup" aria-label={label}>
      <button type="button" role="radio" aria-checked={value === null} className="eu-quick-theme__auto" onClick={() => onChange(null)}>
        {autoLabel}
      </button>
      {COLORS.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={c} className="eu-swatch" style={{ ['--eu-swatch' as string]: c }} onClick={() => onChange(c)}>
          {value === c && <Check size={14} strokeWidth={3} aria-hidden="true" />}
        </button>
      ))}
      <label className="eu-swatch eu-swatch--custom" data-tooltip="Couleur libre" aria-label={`${label} : couleur libre`}>
        <Pipette size={14} strokeWidth={2} aria-hidden="true" />
        <input type="color" value={value ?? '#f4f3ef'} onChange={(e) => onChange(e.target.value.toLowerCase())} />
      </label>
    </div>
  );
}

export function LookSettings() {
  const user = useTheme((s) => s.user);
  const themeFollowsArt = useTheme((s) => effectiveOptions({ ...s, user: {} }).dynamicAccent);
  const set = useTheme((s) => s.setUser);
  const fileInput = useRef<HTMLInputElement>(null);
  const single = user.palette === 'single';
  const accent = user.accent && !user.dynamicAccent ? user.accent : null;
  const alpha = Math.round((user.windowAlpha ?? 0) * 100);
  const hasImage = user.background === 'image' && !!user.backgroundImage;

  const pickImage = (file: File | undefined) => {
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      toast({ message: 'Image attendue : PNG, JPEG ou WebP.', kind: 'error' });
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast({ message: `${quote(file.name)} dépasse 4 Mo.`, kind: 'error' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => set({ background: 'image', backgroundImage: String(reader.result) });
    reader.onerror = () => toast({ message: errorMessage(reader.error), kind: 'error' });
    reader.readAsDataURL(file);
  };

  const themeBackground = useTheme((s) => effectiveOptions(s).background);
  return (
    <>
      <div className="eu-look__preview">
        <ThemePreview
          background={hasImage ? 'image' : themeBackground === 'solid' ? 'solid' : 'artwork'}
          image={user.backgroundImage}
          accent={accent}
          salon={user.salon}
          buttons={user.buttons}
          single={single}
          windowAlpha={bridge?.canTranslucent ? user.windowAlpha : 0}
          label="Aperçu des réglages en cours"
        />
      </div>
      <SettingRow label="Palette" help={single ? 'Une seule couleur dans toute l’appli, Salon compris.' : 'Le Salon garde sa propre couleur.'}>
        <Segmented
          label="Palette"
          size="sm"
          value={single ? 'single' : 'full'}
          onChange={(v) => set({ palette: v === 'single' ? 'single' : undefined })}
          options={[
            { value: 'full', label: 'Complète' },
            { value: 'single', label: 'Une seule couleur' },
          ]}
        />
      </SettingRow>
      <SettingRow label="Couleur principale" help="Liens, éléments actifs, lecture en cours." stack>
        <ColorChoice
          label="Couleur principale"
          autoLabel={themeFollowsArt ? 'Suit la pochette' : 'Thème'}
          value={accent}
          onChange={(v) => set(v ? { accent: v, dynamicAccent: false } : { accent: undefined, dynamicAccent: undefined })}
        />
      </SettingRow>
      {!single && (
        <SettingRow label="Couleur du Salon" help="Bouton « Rejoindre le Salon », file commune, contour de la barre de lecture." stack>
          <ColorChoice label="Couleur du Salon" autoLabel="Thème" value={user.salon ?? null} onChange={(v) => set({ salon: v ?? undefined })} />
        </SettingRow>
      )}
      <SettingRow label="Couleur des boutons" help="Boutons principaux : Lire, Créer, Enregistrer." stack>
        <ColorChoice label="Couleur des boutons" autoLabel="Thème" value={user.buttons ?? null} onChange={(v) => set({ buttons: v ?? undefined })} />
      </SettingRow>
      <SettingRow label="Image de fond" help={hasImage ? 'Ton image remplace la pochette floue.' : 'PNG, JPEG ou WebP, 4 Mo au plus.'}>
        <div className="eu-look__image">
          {hasImage && <span className="eu-look__thumb" style={{ backgroundImage: `url("${user.backgroundImage}")` }} aria-hidden="true" />}
          <Button size="sm" icon={ImagePlus} onClick={() => fileInput.current?.click()}>
            {hasImage ? 'Changer…' : 'Choisir une image…'}
          </Button>
          {hasImage && (
            <Button size="sm" variant="ghost" icon={ImageOff} onClick={() => set({ background: undefined, backgroundImage: undefined })}>
              Retirer
            </Button>
          )}
          <input
            ref={fileInput}
            type="file"
            accept={IMAGE_TYPES.join(',')}
            hidden
            onChange={(e) => {
              pickImage(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      </SettingRow>
      {bridge?.canTranslucent && (
        <SettingRow
          label="Transparence de la fenêtre"
          help={alpha === 0 ? 'Opaque. Monte un peu pour deviner le bureau derrière la fenêtre (Windows 11).' : `${alpha} % · le bureau se devine, flouté, derrière le fond${hasImage ? ' et ton image' : ''}.`}
          stack
        >
          <Slider label="Transparence de la fenêtre" min={0} max={40} step={1} value={alpha} valueText={(v) => `${v} %`} bubble={(v) => `${v} %`} onChange={(v) => set({ windowAlpha: v > 0 ? Math.round(v) / 100 : undefined })} />
        </SettingRow>
      )}
    </>
  );
}
