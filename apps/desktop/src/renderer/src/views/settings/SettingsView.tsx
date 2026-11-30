/**
 * Vue « Réglages » (DESIGN §6.15) : navigation par sections `.eu-settings__nav` (200 px, slugs d'URL
 * `/settings/<section>`), contenu de 720 px max. Les sections admin portent un cadenas ; leurs contrôles restent visibles
 * mais désactivés tant que le code admin n'est pas saisi. Mobile : Apparence, Profils, Salon et À propos seulement.
 */
import { useEffect, type ComponentType } from 'react';
import { Navigate, useParams } from 'react-router';
import {
  HardDrive,
  Info,
  Keyboard,
  Lock,
  Palette,
  Play,
  Puzzle,
  Server,
  Settings2,
  ShieldCheck,
  Speaker,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import { NavItem } from '../../components/NavItem';
import { PageHeader } from '../../components/Hero';
import { useIsMobile } from '../../state/viewport';
import { GeneralSection } from './sections/GeneralSection';
import { AppearanceSection } from './sections/AppearanceSection';
import { ModsSection } from './sections/ModsSection';
import { PlaybackSection } from './sections/PlaybackSection';
import { StorageSection } from './sections/StorageSection';
import { SalonSection } from './sections/SalonSection';
import { SpeakersSection } from './sections/SpeakersSection';
import { ProfilesSection } from './sections/ProfilesSection';
import { ServerSection } from './sections/ServerSection';
import { ShortcutsSection } from './sections/ShortcutsSection';
import { AboutSection } from './sections/AboutSection';
import './settings.css';

interface SectionDef {
  slug: string;
  label: string;
  icon: LucideIcon;
  component: ComponentType;
  admin?: boolean;
  /** Proposée sur mobile (DESIGN §6.15). */
  mobile?: boolean;
}

export const SETTINGS_SECTIONS: readonly SectionDef[] = [
  { slug: 'general', label: 'Général', icon: Settings2, component: GeneralSection },
  { slug: 'apparence', label: 'Apparence', icon: Palette, component: AppearanceSection, mobile: true },
  { slug: 'mods', label: 'Mods', icon: Puzzle, component: ModsSection },
  { slug: 'lecture', label: 'Lecture', icon: Play, component: PlaybackSection },
  { slug: 'stockage', label: 'Stockage', icon: HardDrive, component: StorageSection, admin: true },
  { slug: 'salon', label: 'Salon et permissions', icon: ShieldCheck, component: SalonSection, admin: true, mobile: true },
  { slug: 'enceintes', label: 'Enceintes', icon: Speaker, component: SpeakersSection },
  { slug: 'profils', label: 'Profils', icon: UsersRound, component: ProfilesSection, mobile: true },
  { slug: 'serveur', label: 'Serveur', icon: Server, component: ServerSection, admin: true },
  { slug: 'raccourcis', label: 'Raccourcis', icon: Keyboard, component: ShortcutsSection },
  { slug: 'a-propos', label: 'À propos', icon: Info, component: AboutSection, mobile: true },
];

export function SettingsView() {
  const { section } = useParams();
  const mobile = useIsMobile();
  const sections = mobile ? SETTINGS_SECTIONS.filter((s) => s.mobile) : SETTINGS_SECTIONS;
  const current = sections.find((s) => s.slug === section);

  useEffect(() => {
    document.querySelector<HTMLElement>('.eu-settings__content')?.focus({ preventScroll: true });
    // Navigation en ligne (tablette, mobile) : la section active reste visible dans la rangée défilante.
    document.querySelector<HTMLElement>('.eu-settings__nav [aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [section]);

  if (!current) return <Navigate to={`/settings/${sections[0]!.slug}`} replace />;
  const Section = current.component;

  return (
    <div className="eu-page eu-settings" data-route="settings" data-section={current.slug}>
      <PageHeader title="Réglages" />
      <div className="eu-settings__layout">
        <nav className="eu-settings__nav" aria-label="Sections des réglages">
          {sections.map((s) => (
            <NavItem
              key={s.slug}
              to={`/settings/${s.slug}`}
              icon={s.icon}
              label={s.label}
              trailing={
                s.admin ? (
                  <span className="eu-settings__nav-lock" aria-label="(admin)" data-tooltip="Réservé aux admins">
                    <Lock size={12} strokeWidth={2.25} aria-hidden="true" />
                  </span>
                ) : undefined
              }
            />
          ))}
        </nav>
        <div className="eu-settings__content" tabIndex={-1} aria-labelledby="eu-settings-title">
          <h2 className="eu-settings__title" id="eu-settings-title">
            {current.label}
          </h2>
          <Section />
        </div>
      </div>
    </div>
  );
}
