import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';

import type { SectorModule } from '@/api/http';

import { allows } from '@/api/practices';
import { ModalDialog } from '@/design-system/ModalDialog';
import { dashboardLink, opensHere } from '@/features/moduli/modules';
import { useMe, useSession } from '@/session/session';

/** GET /organization/features: solo i campi usati qui. */
type OwnFeatures = { features: Array<SectorModule & { available: boolean }> };

/** I moduli dell'organizzazione attiva: si aprono qui, nella web app (docs/mobile/PIANO_M10D.md). */
export function ModulesPanel({
  organizationName,
  onClose,
}: {
  organizationName: string;
  onClose: () => void;
}) {
  const me = useMe();
  const { api } = useSession();
  const { orgId, role } = me.current;
  const modules = (me.current.sectorFeatures ?? []).filter((m) => allows(me, `${m.id}.read`));
  const decides = role === 'ADMIN' && allows(me, 'organization.manage');
  const own = useQuery({
    queryKey: [orgId, 'own-features'],
    queryFn: () => api<OwnFeatures>('/organization/features'),
    enabled: decides,
  });
  const off = (own.data?.features ?? []).filter(
    (m) => m.available && m.ready !== false && !m.dashboard && !m.miniApp,
  );

  return (
    <ModalDialog labelledBy="moduli-titolo" variant="full" onClose={onClose}>
      <div className="modal__head">
        <h2 id="moduli-titolo" className="modal__title">
          Moduli aziendali
        </h2>
        <button type="button" className="modal__close" onClick={onClose}>
          Chiudi
        </button>
      </div>
      <p className="modal__note">{organizationName}</p>

      {modules.length === 0 ? (
        <p className="modal__note">Nessun modulo acceso che puoi usare in questa organizzazione.</p>
      ) : (
        <ul className="modules" aria-label="Moduli accesi">
          {modules.map((m) => (
            <li key={m.id}>
              {m.ready === false ? (
                <div className="modules__item">
                  {m.label}
                  <span className="modules__where">In preparazione</span>
                </div>
              ) : opensHere(m) ? (
                <Link className="modules__item" to={`/moduli/${m.id}`}>
                  {m.label}
                  {m.description && <span className="modules__where">{m.description}</span>}
                </Link>
              ) : m.dashboard === false ? (
                <div className="modules__item">
                  {m.label}
                  <span className="modules__where">Acceso solo per la Mini App di Telegram</span>
                </div>
              ) : (
                <a
                  className="modules__item"
                  href={dashboardLink(`/settore/${m.id}`, orgId)}
                  target="_blank"
                  rel="noopener"
                >
                  {m.label}
                  <span className="modules__where">Per ora si apre nella dashboard</span>
                </a>
              )}
            </li>
          ))}
        </ul>
      )}

      {off.length > 0 && (
        <>
          <h3 className="modal__section">Puoi accendere</h3>
          <p className="modal__note">
            Ora sono spenti. Si accendono dalle{' '}
            <a
              href={dashboardLink('/impostazioni', orgId)}
              target="_blank"
              rel="noopener"
              style={{ color: 'inherit' }}
            >
              Impostazioni della dashboard
            </a>
            .
          </p>
          <ul className="modules" aria-label="Moduli che puoi accendere">
            {off.map((m) => (
              <li key={m.id}>
                <div className="modules__item">
                  {m.label}
                  <span className="modules__where">Spento</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {own.isError && (
        <p className="modal__note" role="status">
          Non riesco a leggere i moduli che puoi accendere.
        </p>
      )}
    </ModalDialog>
  );
}
