import { Folder, Home, List, Mic, Sparkles } from 'lucide-react';
import { NavLink } from 'react-router';

type Item = {
  to: string;
  label: string;
  icon: typeof Home;
  end: boolean;
  speak?: boolean;
  /** Senza questa funzione la voce non c'è. */
  needs?: 'ai_chat';
};

const ITEMS: Item[] = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/attivita', label: 'Attività', icon: List, end: false },
  { to: '/parla', label: 'Parla', icon: Mic, end: false, speak: true, needs: 'ai_chat' },
  { to: '/assistente', label: 'Assistente', icon: Sparkles, end: false, needs: 'ai_chat' },
  { to: '/documenti', label: 'Documenti', icon: Folder, end: false },
];

/** `off`: le funzioni comuni spente per l'organizzazione; la demo mostra tutto. */
export function BottomNav({ off = [] }: { off?: readonly string[] }) {
  const on = (feature: 'ai_chat' | 'documents') => !off.includes(feature);
  // Con i documenti spenti la sezione resta, con le sole pratiche.
  const documents = on('documents');
  const items = ITEMS.filter((item) => !item.needs || on(item.needs)).map((item) =>
    item.to === '/documenti' && !documents ? { ...item, label: 'Pratiche' } : item,
  );
  return (
    <nav className="bottom-nav" aria-label="Sezioni">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={item.speak ? 'bottom-nav__link bottom-nav__link--speak' : 'bottom-nav__link'}
          >
            <span className="bottom-nav__icon">
              <Icon size={item.speak ? 22 : 20} strokeWidth={1.6} aria-hidden />
            </span>
            {item.label}
          </NavLink>
        );
      })}
    </nav>
  );
}
