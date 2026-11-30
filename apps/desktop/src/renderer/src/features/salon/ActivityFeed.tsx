/**
 * Fil d'activité `.eu-activity` (DESIGN §6.2, §7.6) : « 21:42 · Léa a ajouté « TV » » (texte du serveur tel quel),
 * plus récent en haut, puces Tout / Ajouts / Votes / Réactions / Arrivées.
 */
import './salon-features.css';
import { useState } from 'react';
import { Activity } from 'lucide-react';
import type { SessionEvent, SessionEventType } from '@eundem/shared';
import { Avatar } from '../../components/Avatar';
import { EmptyState } from '../../components/Feedback';
import { Chip } from '../../components/Field';
import { formatTimeOfDay } from '../../lib/format';
import { useSalon } from '../../state/salon';

type Filter = 'all' | 'adds' | 'votes' | 'reactions' | 'arrivals';

const FILTERS: Array<{ value: Filter; label: string; types: SessionEventType[] | null }> = [
  { value: 'all', label: 'Tout', types: null },
  { value: 'adds', label: 'Ajouts', types: ['added', 'playNow', 'removed', 'moved', 'cleared'] },
  { value: 'votes', label: 'Votes', types: ['vote', 'skipped'] },
  { value: 'reactions', label: 'Réactions', types: ['reaction'] },
  { value: 'arrivals', label: 'Arrivées', types: ['joined', 'left'] },
];

export function ActivityLine({ event }: { event: SessionEvent }) {
  return (
    <li className="eu-activity__item" data-type={event.type}>
      <time className="eu-activity__time" dateTime={new Date(event.at).toISOString()}>
        {formatTimeOfDay(event.at)}
      </time>
      {event.actor ? <Avatar profile={event.actor} size={20} decorative /> : <span className="eu-activity__dot" aria-hidden="true" />}
      <span className="eu-activity__text">{event.text}</span>
    </li>
  );
}

export function ActivityFeed({ variant }: { variant: 'page' | 'panel' }) {
  const events = useSalon((s) => s.events);
  const [filter, setFilter] = useState<Filter>('all');
  const types = FILTERS.find((f) => f.value === filter)?.types ?? null;
  const shown = [...events].reverse().filter((e) => !types || types.includes(e.type));
  return (
    <div className="eu-activity" data-variant={variant}>
      <div className="eu-activity__filters" role="group" aria-label="Filtrer l'activité">
        {FILTERS.map((f) => (
          <Chip key={f.value} pressed={filter === f.value} onClick={() => setFilter(f.value)}>
            {f.label}
          </Chip>
        ))}
      </div>
      {shown.length === 0 ? (
        <EmptyState icon={Activity} title="Pas encore d'activité" text="Les ajouts, votes et réactions du Salon s'afficheront ici." className="eu-queue__empty" />
      ) : (
        <ol className="eu-activity__list" aria-label="Activité du Salon">
          {shown.map((e) => (
            <ActivityLine key={e.id} event={e} />
          ))}
        </ol>
      )}
    </div>
  );
}
