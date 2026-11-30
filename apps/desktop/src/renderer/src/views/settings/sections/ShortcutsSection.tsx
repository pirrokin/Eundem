/** Réglages › Raccourcis (DESIGN §6.15, §8.3) : tableau en lecture seule avec champ de recherche. */
import { useState } from 'react';
import { SearchField } from '../../../components/Field';
import { SHORTCUTS } from '../../../app/ShortcutsHelp';
import { SettingGroup } from '../parts';

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function ShortcutsSection() {
  const [q, setQ] = useState('');
  const needle = norm(q.trim());
  const rows = needle ? SHORTCUTS.filter(([label, keys]) => norm(`${label} ${keys}`).includes(needle)) : SHORTCUTS;
  return (
    <SettingGroup
      title="Raccourcis clavier"
      description="Uniquement des raccourcis à modificateur, compatibles AZERTY. Désactivés dans un champ texte, sauf Échap. F1 les affiche partout."
    >
      <div className="eu-settings__shortcuts">
        <SearchField value={q} onChange={setQ} placeholder="Rechercher un raccourci" />
        <table className="eu-shortcuts">
          <tbody>
            {rows.map(([label, keys]) => (
              <tr key={label}>
                <td>{label}</td>
                <td>
                  <kbd className="eu-kbd">{keys}</kbd>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="eu-settings__empty-line">Aucun raccourci ne correspond.</p>}
      </div>
    </SettingGroup>
  );
}
