import { Camera, ChevronDown, ChevronRight, LayoutGrid } from 'lucide-react';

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
  /** «Mostra a SinfonIA»: assente con i documenti spenti, e nella demo. */
  onShow?: () => void;
  /** I moduli dell'organizzazione; assente nella demo. */
  onModules?: () => void;
  /** Apre l'account; assente nella demo. */
  onAccount?: () => void;
};

/** La Home, uguale nell'app e nella demo: cambiano solo i dati. */
export function HomeView(props: HomeViewProps) {
  const { organizationName, logo, reminders, message, onSpeak, onShow, onModules, onAccount } =
    props;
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

      {onModules && (
        <button type="button" className="home__modules" aria-haspopup="dialog" onClick={onModules}>
          <LayoutGrid size={20} strokeWidth={1.6} aria-hidden />
          <span>Moduli aziendali</span>
          <ChevronRight size={18} aria-hidden />
        </button>
      )}

      {(onSpeak || onShow) && (
        <section
          className={onSpeak && onShow ? 'home__stage home__stage--pair' : 'home__stage'}
          aria-label={onShow ? 'Parla o mostra' : 'Parla con SinfonIA'}
        >
          {onSpeak && <Glow label="Parla con SinfonIA" icon={<MicGlyph />} onClick={onSpeak} />}
          {onShow && (
            <Glow
              label="Mostra a SinfonIA"
              icon={<Camera size={34} strokeWidth={1.7} aria-hidden />}
              opensDialog
              onClick={onShow}
            />
          )}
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

/** Un comando principale: cerchio bianco con il bagliore e l'etichetta sotto. */
function Glow(props: {
  label: string;
  icon: ReactNode;
  opensDialog?: boolean;
  onClick: () => void;
}) {
  return (
    <div className="home__action">
      <button
        type="button"
        className="home__mic"
        aria-label={props.label}
        aria-haspopup={props.opensDialog ? 'dialog' : undefined}
        onClick={props.onClick}
      >
        <span className="home__mic-glow" />
        <span className="home__mic-core">{props.icon}</span>
      </button>
      <p className="home__speak">{props.label}</p>
    </div>
  );
}
