import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';

import { api } from '@/api/demo-client';
import { HomeView } from '@/features/home/HomeView';

export function DemoHomePage() {
  const navigate = useNavigate();
  const home = useQuery({ queryKey: ['home'], queryFn: () => api.getHome() });
  if (!home.data) {
    return (
      <main className="home">
        <p className="home__status" role={home.isError ? 'alert' : undefined}>
          {home.isError ? 'I dati dimostrativi non sono disponibili.' : 'Caricamento…'}
        </p>
      </main>
    );
  }
  return (
    <HomeView
      organizationName={home.data.organization.name}
      reminders={home.data.reminders.slice(0, 4)}
      onSpeak={() => void navigate('/parla')}
    />
  );
}
