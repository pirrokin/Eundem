/**
 * Création de thème rapide (Réglages › Apparence) : une couleur, un fond, un nom, « Créer » — sans passer par
 * l'éditeur complet. On peut aussi déposer sur le bloc un fichier de thème (.json) pour l'importer, ou une image pour
 * en faire le fond. Le thème part du thème Verre ; l'éditeur reste là pour les réglages fins.
 */
import { useRef, useState, type DragEvent } from 'react';
import { Check, ImagePlus, Pipette, Plus } from 'lucide-react';
import type { ThemeDefinition } from '@eundem/shared';
import { Button } from '../../components/Button';
import { Segmented } from '../../components/Field';
import { errorMessage } from '../../lib/errors';
import { quote } from '../../lib/format';
import { useTheme } from '../../state/theme';
import { toast } from '../../state/ui';
import { BUILTIN_THEMES } from '../../theme/builtin';
import { contrastRatio, readableOn } from '../../theme/color';
import { ThemePreview } from './ThemePreview';
import { freeThemeId, parseThemeFile, slugify } from './themeIo';

const ACCENTS = ['#f4f3ef', '#ffd84d', '#ff5c93', '#e879f9', '#3ddc97', '#48dbfb', '#7aa2ff', '#c8f169'];
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

type Background = 'artwork' | 'solid' | 'image';

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!IMAGE_TYPES.includes(file.type)) return reject(new Error('Image attendue : PNG, JPEG ou WebP.'));
    if (file.size > MAX_IMAGE_BYTES) return reject(new Error(`${quote(file.name)} dépasse 4 Mo.`));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Lecture de l'image impossible."));
    reader.readAsDataURL(file);
  });
}

export function QuickTheme() {
  const [name, setName] = useState('');
  /** null = la couleur suit la pochette en cours. */
  const [accent, setAccent] = useState<string | null>(null);
  const [background, setBackground] = useState<Background>('artwork');
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const useImage = async (file: File | undefined) => {
    if (!file) return;
    try {
      setImage(await readImage(file));
      setBackground('image');
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    }
  };

  const importFile = async (file: File) => {
    try {
      const picked = await parseThemeFile(file);
      const def = { ...picked, id: freeThemeId(picked.id) };
      await useTheme.getState().saveCustomTheme(def);
      useTheme.getState().setTheme(def.id);
      toast({ message: `Thème ${quote(def.name)} importé`, kind: 'success' });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const file = e.dataTransfer.files[0];
    if (!file) return;
    e.preventDefault();
    e.stopPropagation();
    setOver(false);
    if (file.name.toLowerCase().endsWith('.json')) void importFile(file);
    else void useImage(file);
  };

  const create = async () => {
    const label = name.trim() || 'Mon thème';
    const base = BUILTIN_THEMES[0]!;
    const vars: Record<string, string> = {};
    if (accent) {
      vars['accent'] = accent;
      vars['accent-text'] = contrastRatio(accent, '#050506') >= 4.5 ? accent : '#f4f3ef';
      vars['accent-contrast'] = readableOn(accent);
    }
    const def: ThemeDefinition = {
      id: freeThemeId(slugify(label)),
      name: label,
      description: 'Thème perso',
      options: {
        ...base.options,
        // L'image reste sur cet appareil (réglage), le thème garde un fond uni en repli.
        background: background === 'image' ? 'solid' : background,
        backgroundValue: null,
        dynamicAccent: accent === null,
      },
      vars,
    };
    setBusy(true);
    try {
      await useTheme.getState().saveCustomTheme(def);
      // Seules les retouches que ce thème définit lui-même sont remises à zéro (couleur et fond) ; le reste est gardé.
      useTheme.getState().setUser({
        accent: undefined,
        dynamicAccent: undefined,
        background: background === 'image' && image ? 'image' : undefined,
        backgroundImage: background === 'image' && image ? image : undefined,
      });
      useTheme.getState().setTheme(def.id);
      toast({ message: `Thème ${quote(def.name)} créé`, kind: 'success' });
      setName('');
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="eu-quick-theme"
      data-own-drop=""
      data-over={over || undefined}
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={onDrop}
    >
      <div className="eu-quick-theme__preview" data-theme-scope={BUILTIN_THEMES[0]!.id} data-color-scheme={BUILTIN_THEMES[0]!.options.colorScheme}>
        <ThemePreview background={background} image={image} accent={accent} label="Aperçu du nouveau thème" />
        <span className="eu-quick-theme__preview-note">
          {background === 'image' && image ? 'Ton image, assombrie comme dans l’appli.' : background === 'artwork' ? 'Le fond prendra les couleurs de la pochette en cours.' : 'Fond noir uni.'}
        </span>
      </div>
      <div className="eu-quick-theme__fields">
      <div className="eu-quick-theme__row">
        <span className="eu-quick-theme__label">Couleur</span>
        <div className="eu-swatches" role="radiogroup" aria-label="Couleur du thème">
          <button type="button" role="radio" aria-checked={accent === null} className="eu-quick-theme__auto" onClick={() => setAccent(null)}>
            Suit la pochette
          </button>
          {ACCENTS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={accent === c} aria-label={c} className="eu-swatch" style={{ ['--eu-swatch' as string]: c }} onClick={() => setAccent(c)}>
              {accent === c && <Check size={14} strokeWidth={3} aria-hidden="true" />}
            </button>
          ))}
          <label className="eu-swatch eu-swatch--custom" data-tooltip="Couleur libre" aria-label="Couleur libre">
            <Pipette size={14} strokeWidth={2} aria-hidden="true" />
            <input type="color" value={accent ?? '#f4f3ef'} onChange={(e) => setAccent(e.target.value.toLowerCase())} />
          </label>
        </div>
      </div>
      <div className="eu-quick-theme__row">
        <span className="eu-quick-theme__label">Fond</span>
        <Segmented
          label="Fond du thème"
          size="sm"
          value={background}
          onChange={(v) => (v === 'image' && !image ? fileInput.current?.click() : setBackground(v))}
          options={[
            { value: 'artwork', label: 'Pochette floue' },
            { value: 'solid', label: 'Noir uni' },
            { value: 'image', label: 'Image' },
          ]}
        />
        {background === 'image' && image && (
          <button type="button" className="eu-quick-theme__image" style={{ backgroundImage: `url("${image}")` }} aria-label="Changer l'image de fond" data-tooltip="Changer l'image" onClick={() => fileInput.current?.click()}>
            <ImagePlus size={16} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
        <input
          ref={fileInput}
          type="file"
          accept={IMAGE_TYPES.join(',')}
          hidden
          onChange={(e) => {
            void useImage(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      <form
        className="eu-quick-theme__row"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <span className="eu-quick-theme__label">Nom</span>
        <input className="eu-input" value={name} maxLength={60} placeholder="Mon thème" aria-label="Nom du thème" onChange={(e) => setName(e.target.value)} />
        <Button type="submit" variant="accent" icon={Plus} loading={busy}>
          Créer le thème
        </Button>
      </form>
      <p className="eu-quick-theme__hint">Tu peux aussi déposer ici un fichier de thème (.json) pour l'importer, ou une image pour en faire le fond.</p>
      </div>
    </div>
  );
}
