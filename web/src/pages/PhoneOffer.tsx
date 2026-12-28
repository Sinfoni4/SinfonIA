import { X } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import type { Me } from '../api/client';

import { Button } from '@/components/ui/button';

/** M11-2: who has just accepted an invitation is told, once, that the app for the phone exists. */
export function PhoneOffer({ me }: { me: Me }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [closed, setClosed] = useState(false);
  const invited = (location.state as { invited?: boolean } | null)?.invited === true;
  if (!invited || closed || me.mobileApp !== true) return null;
  const close = () => {
    setClosed(true);
    // Not again when the page is reloaded.
    void navigate(location.pathname, { replace: true, state: null });
  };
  return (
    <section
      className="notice flex flex-wrap items-center gap-3"
      aria-label="SinfonIA sul telefono"
    >
      <p className="m-0 flex-1 basis-60">
        <strong>Sei dentro.</strong> Puoi lavorare anche dal telefono, con la stessa email.
      </p>
      <Button asChild>
        <Link to="/telefono">SinfonIA sul telefono</Link>
      </Button>
      <Button type="button" variant="ghost" size="icon" aria-label="Chiudi" onClick={close}>
        <X aria-hidden />
      </Button>
    </section>
  );
}
