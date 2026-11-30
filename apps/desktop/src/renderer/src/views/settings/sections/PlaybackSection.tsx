/**
 * Réglages › Lecture (DESIGN §6.15) : fondu enchaîné perso 0–12 s, lecture automatique quand ma file est vide, touches
 * multimédia (ma lecture perso / le contexte actif, appli Windows), mode Discret des toasts du Salon.
 */
import { Segmented, Switch } from '../../../components/Field';
import { Slider } from '../../../components/Slider';
import { bridge } from '../../../lib/env';
import { NNBSP } from '../../../lib/format';
import { useSetting } from '../../../lib/storage';
import { SettingGroup, SettingRow } from '../parts';

function seconds(ms: number): string {
  return ms === 0 ? 'Désactivé' : `${(ms / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s`;
}

export function PlaybackSection() {
  const [crossfade, setCrossfade] = useSetting('player.crossfadeMs', 0);
  const [autoplay, setAutoplay] = useSetting('player.autoplay', true);
  const [mediaKeys, setMediaKeys] = useSetting('player.mediaKeys', 'local');
  const [discreet, setDiscreet] = useSetting('salon.discreet', false);
  return (
    <>
      <SettingGroup title="Écoute perso">
        <SettingRow label="Fondu enchaîné" help={seconds(crossfade)} stack>
          <Slider label="Fondu enchaîné" min={0} max={12000} step={500} value={crossfade} valueText={seconds} bubble={seconds} onChange={(v) => setCrossfade(Math.round(v / 500) * 500)} />
        </SettingRow>
        <SettingRow label="Lecture automatique quand ma file est vide" help="Continue avec des morceaux proches (genre, artiste).">
          <Switch label="Lecture automatique quand ma file est vide" checked={autoplay} onChange={setAutoplay} />
        </SettingRow>
        {bridge && (
          <SettingRow label="Les touches multimédia pilotent" help="Touches du clavier, volet du volume de Windows et boutons de la barre des tâches.">
            <Segmented
              label="Les touches multimédia pilotent"
              size="sm"
              value={mediaKeys}
              onChange={setMediaKeys}
              options={[
                { value: 'local', label: 'Ma lecture perso' },
                { value: 'active', label: 'Le contexte actif' },
              ]}
            />
          </SettingRow>
        )}
      </SettingGroup>
      <SettingGroup title="Salon">
        <SettingRow label="Mode Discret" help={`Seulement les toasts qui te concernent${NNBSP}: ton morceau passe, refus, pannes.`}>
          <Switch label="Mode Discret" checked={discreet} onChange={setDiscreet} />
        </SettingRow>
      </SettingGroup>
    </>
  );
}
