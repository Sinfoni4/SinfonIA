import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';

import { api } from '@/api/client';
import { DiamondField } from '@/design-system/DiamondField';
import { MicGlyph } from '@/design-system/MicGlyph';
import { SinfoniaLogo } from '@/design-system/SinfoniaLogo';
import '@/design-system/home.css';

export function HomePage() {
  const navigate = useNavigate();
  const home = useQuery({
    queryKey: ['home'],
    queryFn: () => api.getHome(),
  });

  return (
    <main className="home">
      <DiamondField />
      {home.isPending && <p className="home__status">Caricamento…</p>}
      {home.isError && (
        <p className="home__status" role="alert">
          I dati dimostrativi non sono disponibili.
        </p>
      )}
      {home.data && (
        <>
          <header className="home__header">
            <div className="home__identity">
              <h1 className="home__org">{home.data.organization.name}</h1>
              <p className="home__org-kicker">Organizzazione attiva</p>
            </div>
            <div className="home__brand">
              <SinfoniaLogo size={42} />
              <span className="home__brand-name">SinfonIA</span>
            </div>
          </header>

          <section className="home__stage" aria-label="Parla con SinfonIA">
            <button
              type="button"
              className="home__mic"
              aria-label="Parla con SinfonIA"
              onClick={() => void navigate('/parla')}
            >
              <span className="home__mic-glow" />
              <span className="home__mic-core">
                <MicGlyph />
              </span>
            </button>
            <p className="home__speak">Parla con SinfonIA</p>
          </section>

          <ul className="home__reminders" aria-label="Promemoria">
            {home.data.reminders.slice(0, 4).map((reminder) => (
              <li key={reminder.id} className="home__reminder">
                <span className="home__reminder-arrow" aria-hidden="true">
                  →
                </span>
                <span>{reminder.label}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
