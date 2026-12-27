import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';

import { HomeView } from './HomeView';
import { homeReminders } from './reminders';

import type { MiniAppSummary } from '@/api/miniapp-summary';

import { describeError, featureOn } from '@/api/http';
import { useOrganization } from '@/features/aspetto/useOrganization';
import { useMe, useSession } from '@/session/session';

export function HomePage() {
  const navigate = useNavigate();
  const me = useMe();
  const { api } = useSession();
  const { orgId } = me.current;
  const summary = useQuery({
    queryKey: [orgId, 'summary'],
    queryFn: () => api<MiniAppSummary>('/miniapp/summary'),
  });
  const organization = useOrganization();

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
      organizationName={organization.name}
      logo={organization.logo}
      reminders={reminders}
      message={message}
      onSpeak={featureOn(me, 'ai_chat') ? () => void navigate('/parla') : undefined}
      onAccount={() => void navigate('/account')}
    />
  );
}
