import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { HomeView } from './HomeView';
import { ModulesPanel } from './ModulesPanel';
import { homeReminders } from './reminders';
import { ShowSheet } from './ShowSheet';

import type { MiniAppSummary } from '@/api/miniapp-summary';

import { describeError, featureOn } from '@/api/http';
import { allows } from '@/api/practices';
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

  // Un pannello aperto è un passo della cronologia: «indietro» lo chiude e resta nella Home.
  const location = useLocation();
  const panel = (location.state as { panel?: 'modules' | 'show' } | null)?.panel;
  const open = (name: 'modules' | 'show') => void navigate('/', { state: { panel: name } });
  const closing = useRef<string | null>(null);
  const close = () => {
    // Due chiusure di seguito non devono uscire dall'app.
    if (closing.current === location.key) return;
    closing.current = location.key;
    void navigate(-1);
  };
  const canShow =
    featureOn(me, 'documents') &&
    (allows(me, 'document.create') || allows(me, 'attachment.create'));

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
    <>
      <HomeView
        organizationName={organization.name}
        logo={organization.logo}
        reminders={reminders}
        message={message}
        onSpeak={featureOn(me, 'ai_chat') ? () => void navigate('/parla') : undefined}
        onShow={canShow ? () => open('show') : undefined}
        onModules={() => open('modules')}
        onAccount={() => void navigate('/account')}
      />
      {panel === 'modules' && <ModulesPanel organizationName={organization.name} onClose={close} />}
      {panel === 'show' && canShow && <ShowSheet onClose={close} />}
    </>
  );
}
