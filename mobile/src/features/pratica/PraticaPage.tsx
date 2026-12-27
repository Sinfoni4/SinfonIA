import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';

import { SendDocument, type Target } from './SendDocument';

import { featureOn } from '@/api/http';
import {
  allows,
  canSend,
  dayLabel,
  fileState,
  isClosed,
  momentLabel,
  PRACTICE_STATES,
  sizeLabel,
  type Attachment,
  type Checklist,
  type ChecklistState,
  type DocumentRequest,
  type Practice,
} from '@/api/practices';
import { LoadProblem } from '@/design-system/LoadProblem';
import { OrganizationHeader } from '@/features/aspetto/OrganizationHeader';
import { FileOpener } from '@/features/documenti/FileOpener';
import { StatusMark } from '@/features/documenti/StatusMark';
import { useMe, useSession } from '@/session/session';

import '@/features/documenti/documenti.css';

const COUNTED: Array<[ChecklistState, string]> = [
  ['valid', 'Presenti'],
  ['to_verify', 'Da verificare'],
  ['missing', 'Mancanti'],
  ['rejected', 'Da rifare'],
];

/** Una pratica: documenti presenti e mancanti, richieste aperte, file inviati, invio. */
export function PraticaPage() {
  const { id = '' } = useParams();
  // Un'altra pratica è un'altra pagina: niente resta della precedente.
  return <Pratica key={id} id={id} />;
}

function Pratica({ id }: { id: string }) {
  const me = useMe();
  const { api, download } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { orgId } = me.current;
  const path = `/practices/${encodeURIComponent(id)}`;
  const [target, setTarget] = useState<Target | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const practice = useQuery({
    queryKey: [orgId, 'practice', id],
    queryFn: () => api<Practice>(path),
  });
  const found = practice.data !== undefined;
  const documentsOn = featureOn(me, 'documents');
  const checklist = useQuery({
    queryKey: [orgId, 'practice', id, 'checklist'],
    queryFn: () => api<Checklist>(`${path}/checklist`),
    enabled: found && documentsOn,
  });
  const requests = useQuery({
    queryKey: [orgId, 'practice', id, 'requests'],
    queryFn: () => api<DocumentRequest[]>(`${path}/document-requests`),
    enabled: found && documentsOn,
  });
  const readsFiles = documentsOn && allows(me, 'attachment.read');
  const files = useQuery({
    queryKey: [orgId, 'practice', id, 'files'],
    queryFn: () => api<Attachment[]>(`${path}/attachments`),
    enabled: found && readsFiles,
  });

  const refresh = () => {
    for (const key of ['practice', 'practices', 'summary', 'files']) {
      void queryClient.invalidateQueries({ queryKey: [orgId, key] });
    }
  };
  const back = () => void (location.key === 'default' ? navigate('/documenti') : navigate(-1));
  const start = (next: Target) => {
    setNotice(null);
    setTarget(next);
  };

  const p = practice.data;
  const items = checklist.data?.items ?? [];
  const open = (requests.data ?? []).filter((r) => r.status === 'OPEN');
  // Un documento chiesto si manda dalla sua richiesta, qui sopra: un pulsante solo.
  const asked = new Set(open.map((r) => r.expectedKey));
  const sends = documentsOn && p !== undefined && canSend(p, me);
  const failed = [checklist, requests, files].find((q) => q.isError && !q.data);

  return (
    <main className="documenti">
      <OrganizationHeader />
      <button type="button" className="pratica__back" onClick={back}>
        <ChevronLeft size={18} aria-hidden />
        Indietro
      </button>

      {practice.isPending && <p className="documenti__status">Caricamento…</p>}
      {practice.isError && !p && (
        <LoadProblem error={practice.error} onRetry={() => void practice.refetch()} />
      )}
      {p && (
        <>
          <h1 className="documenti__title pratica__title">{p.name}</h1>
          <p className="documenti__subtitle">
            {PRACTICE_STATES[p.status]}
            {documentsOn &&
              p.waitingOnCompany &&
              !isClosed(p.status) &&
              ' · in attesa di documenti'}
          </p>

          {notice && (
            <p className="access__notice pratica__notice" role="status">
              {notice}
            </p>
          )}
          {target && sends && (
            <SendDocument
              key={`${target.requestId}-${target.expectedKey}`}
              practiceId={id}
              target={target}
              onSent={(message) => {
                setTarget(null);
                setNotice(message);
                window.scrollTo(0, 0);
                refresh();
              }}
              onUncertain={refresh}
              onCancel={() => setTarget(null)}
            />
          )}

          {failed && (
            <LoadProblem
              error={failed.error}
              onRetry={() => {
                for (const q of [checklist, requests, files]) if (q.isError) void q.refetch();
              }}
            />
          )}

          {open.map((r) => (
            <section key={r.id} className="documenti-panel" aria-label="Documento richiesto">
              <h2 className="documenti-panel__title">{r.expectedLabel ?? 'Documento richiesto'}</h2>
              {r.dueDate && (
                <p className="documenti-panel__meta">Da mandare entro il {dayLabel(r.dueDate)}</p>
              )}
              <p className="documenti-note pratica__message">{r.message}</p>
              {sends && (
                <button
                  type="button"
                  className="documenti-open"
                  onClick={() =>
                    start({
                      requestId: r.id,
                      expectedKey: r.expectedKey ?? undefined,
                      label: `Risponde alla richiesta: ${r.expectedLabel ?? r.message}`,
                    })
                  }
                >
                  Manda il documento
                </button>
              )}
            </section>
          ))}

          {items.length > 0 && checklist.data && (
            <section aria-labelledby="previsti">
              <h2 id="previsti" className="pratica__section">
                Documenti previsti
              </h2>
              <div className="documenti-summary pratica__summary">
                {COUNTED.map(([state, label]) => (
                  <div key={state} className="documenti-summary__item">
                    <span className="documenti-summary__value">{checklist.data.counts[state]}</span>
                    <span className="documenti-summary__label">{label}</span>
                  </div>
                ))}
              </div>
              <ul className="documenti-checklist">
                {items.map((item) => (
                  <li key={item.key} className="pratica__item">
                    <span className="documenti-check__body">
                      <span className="documenti-check__name">{item.label}</span>
                      {!item.required && <span className="documenti-check__note">Facoltativo</span>}
                      {item.rejectionReason && (
                        <span className="documenti-check__note">
                          Motivo: {item.rejectionReason}
                        </span>
                      )}
                    </span>
                    <span className="pratica__state">
                      <StatusMark state={item.state} />
                      {sends &&
                        !asked.has(item.key) &&
                        ['missing', 'rejected'].includes(item.state) && (
                          <button
                            type="button"
                            className="pratica__send"
                            aria-label={`Manda: ${item.label}`}
                            onClick={() => start({ expectedKey: item.key, label: item.label })}
                          >
                            Manda
                          </button>
                        )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {readsFiles && (
            <section aria-labelledby="inviati">
              <h2 id="inviati" className="pratica__section">
                File inviati
              </h2>
              {files.isPending && <p className="documenti__status">Caricamento…</p>}
              {files.data?.length === 0 && (
                <p className="documenti-note">Nessun file in questa pratica.</p>
              )}
              {files.data?.map((file) => (
                <FileOpener
                  key={file.id}
                  name={file.fileName}
                  load={() => download(`${path}/attachments/${file.id}/download`)}
                >
                  <span className="documenti-check__note">
                    {momentLabel(file.createdAt)} · {sizeLabel(file.fileSize)}
                  </span>
                  <StatusMark state={fileState(file)} />
                  {file.rejectedAt && file.rejectionReason && (
                    <span className="documenti-check__note">Motivo: {file.rejectionReason}</span>
                  )}
                </FileOpener>
              ))}
            </section>
          )}

          {sends ? (
            <button
              type="button"
              className="documenti-back pratica__other"
              onClick={() => start({ label: null })}
            >
              Manda un altro documento
            </button>
          ) : !documentsOn ? (
            <p className="documenti-note pratica__other">
              L’invio dei documenti è spento per la tua organizzazione.
            </p>
          ) : (
            <p className="documenti-note pratica__other">
              {isClosed(p.status)
                ? 'La pratica è chiusa: non riceve altri documenti da qui.'
                : 'I documenti li manda chi ha aperto la pratica, o la persona per cui è aperta.'}
            </p>
          )}
        </>
      )}
    </main>
  );
}
