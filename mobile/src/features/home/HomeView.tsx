import { ChevronDown } from 'lucide-react';

import type { HomeReminder } from '@/api/types';
import type { ReactNode } from 'react';

import { DiamondField } from '@/design-system/DiamondField';
import { MicGlyph } from '@/design-system/MicGlyph';
import { SinfoniaLogo } from '@/design-system/SinfoniaLogo';
import '@/design-system/home.css';

type HomeViewProps = {
  organizationName: string;
  /** Immagine dell'organizzazione, se l'ha impostata. */
  logo?: string;
  reminders?: HomeReminder[];
  /** Al posto dei promemoria: caricamento, errore, niente da fare. */
  message?: ReactNode;
  /** Assente se l'assistente è spento per l'organizzazione. */
  onSpeak?: () => void;
  /** Apre l'account; assente nella demo. */
  onAccount?: () => void;
};

/** La Home, uguale nell'app e nella demo: cambiano solo i dati. */
export function HomeView(props: HomeViewProps) {
  const { organizationName, logo, reminders, message, onSpeak, onAccount } = props;
  return (
    <main className="home">
      <DiamondField />
      <header className="home__header">
        <div className="home__identity">
          {logo && <img className="home__org-logo" src={logo} alt="" />}
          <h1 className="home__org">{organizationName}</h1>
          {onAccount ? (
            <button type="button" className="home__account" onClick={onAccount}>
              <span className="home__org-kicker">Organizzazione attiva</span>
              <ChevronDown size={14} aria-hidden />
              <span className="sr-only">: cambia o esci</span>
            </button>
          ) : (
            <p className="home__org-kicker">Organizzazione attiva</p>
          )}
        </div>
        <div className="home__brand">
          <SinfoniaLogo size={42} />
          <span className="home__brand-name">SinfonIA</span>
        </div>
      </header>

      {onSpeak && (
        <section className="home__stage" aria-label="Parla con SinfonIA">
          <button
            type="button"
            className="home__mic"
            aria-label="Parla con SinfonIA"
            onClick={onSpeak}
          >
            <span className="home__mic-glow" />
            <span className="home__mic-core">
              <MicGlyph />
            </span>
          </button>
          <p className="home__speak">Parla con SinfonIA</p>
        </section>
      )}

      {message}
      {reminders && reminders.length > 0 && (
        <ul className="home__reminders" aria-label="Promemoria">
          {reminders.map((reminder) => (
            <li key={reminder.id} className="home__reminder">
              <span className="home__reminder-arrow" aria-hidden="true">
                →
              </span>
              <span>{reminder.label}</span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
