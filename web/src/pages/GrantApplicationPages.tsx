import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { describeCallError } from '../api/calls';
import { allows, allowsAll, type Me } from '../api/client';
import {
  contributionText,
  inProgress,
  money,
  STATE_LABELS,
  type Application,
  type ApplicationState,
  type ApplicationSummary,
  type BudgetLine,
} from '../api/grant-applications';
import { italianDate } from '../api/land';
import { useSession } from '../session/session';

import { ApplicationExpenses, ReportDossier } from './GrantExpenses';
import { useArchive } from './PacControls';

import type { ReceivedGrant } from '../api/delegations';
import type { ArchiveDocument } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7A-2a (AGR-11): the application of a company for a call it follows. SinfonIA never sends
 * it: a person records the protocol and the receipt; the outcome needs the document of the
 * authority. The budget is changed until the submission, then frozen; until the outcome the
 * contribution is only an estimate.
 */

const DISCLAIMER =
  'SinfonIA non invia la domanda all’ente: qui registri cosa hai presentato e cosa ha deciso l’ente, con i loro documenti. Il contributo resta una stima finché non arriva l’esito.';

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeCallError(error)}
    </p>
  );
}

function stateBadge(state: ApplicationState, label: string) {
  const warn = ['REJECTED', 'WITHDRAWN', 'INTEREST'].includes(state);
  return <span className={`badge ${warn ? 'warn' : ''}`}>{label}</span>;
}

// --- the list, in the page of the calls ---------------------------------------------------------------

export function useApplications(apiBase: string, enabled = true) {
  const { api } = useSession();
  return useQuery({
    queryKey: ['grant-applications', apiBase],
    queryFn: () => api<ApplicationSummary[]>(apiBase),
    enabled,
    retry: false,
  });
}

export function ApplicationsList({
  rows,
  linkBase,
}: {
  rows: ApplicationSummary[];
  /** Where the page of an application is: «/bandi/domande» or «/deleghe/:id/domande». */
  linkBase: string;
}) {
  if (rows.length === 0) return null;
  return (
    <section aria-label="Domande di contributo">
      <h2>Domande di contributo</h2>
      <ul className="list cards">
        {rows.map((a) => (
          <li key={a.id} className="card">
            <p>
              <Link to={`${linkBase}/${a.id}`}>
                <strong>{a.title}</strong>
              </Link>{' '}
              {stateBadge(a.state, a.stateLabel)}
            </p>
            <p className="muted">
              {contributionText(a.contribution)}
              {a.protocolNumber && ` · protocollo ${a.protocolNumber}`}
              {a.reportingDueOn && ` · rendicontazione entro il ${italianDate(a.reportingDueOn)}`}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** «Prepara la domanda» on a followed call, or the link to the application it already has. */
export function PrepareButton({
  callId,
  apiBase,
  linkBase,
  applications,
}: {
  callId: string;
  apiBase: string;
  linkBase: string;
  applications: ApplicationSummary[];
}) {
  const { api } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const existing = applications.find((a) => a.callId === callId && inProgress(a));
  const create = useMutation({
    mutationFn: () => api<Application>(apiBase, { method: 'POST', body: { callId } }),
    onSuccess: async (a) => {
      await queryClient.invalidateQueries({ queryKey: ['grant-applications', apiBase] });
      void navigate(`${linkBase}/${a.id}`);
    },
  });
  if (existing) {
    return (
      <Link className="button secondary" to={`${linkBase}/${existing.id}`}>
        Apri la domanda
      </Link>
    );
  }
  return (
    <>
      <button type="button" disabled={create.isPending} onClick={() => create.mutate()}>
        Prepara la domanda
      </button>
      {create.isError && <Problem error={create.error} />}
    </>
  );
}

// --- the page of an application -------------------------------------------------------------------------

type PageProps = {
  /** «/grant-applications» or «/grants/:id/grant-applications». */
  apiBase: string;
  /** Where to go back: «/bandi» or «/deleghe/:id/bandi». */
  back: string;
  /** The archive to choose documents from; null when not reachable. */
  documentsPath: string | null;
  canWrite: boolean;
  /** Fase 7A-2b: the reporting dossier leaves SinfonIA (a delegation needs EXPORT). */
  canExport: boolean;
  /** A4-2: the dossiers already made can be seen and checked; of the company, by who reads. */
  canVerify: boolean;
};

export function CompanyApplicationPage({ me }: { me: Me }) {
  return (
    <ApplicationPage
      apiBase="/grant-applications"
      back="/bandi"
      documentsPath={allows(me, 'document.read') ? '/documents' : null}
      canWrite={allowsAll(me, 'grants.manage')}
      canExport={allows(me, 'grants.export')}
      canVerify
    />
  );
}

export function DelegatedApplicationPage() {
  const { grantId = '' } = useParams();
  const { api } = useSession();
  const grants = useQuery({
    queryKey: ['grants', 'received'],
    queryFn: () => api<ReceivedGrant[]>('/grants/received'),
  });
  const grant = grants.data?.find((g) => g.id === grantId);
  if (!grant) return grants.isLoading ? <p className="muted">Caricamento…</p> : null;
  return (
    <ApplicationPage
      apiBase={`/grants/${grantId}/grant-applications`}
      back={`/deleghe/${grantId}/bandi`}
      documentsPath={grant.documents ? `/grants/${grantId}/documents` : null}
      canWrite={grant.operations.includes('UPDATE')}
      canExport={grant.operations.includes('EXPORT')}
      canVerify={grant.operations.includes('EXPORT')}
    />
  );
}

function ApplicationPage({
  apiBase,
  back,
  documentsPath,
  canWrite,
  canExport,
  canVerify,
}: PageProps) {
  const { applicationId = '' } = useParams();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const key = ['grant-application', apiBase, applicationId];
  const application = useQuery({
    queryKey: key,
    queryFn: () => api<Application>(`${apiBase}/${applicationId}`),
    retry: false,
  });
  const archive = useArchive(documentsPath, canWrite);
  const act = useMutation({
    mutationFn: (x: { path: string; method: 'POST' | 'PATCH' | 'PUT'; body: unknown }) =>
      api<Application>(`${apiBase}/${applicationId}${x.path}`, { method: x.method, body: x.body }),
    onSuccess: async (a) => {
      queryClient.setQueryData(key, a);
      await queryClient.invalidateQueries({ queryKey: ['grant-applications', apiBase] });
    },
  });
  const a = application.data;
  return (
    <>
      <p>
        <Link to={back}>← Bandi e contributi</Link>
      </p>
      {application.isError && <Problem error={application.error} />}
      {a && (
        <>
          <h1>Domanda: {a.title}</h1>
          <p>
            {stateBadge(a.state, a.stateLabel)} <strong>{contributionText(a.contribution)}</strong>
          </p>
          <p className="notice" role="note">
            {DISCLAIMER}
          </p>
          <p className="muted">
            Bando versione {a.version}
            {a.closesOn && ` · chiude il ${italianDate(a.closesOn)}`}
            {a.ratePercent && ` · contributo ${a.ratePercent.replace('.', ',')}%`}
            {a.maxGrant && ` · fino a ${money(a.maxGrant)}`}
          </p>
          {a.newerVersion !== null && (
            <p className="notice" role="note">
              È uscita la versione {a.newerVersion} del bando: controlla cosa è cambiato prima di
              presentare.
            </p>
          )}
          {act.isError && <Problem error={act.error} />}
          <Facts a={a} />
          {canWrite && a.next.length > 0 && (
            <NextState
              key={`${a.state}-${a.updatedAt}`}
              a={a}
              archive={archive}
              busy={act.isPending}
              onMove={(body) => act.mutate({ path: '/state', method: 'POST', body })}
            />
          )}
          <Budget
            key={`budget-${a.updatedAt}`}
            a={a}
            canWrite={canWrite && a.budgetEditable}
            busy={act.isPending}
            onSave={(lines) => act.mutate({ path: '/budget', method: 'PUT', body: { lines } })}
          />
          {canWrite && !['CLOSED', 'WITHDRAWN'].includes(a.state) && (
            <Details
              key={`details-${a.updatedAt}`}
              a={a}
              busy={act.isPending}
              onSave={(body) => act.mutate({ path: '', method: 'PATCH', body })}
            />
          )}
          {!['INTEREST', 'PREPARING', 'WITHDRAWN'].includes(a.state) && (
            <ApplicationExpenses
              apiBase={apiBase}
              applicationId={a.id}
              canWrite={canWrite}
              archive={archive}
              onChanged={() => queryClient.invalidateQueries({ queryKey: key })}
            />
          )}
          {canVerify && (
            <ReportDossier
              canExport={canExport}
              apiBase={apiBase}
              applicationId={a.id}
              draft={a.reportedOn === null}
              onChanged={() => queryClient.invalidateQueries({ queryKey: key })}
            />
          )}
          <History a={a} />
        </>
      )}
    </>
  );
}

function DocLink({ doc }: { doc: Application['receiptDocument'] }) {
  if (!doc) return null;
  return doc.id ? <Link to={`/archivio/${doc.id}`}>{doc.title}</Link> : <em>{doc.title}</em>;
}

function Facts({ a }: { a: Application }) {
  return (
    <dl className="facts">
      {a.practice && (
        <>
          <dt>Pratica</dt>
          <dd>
            <Link to={`/pratiche/${a.practice.id}`}>{a.practice.name}</Link>
          </dd>
        </>
      )}
      {a.submittedOn && (
        <>
          <dt>Presentata</dt>
          <dd>
            il {italianDate(a.submittedOn)}, protocollo {a.protocolNumber} ·{' '}
            <DocLink doc={a.receiptDocument} />
          </dd>
        </>
      )}
      {a.outcomeOn && (
        <>
          <dt>Esito</dt>
          <dd>
            il {italianDate(a.outcomeOn)}
            {a.admittedAmount && `, ammessi ${money(a.admittedAmount)}`} ·{' '}
            <DocLink doc={a.outcomeDocument} />
          </dd>
        </>
      )}
      {a.reportingDueOn && (
        <>
          <dt>Rendicontazione</dt>
          <dd>
            entro il {italianDate(a.reportingDueOn)}
            {a.deadline &&
              (a.deadline.certainty === 'CONFIRMED'
                ? ' (confermata)'
                : ' (da verificare: confermala nelle scadenze)')}{' '}
            · <Link to="/scadenze">Scadenze</Link>
          </dd>
        </>
      )}
      {a.reportedOn && (
        <>
          <dt>Rendicontata</dt>
          <dd>
            il {italianDate(a.reportedOn)} <DocLink doc={a.reportDocument} />
          </dd>
        </>
      )}
      {(a.eligibleFrom || a.eligibleTo) && (
        <>
          <dt>Spese ammissibili</dt>
          <dd>
            {a.eligibleFrom && `dal ${italianDate(a.eligibleFrom)} `}
            {a.eligibleTo && `al ${italianDate(a.eligibleTo)}`}
          </dd>
        </>
      )}
      {a.withdrawReason && (
        <>
          <dt>Rinuncia</dt>
          <dd>{a.withdrawReason}</dd>
        </>
      )}
      <dt>IVA</dt>
      <dd>{a.vatEligible ? `ammessa (${a.vatNote ?? ''})` : 'non ammessa'}</dd>
      {a.odooRef && (
        <>
          <dt>Riferimento Odoo</dt>
          <dd>{a.odooRef}</dd>
        </>
      )}
    </dl>
  );
}

function DocumentSelect({
  archive,
  value,
  onChange,
  label,
}: {
  archive: ArchiveDocument[] | null;
  value: string;
  onChange: (id: string) => void;
  label: string;
}) {
  if (archive === null) {
    return <p className="muted">La delega non comprende l’archivio dei documenti dell’azienda.</p>;
  }
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">— scegli dall’archivio —</option>
        {archive.map((d) => (
          <option key={d.id} value={d.id}>
            {d.title}
          </option>
        ))}
      </select>
    </label>
  );
}

function NextState({
  a,
  archive,
  busy,
  onMove,
}: {
  a: Application;
  archive: ArchiveDocument[] | null;
  busy: boolean;
  onMove: (body: Record<string, unknown>) => void;
}) {
  const [to, setTo] = useState<ApplicationState>(a.next[0]?.state ?? 'WITHDRAWN');
  const [date, setDate] = useState('');
  const [protocolNumber, setProtocol] = useState('');
  const [documentId, setDocument] = useState('');
  const [admittedAmount, setAdmitted] = useState('');
  const [reportingDueOn, setReporting] = useState('');
  const [reason, setReason] = useState('');
  const outcome = to === 'ADMITTED' || to === 'PARTIALLY_ADMITTED' || to === 'REJECTED';
  const admitted = to === 'ADMITTED' || to === 'PARTIALLY_ADMITTED';
  const needsDate = to === 'SUBMITTED' || outcome || to === 'REPORTED';
  const needsDocument = to === 'SUBMITTED' || outcome || to === 'REPORTED';
  return (
    <form
      className="card"
      aria-label="Cambia lo stato della domanda"
      onSubmit={(e) => {
        e.preventDefault();
        onMove({
          to,
          ...(needsDate ? { date } : {}),
          ...(to === 'SUBMITTED' ? { protocolNumber } : {}),
          ...(needsDocument && documentId ? { documentId } : {}),
          ...(admitted ? { admittedAmount, reportingDueOn: reportingDueOn || null } : {}),
          ...(reason ? { reason } : {}),
        });
      }}
    >
      <h2>Prossimo passo</h2>
      <label>
        Nuovo stato
        <select value={to} onChange={(e) => setTo(e.target.value as ApplicationState)}>
          {a.next.map((n) => (
            <option key={n.state} value={n.state}>
              {n.label}
            </option>
          ))}
        </select>
      </label>
      {to === 'SUBMITTED' && (
        <p className="muted">
          Alla presentazione il budget viene fissato com’è ora, con la sua impronta SHA-256, e non
          si cambia più.
        </p>
      )}
      {needsDate && (
        <label>
          {to === 'SUBMITTED'
            ? 'Data di presentazione'
            : to === 'REPORTED'
              ? 'Data della rendicontazione'
              : 'Data dell’esito'}
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
      )}
      {to === 'SUBMITTED' && (
        <label>
          Numero di protocollo dato dall’ente
          <input
            value={protocolNumber}
            onChange={(e) => setProtocol(e.target.value)}
            maxLength={100}
            required
          />
        </label>
      )}
      {needsDocument && (
        <DocumentSelect
          archive={archive}
          value={documentId}
          onChange={setDocument}
          label={
            to === 'SUBMITTED'
              ? 'Ricevuta di presentazione'
              : to === 'REPORTED'
                ? 'Ricevuta della rendicontazione (facoltativa)'
                : 'Documento dell’ente con l’esito'
          }
        />
      )}
      {admitted && (
        <>
          <label>
            Importo ammesso (dal documento dell’ente)
            <input
              inputMode="decimal"
              value={admittedAmount}
              onChange={(e) => setAdmitted(e.target.value)}
              placeholder="12.500,00"
              required
            />
          </label>
          <label>
            Scadenza della rendicontazione (facoltativa)
            <input
              type="date"
              value={reportingDueOn}
              onChange={(e) => setReporting(e.target.value)}
            />
          </label>
        </>
      )}
      <label>
        {to === 'WITHDRAWN' ? 'Motivo della rinuncia' : 'Nota (facoltativa)'}
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={2000}
          required={to === 'WITHDRAWN'}
        />
      </label>
      <div className="actions">
        <button type="submit" disabled={busy}>
          Passa a «{STATE_LABELS[to]}»
        </button>
      </div>
    </form>
  );
}

type LineDraft = { categoryKey: string; description: string; amount: string; vatAmount: string };

const draftOf = (l: BudgetLine): LineDraft => ({
  categoryKey: l.categoryKey ?? '',
  description: l.description,
  amount: l.amount.replace('.', ','),
  vatAmount: l.vatAmount === '0.00' ? '' : l.vatAmount.replace('.', ','),
});

function Budget({
  a,
  canWrite,
  busy,
  onSave,
}: {
  a: Application;
  canWrite: boolean;
  busy: boolean;
  onSave: (lines: unknown[]) => void;
}) {
  const [lines, setLines] = useState<LineDraft[]>(a.budget.lines.map(draftOf));
  const change = (i: number, patch: Partial<LineDraft>) =>
    setLines((all) => all.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <section className="card" aria-label="Budget">
      <h2>Budget</h2>
      {a.budget.frozen && (
        <p className="muted">
          Fissato alla presentazione il {italianDate(a.budget.frozen.at.slice(0, 10))} · impronta
          SHA-256 <code>{a.budget.frozen.sha256.slice(0, 16)}…</code>
        </p>
      )}
      {!canWrite && a.budget.lines.length === 0 && <p className="muted">Nessuna voce.</p>}
      {!canWrite && a.budget.lines.length > 0 && (
        <table className="list cards" aria-label="Voci di budget">
          <thead>
            <tr>
              <th>Spesa</th>
              <th>Descrizione</th>
              <th>Imponibile</th>
              <th>IVA</th>
            </tr>
          </thead>
          <tbody>
            {a.budget.lines.map((l, i) => (
              <tr key={i}>
                <td data-label="Spesa">{l.categoryLabel ?? '—'}</td>
                <td data-label="Descrizione">{l.description}</td>
                <td data-label="Imponibile">{money(l.amount)}</td>
                <td data-label="IVA">{money(l.vatAmount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canWrite && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSave(
              lines.map((l) => ({
                categoryKey: l.categoryKey || null,
                description: l.description,
                amount: l.amount,
                vatAmount: l.vatAmount || null,
              })),
            );
          }}
        >
          {lines.map((l, i) => (
            <fieldset key={i} className="plain-fieldset">
              <legend>Voce {i + 1}</legend>
              {a.categories.length > 0 && (
                <label>
                  Spesa ammissibile
                  <select
                    value={l.categoryKey}
                    onChange={(e) => change(i, { categoryKey: e.target.value })}
                    required
                  >
                    <option value="">— scegli —</option>
                    {a.categories.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Descrizione
                <input
                  value={l.description}
                  onChange={(e) => change(i, { description: e.target.value })}
                  maxLength={300}
                  required
                />
              </label>
              <label>
                Imponibile (€)
                <input
                  inputMode="decimal"
                  value={l.amount}
                  onChange={(e) => change(i, { amount: e.target.value })}
                  placeholder="1.000,00"
                  required
                />
              </label>
              <label>
                IVA (€)
                <input
                  inputMode="decimal"
                  value={l.vatAmount}
                  onChange={(e) => change(i, { vatAmount: e.target.value })}
                  placeholder="0,00"
                />
              </label>
              <button
                type="button"
                className="secondary"
                onClick={() => setLines((all) => all.filter((_, j) => j !== i))}
              >
                Togli la voce
              </button>
            </fieldset>
          ))}
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() =>
                setLines((all) => [
                  ...all,
                  { categoryKey: '', description: '', amount: '', vatAmount: '' },
                ])
              }
            >
              Aggiungi una voce
            </button>
            <button type="submit" disabled={busy}>
              Salva il budget
            </button>
          </div>
        </form>
      )}
      <p>
        Imponibile {money(a.budget.totalAmount)} · IVA {money(a.budget.totalVat)} · ammissibile{' '}
        <strong>{money(a.budget.eligibleTotal)}</strong>
        {!a.vatEligible && ' (IVA esclusa)'}
      </p>
      <p className="muted">
        {contributionText(a.contribution)}
        {a.contribution.kind === 'ESTIMATE' &&
          ': è una stima (ammissibile × percentuale del bando), non l’importo spettante.'}
      </p>
    </section>
  );
}

function Details({
  a,
  busy,
  onSave,
}: {
  a: Application;
  busy: boolean;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const [practiceId, setPractice] = useState(a.practice?.id ?? '');
  const [vatEligible, setVat] = useState(a.vatEligible);
  const [vatNote, setVatNote] = useState(a.vatNote ?? '');
  const [odooRef, setOdoo] = useState(a.odooRef ?? '');
  const [reportingDueOn, setReporting] = useState(a.reportingDueOn ?? '');
  const admitted = ['ADMITTED', 'PARTIALLY_ADMITTED', 'REPORTING'].includes(a.state);
  // Fase 7A-2b: the period of the eligible expenses, from the admission document.
  const [eligibleFrom, setFrom] = useState(a.eligibleFrom ?? '');
  const [eligibleTo, setTo] = useState(a.eligibleTo ?? '');
  const submitted = !a.budgetEditable;
  return (
    <form
      className="card"
      aria-label="Dati della domanda"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          ...(a.practiceChoices ? { practiceId: practiceId || null } : {}),
          ...(a.budgetEditable ? { vatEligible, vatNote: vatNote || null } : {}),
          odooRef: odooRef || null,
          ...(admitted ? { reportingDueOn: reportingDueOn || null } : {}),
          ...(submitted
            ? { eligibleFrom: eligibleFrom || null, eligibleTo: eligibleTo || null }
            : {}),
        });
      }}
    >
      <h2>Dati della domanda</h2>
      {a.practiceChoices && (
        <label>
          Pratica collegata
          <select value={practiceId} onChange={(e) => setPractice(e.target.value)}>
            <option value="">— nessuna —</option>
            {a.practiceChoices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {a.budgetEditable && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={vatEligible}
              onChange={(e) => setVat(e.target.checked)}
            />{' '}
            L’IVA è ammessa da questo bando
          </label>
          {vatEligible && (
            <label>
              Perché (la regola del bando)
              <input
                value={vatNote}
                onChange={(e) => setVatNote(e.target.value)}
                maxLength={2000}
                required
              />
            </label>
          )}
        </>
      )}
      {admitted && (
        <label>
          Scadenza della rendicontazione
          <input
            type="date"
            value={reportingDueOn}
            onChange={(e) => setReporting(e.target.value)}
          />
        </label>
      )}
      {submitted && (
        <>
          <label>
            Spese ammissibili dal (dal documento di ammissione)
            <input type="date" value={eligibleFrom} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            Spese ammissibili al
            <input type="date" value={eligibleTo} onChange={(e) => setTo(e.target.value)} />
          </label>
        </>
      )}
      <label>
        Riferimento Odoo (facoltativo)
        <input value={odooRef} onChange={(e) => setOdoo(e.target.value)} maxLength={100} />
      </label>
      <div className="actions">
        <button type="submit" disabled={busy}>
          Salva
        </button>
      </div>
    </form>
  );
}

const EVENT_LABELS: Record<string, string> = {
  CREATED: 'Domanda creata',
  STATE: 'Stato',
  CHANGED: 'Modifica',
  BUDGET: 'Budget salvato',
  DEADLINE: 'Scadenza della rendicontazione',
  EXPENSE: 'Spesa registrata',
  EXPENSE_CHANGED: 'Spesa modificata',
  EXPENSE_CANCELLED: 'Spesa annullata',
  EXPENSE_VERIFIED: 'Verifica di una spesa',
  REPORT: 'Dossier di rendicontazione',
};

function stateName(value: string | null) {
  return value && value in STATE_LABELS ? STATE_LABELS[value as ApplicationState] : value;
}

function History({ a }: { a: Application }) {
  return (
    <section aria-label="Cronologia">
      <h2>Cronologia</h2>
      <ul className="plain">
        {[...a.events].reverse().map((e, i) => (
          <li key={i}>
            <strong>{EVENT_LABELS[e.kind] ?? e.kind}</strong>
            {e.kind === 'STATE' && `: ${stateName(e.from)} → ${stateName(e.to)}`}
            {e.kind === 'CHANGED' && e.note && `: ${e.note}`}
            {e.kind === 'DEADLINE' &&
              `: ${e.to ? italianDate(e.to) : 'tolta'}${e.from ? ` (era ${italianDate(e.from)})` : ''}`}
            {e.kind !== 'CHANGED' && e.kind !== 'DEADLINE' && e.note && ` · ${e.note}`}
            {e.document && (
              <>
                {' · '}
                <DocLink doc={e.document} />
              </>
            )}
            <span className="muted">
              {' '}
              · {new Date(e.at).toLocaleString('it-IT')}
              {e.by && ` · ${e.by}`}
              {e.byDelegation && ' (tramite delega)'}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
