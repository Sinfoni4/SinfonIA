import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';

import { HomeView } from './HomeView';
import { homeReminders } from './reminders';

import type { MiniAppSummary } from '@/api/miniapp-summary';

import { describeError } from '@/api/http';
import { useMe, useSession } from '@/session/session';

type OrganizationLogo = { contentType: string; data: string };

export function HomePage() {
  const navigate = useNavigate();
  const me = useMe();
  const { api } = useSession();
  const { orgId } = me.current;
  const summary = useQuery({
    queryKey: [orgId, 'summary'],
    queryFn: () => api<MiniAppSummary>('/miniapp/summary'),
  });
  // Senza logo, o se non si può leggere, resta il nome.
  const logo = useQuery({
    queryKey: [orgId, 'logo'],
    queryFn: () => api<OrganizationLogo | null>('/organization/logo'),
    staleTime: 10 * 60_000,
    retry: false,
  });

  const reminders = summary.data && homeReminders(summary.data);
  let message;
  if (summary.isError && !summary.data) {
    message = (
      <div className="home__status" role="alert">
        <p>{describeError(summary.error)}</p>
        <button type="button" className="home__retry" onClick={() => void summary.refetch()}>
          Riprova
        </button>
      </div>
    );
  } else if (!reminders) {
    message = <p className="home__status">Caricamento…</p>;
  } else if (reminders.length === 0) {
    message = <p className="home__status">Niente in sospeso.</p>;
  }

  return (
    <HomeView
      organizationName={me.organizations.find((o) => o.orgId === orgId)?.name ?? 'SinfonIA'}
      // Un'immagine da un indirizzo «data:» si disegna soltanto: un SVG non esegue nulla.
      logo={logo.data ? `data:${logo.data.contentType};base64,${logo.data.data}` : undefined}
      reminders={reminders}
      message={message}
      onSpeak={() => void navigate('/parla')}
      onAccount={() => void navigate('/account')}
    />
  );
}
