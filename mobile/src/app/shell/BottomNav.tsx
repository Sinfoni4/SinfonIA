import { Folder, Home, List, Mic, Sparkles } from 'lucide-react';
import { NavLink } from 'react-router';

const ITEMS = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/attivita', label: 'Attività', icon: List, end: false },
  { to: '/parla', label: 'Parla', icon: Mic, end: false, speak: true },
  { to: '/assistente', label: 'Assistente', icon: Sparkles, end: false },
  { to: '/documenti', label: 'Documenti', icon: Folder, end: false },
] as const;

export function BottomNav() {
  return (
    <nav className="bottom-nav" aria-label="Sezioni">
      {ITEMS.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={
              'speak' in item ? 'bottom-nav__link bottom-nav__link--speak' : 'bottom-nav__link'
            }
          >
            <span className="bottom-nav__icon">
              <Icon size={'speak' in item ? 22 : 20} strokeWidth={1.6} aria-hidden />
            </span>
            {item.label}
          </NavLink>
        );
      })}
    </nav>
  );
}
