/**
 * Réglages › Mods (DESIGN §6.15, §11.5). Desktop : « Ouvrir le dossier des mods », « Tout recharger » (Ctrl+Maj+R),
 * « Rechargement à chaud », « Installer depuis un dossier ou un .zip… », mode sans échec ; une carte `.eu-mod-card` par
 * mod (aperçu, nom, version, auteur, badges Thème / CSS / Script, interrupteur — confirmation pour un script —,
 * Recharger, Ouvrir le dossier, Supprimer ; erreur : bordure danger + « Voir l'erreur »).
 * Web : pas de scripts ; CSS perso (couche eu.mods) enregistré sur cet appareil.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FolderOpen, MoreHorizontal, PackagePlus, Puzzle, RefreshCw, ShieldAlert, Trash2, TriangleAlert } from 'lucide-react';
import type { ModInfo } from '@eundem/shared';
import { Button, IconButton } from '../../../components/Button';
import { EmptyState } from '../../../components/Feedback';
import { Switch } from '../../../components/Field';
import { openMenuFromButton, useContextMenu } from '../../../components/Menu';
import { bridge } from '../../../lib/env';
import { errorMessage } from '../../../lib/errors';
import { NNBSP, quote } from '../../../lib/format';
import { SEPARATOR, type MenuItem } from '../../../lib/ui-types';
import { useMods } from '../../../state/mods';
import { confirmSimple, customDialog, toast } from '../../../state/ui';
import { disableMod, enableMod, installMod, reloadMods, removeMod } from '../../../mods/runtime';
import { Notice, SettingGroup, SettingRow } from '../parts';

function showError(name: string, message: string) {
  void customDialog({ title: `Erreur du mod ${quote(name)}`, render: () => <pre className="eu-mod-error">{message}</pre> });
}

async function confirmRemove(info: ModInfo): Promise<void> {
  const ok = await confirmSimple({
    title: `Supprimer ${quote(info.manifest.name)}${NNBSP}?`,
    body: 'Le dossier du mod part à la corbeille.',
    confirmLabel: 'Supprimer',
    danger: true,
  });
  if (!ok) return;
  try {
    await removeMod(info.manifest.id);
    toast({ message: `Mod ${quote(info.manifest.name)} supprimé`, kind: 'success' });
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
  }
}

async function toggle(info: ModInfo, on: boolean): Promise<void> {
  try {
    if (on) await enableMod(info.manifest.id);
    else await disableMod(info.manifest.id);
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
  }
}

function ModCard({ info }: { info: ModInfo }) {
  const runtimeError = useMods((s) => s.errors[info.manifest.id] ?? null);
  const error = info.error ?? runtimeError;
  const m = info.manifest;
  const { data: preview } = useQuery({
    queryKey: ['eu', 'mod-preview', m.id, info.updatedAt],
    queryFn: async () => (bridge && m.preview ? ((await bridge.mods.read(m.id)).previewDataUrl ?? null) : null),
    enabled: !!m.preview && !info.error,
    staleTime: Infinity,
  });
  const menu = (): MenuItem[] => [
    { label: info.enabled ? 'Désactiver' : 'Activer', onSelect: () => void toggle(info, !info.enabled), disabled: !!info.error, disabledReason: info.error ?? undefined },
    { label: 'Recharger', icon: RefreshCw, onSelect: () => void reloadMods(m.id), disabled: !info.enabled, disabledReason: 'Le mod est désactivé' },
    { label: 'Ouvrir le dossier', icon: FolderOpen, onSelect: () => void bridge?.mods.openFolder() },
    SEPARATOR,
    { label: 'Supprimer…', icon: Trash2, danger: true, onSelect: () => void confirmRemove(info) },
  ];
  const ctx = useContextMenu(menu, m.name);
  const badges = [m.kind === 'theme' || m.theme ? 'Thème' : null, m.styles?.length ? 'CSS' : null, info.hasScript ? 'Script' : null].filter(Boolean) as string[];
  return (
    <article className="eu-mod-card" data-enabled={info.enabled || undefined} data-error={error ? true : undefined} {...ctx} aria-label={m.name}>
      <div className="eu-mod-card__preview" aria-hidden="true">
        {preview ? <img src={preview} alt="" /> : <Puzzle size={22} strokeWidth={1.5} />}
      </div>
      <div className="eu-mod-card__body">
        <div className="eu-mod-card__head">
          <h3 className="eu-mod-card__name">{m.name}</h3>
          <span className="eu-mod-card__version">{m.version}</span>
        </div>
        <p className="eu-mod-card__meta">
          {m.author ? `par ${m.author}` : 'Auteur inconnu'}
          {m.description ? ` · ${m.description}` : ''}
        </p>
        <div className="eu-mod-card__badges">
          {badges.map((b) => (
            <span key={b} className="eu-chip" data-kind="meta" data-badge={b === 'Script' ? 'script' : undefined}>
              {b}
            </span>
          ))}
        </div>
        {error && (
          <p className="eu-mod-card__error" role="alert">
            <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
            <span>{error.split('\n')[0]}</span>
            <Button size="sm" variant="ghost" onClick={() => showError(m.name, error)}>
              Voir l'erreur
            </Button>
          </p>
        )}
      </div>
      <div className="eu-mod-card__actions">
        <Switch
          label={`Activer ${m.name}`}
          checked={info.enabled}
          disabled={!!info.error}
          disabledReason={`Mod invalide${NNBSP}: corrige l'erreur puis recharge`}
          onChange={(on) => void toggle(info, on)}
        />
        <IconButton icon={MoreHorizontal} label={`Plus d'options pour ${m.name}`} size={32} onClick={(e) => openMenuFromButton(e, menu(), m.name)} />
      </div>
    </article>
  );
}

function DesktopMods() {
  const mods = useMods((s) => s.mods);
  const hotReload = useMods((s) => s.hotReload);
  const safeMode = useMods((s) => s.safeMode);
  const [folder, setFolder] = useState('');
  useEffect(() => {
    void bridge?.mods.folderPath().then(setFolder, () => undefined);
  }, []);
  const sorted = [...mods].sort((a, b) => a.manifest.name.localeCompare(b.manifest.name, 'fr'));
  return (
    <>
      {safeMode && (
        <Notice kind="warning" icon={ShieldAlert}>
          Mode sans échec{NNBSP}: mods désactivés. Relance Eundem sans maintenir Maj pour les retrouver.
        </Notice>
      )}
      <SettingGroup title="Dossier des mods">
        <SettingRow label="Dossier des mods" help={folder ? <code className="eu-settings__mono">{folder}</code> : 'Un dossier par mod, avec un manifest.json.'}>
          <Button size="sm" icon={FolderOpen} onClick={() => void bridge?.mods.openFolder()}>
            Ouvrir le dossier des mods
          </Button>
        </SettingRow>
        <SettingRow label="Installer un mod" help="Choisis un dossier de mod ou une archive .zip.">
          <Button size="sm" icon={PackagePlus} onClick={() => void installMod()}>
            Installer depuis un dossier ou un .zip…
          </Button>
        </SettingRow>
        <SettingRow label="Rechargement à chaud" help="Chaque enregistrement d'un fichier du mod l'applique aussitôt, sans recharger l'appli.">
          <Switch label="Rechargement à chaud" checked={hotReload} onChange={(on) => useMods.getState().setHotReload(on)} />
        </SettingRow>
        <SettingRow label="Tout recharger" help="Relit tous les mods activés depuis le disque (Ctrl+Maj+R).">
          <Button size="sm" icon={RefreshCw} shortcut="Ctrl+Maj+R" disabled={safeMode} disabledReason="Mode sans échec" onClick={() => void reloadMods()}>
            Tout recharger
          </Button>
        </SettingRow>
        <SettingRow label="Mode sans échec" help="Maintiens Maj au lancement d'Eundem pour démarrer sans aucun mod ni thème perso." />
      </SettingGroup>
      <SettingGroup title={`Mods installés (${mods.length})`} kind="bare">
        {sorted.length === 0 ? (
          <EmptyState
            icon={Puzzle}
            title="Aucun mod installé"
            text={`Place un dossier de mod dans le dossier des mods${NNBSP}: il sera chargé aussitôt.`}
            action={{ label: 'Ouvrir le dossier des mods', icon: FolderOpen, onClick: () => void bridge?.mods.openFolder() }}
          />
        ) : (
          <div className="eu-settings__mods">
            {sorted.map((m) => (
              <ModCard key={m.manifest.id} info={m} />
            ))}
          </div>
        )}
      </SettingGroup>
    </>
  );
}

function WebMods() {
  const webCss = useMods((s) => s.webCss);
  const safeMode = useMods((s) => s.safeMode);
  const [draft, setDraft] = useState(webCss);
  useEffect(() => setDraft(webCss), [webCss]);
  return (
    <>
      <Notice>
        Dans le navigateur, les mods à script ne sont pas disponibles{NNBSP}: installe l'appli Windows pour les utiliser. Tu peux en revanche ajouter
        ton propre CSS, appliqué sur cet appareil seulement.
      </Notice>
      {safeMode && <Notice kind="warning">Mode sans échec (?safe=1){NNBSP}: ton CSS perso n'est pas appliqué.</Notice>}
      <SettingGroup
        title="CSS perso"
        description={
          <>
            Classes <code>eu-*</code>, attributs <code>data-*</code> et variables <code>--eu-*</code> stables (voir le guide de modding). Exemple{NNBSP}:{' '}
            <code>{':root { --eu-radius-k: 1.4; }'}</code>
          </>
        }
      >
        <div className="eu-settings__css-editor">
          <textarea
            className="eu-input"
            data-mono
            aria-label="CSS perso"
            spellCheck={false}
            rows={10}
            value={draft}
            placeholder={'.eu-player-bar {\n  border-radius: 28px;\n}'}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="eu-settings__actions">
            {draft !== webCss && (
              <Button variant="ghost" onClick={() => setDraft(webCss)}>
                Annuler
              </Button>
            )}
            {webCss && (
              <Button
                variant="danger"
                onClick={() => {
                  useMods.getState().setWebCss('');
                  toast({ message: 'CSS perso retiré', kind: 'success' });
                }}
              >
                Retirer
              </Button>
            )}
            <Button
              variant="accent"
              disabled={draft === webCss}
              onClick={() => {
                useMods.getState().setWebCss(draft);
                toast({ message: 'CSS perso appliqué', kind: 'success' });
              }}
            >
              Appliquer
            </Button>
          </div>
        </div>
      </SettingGroup>
    </>
  );
}

export function ModsSection() {
  return bridge ? <DesktopMods /> : <WebMods />;
}
