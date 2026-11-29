/**
 * Icônes lucide accessibles par leur nom (« sparkles ») pour les éléments ajoutés par les mods.
 * Liste volontairement courte (importer toutes les icônes alourdirait l'appli) ; repli : Sparkles.
 */
import {
  Activity,
  AudioLines,
  Bell,
  Bookmark,
  Calendar,
  ChartBar,
  Cloud,
  Disc3,
  Flame,
  Gamepad2,
  Gauge,
  Gift,
  Globe,
  Heart,
  House,
  Image,
  Info,
  Lightbulb,
  ListMusic,
  Mic,
  Moon,
  Music,
  Palette,
  PartyPopper,
  Radio,
  Rocket,
  Settings,
  Sparkles,
  Star,
  Sun,
  Timer,
  Trophy,
  Tv,
  Wand,
  Zap,
  type LucideIcon,
} from 'lucide-react';

const ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  'audio-lines': AudioLines,
  bell: Bell,
  bookmark: Bookmark,
  calendar: Calendar,
  'chart-bar': ChartBar,
  cloud: Cloud,
  disc: Disc3,
  'disc-3': Disc3,
  flame: Flame,
  gamepad: Gamepad2,
  'gamepad-2': Gamepad2,
  gauge: Gauge,
  gift: Gift,
  globe: Globe,
  heart: Heart,
  home: House,
  house: House,
  image: Image,
  info: Info,
  lightbulb: Lightbulb,
  'list-music': ListMusic,
  mic: Mic,
  moon: Moon,
  music: Music,
  palette: Palette,
  'party-popper': PartyPopper,
  radio: Radio,
  rocket: Rocket,
  settings: Settings,
  sparkles: Sparkles,
  star: Star,
  sun: Sun,
  timer: Timer,
  trophy: Trophy,
  tv: Tv,
  wand: Wand,
  zap: Zap,
};

export function iconByName(name: string | undefined): LucideIcon {
  if (!name) return Sparkles;
  const key = name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
  return ICONS[key] ?? Sparkles;
}
