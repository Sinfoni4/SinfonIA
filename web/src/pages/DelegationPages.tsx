import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';

import {
  dashboardSectorFeatures,
  describeError,
  SECTOR_PAGES,
  type Me,
  allowsAll,
} from '../api/client';
import {
  BENEFICIARY_NAMES,
  DURATIONS,
  endDateIn,
  FIELD_BOOK,
  maxMonths,
  OFFERED_OPERATIONS,
  OPERATION_LABELS,
  STATE_NAMES,
  type DelegatedPage,
  type DelegatedPracticeDetail,
  type GranteeOrganization,
  type GrantOperation,
  type IssuedGrant,
  type ReceivedGrant,
} from '../api/delegations';
import { FORMAT_LABELS, saveExport, type ExportFormat } from '../api/exports';
import { type Member } from '../api/members';
import { fieldValues, shownFields, type CurrentModule } from '../api/modules';
import { ORGANIZATION_TYPE_LABELS } from '../api/organization';
import {
  formatDate,
  kindLabel,
  NEXT_STATES,
  STATE_LABELS,
  TRANSITION_LABELS,
  type Practice,
  type PracticeState,
} from '../api/practices';
import { hasCompanyProfile } from '../api/profile';
import { DocumentChecklist } from '../components/DocumentChecklist';
import { DocumentRequests } from '../components/DocumentRequests';
import { FormatSelect } from '../components/ExportFormat';
import { PracticeComments } from '../components/PracticeComments';
import { missingRequired, PracticeFieldInputs } from '../components/PracticeFieldInputs';
import { useSession } from '../session/session';

import { AttachmentItem, UploadForm } from './PracticeDetailPage';

import { useMutation } from '@/hooks/use-mutation';

/** The code of an organization (its id). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const opsText = (ops: GrantOperation[]) => ops.map((o) => OPERATION_LABELS[o]).join(', ');

/**
 * P19 and P20 (MF8, D3): the delegations the organization gave (administrators) and those it or
 * the person received.
 */
export function DelegationsPage({ me }: { me: Me }) {
  const issues = allowsAll(me, 'grant.issue');
  const [tab, setTab] = useState<'issued' | 'received'>(issues ? 'issued' : 'received');
  return (
    <>
      <h1>Deleghe</h1>
      <p className="muted">
        Una delega permette a una persona o a un&apos;altra organizzazione di lavorare sulle
        pratiche dell&apos;azienda, solo per le operazioni scelte e fino a una data: al massimo 12
        mesi, 3 se comprende l&apos;export. Si rinnova solo con una scelta esplicita e si revoca in
        qualsiasi momento.
      </p>
      <nav className="tabs" aria-label="Deleghe">
        {issues && (
          <button
            type="button"
            className={`link ${tab === 'issued' ? 'active' : ''}`}
            aria-pressed={tab === 'issued'}
            onClick={() => setTab('issued')}
          >
            Concesse
          </button>
        )}
        <button
          type="button"
          className={`link ${tab === 'received' ? 'active' : ''}`}
          aria-pressed={tab === 'received'}
          onClick={() => setTab('received')}
        >
          Ricevute
        </button>
      </nav>
      {tab === 'issued' && issues ? <IssuedTab me={me} /> : <ReceivedTab me={me} />}
    </>
  );
}

function IssuedTab({ me }: { me: Me }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['grants-issued', me.current.orgId],
    queryFn: () => api<IssuedGrant[]>('/grants/issued'),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['grants-issued'] });
  const act = useMutation({
    mutationFn: ({ url, body }: { url: string; body: unknown; done: string }) =>
      api(url, { method: 'POST', body }),
    onSuccess: async (_d, { done }) => {
      setNotice(done);
      await refresh();
    },
  });

  return (
    <>
      <NewGrantForm
        me={me}
        onDone={async () => {
          setNotice('Delega concessa.');
          await refresh();
        }}
      />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {act.isError && (
        <p className="error" role="alert">
          {describeError(act.error)}
        </p>
      )}
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      {query.data && query.data.length === 0 && (
        <p className="muted">L&apos;azienda non ha concesso deleghe.</p>
      )}
      <ul className="review-list">
        {query.data?.map((g) => (
          <li key={g.id} className="card">
            <p>
              <strong>{g.grantee.name}</strong>{' '}
              <span className={`badge ${g.state === 'ACTIVE' ? '' : 'warn'}`}>
                {STATE_NAMES[g.state]}
              </span>
            </p>
            <p className="muted">
              Può {opsText(g.operations)} · fino al {formatDate(g.validUntil)}
            </p>
            {(g.registers?.length ?? 0) > 0 && (
              <p className="muted">Registri: {g.registers?.map((r) => r.label).join(', ')}</p>
            )}
            {g.profile && <p className="muted">Comprende il profilo aziendale</p>}
            {g.documents && <p className="muted">Comprende l'archivio dei documenti</p>}
            {g.land && <p className="muted">Comprende i terreni</p>}
            {g.pac && <p className="muted">Comprende le campagne PAC</p>}
            {g.calls && <p className="muted">Comprende i bandi</p>}
            {g.waste && <p className="muted">Comprende i rifiuti e il RENTRI</p>}
            {g.foodSafety && <p className="muted">Comprende HACCP e autocontrollo</p>}
            {g.winery && <p className="muted">Comprende la cantina</p>}
            {g.excise && <p className="muted">Comprende il rimborso accise</p>}
            {/* Fase 6A-2: two choices the company can change while the delegation lasts. */}
            {g.pac && g.state !== 'REVOKED' && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={g.remindOverdue === true}
                  disabled={act.isPending}
                  onChange={() =>
                    act.mutate({
                      url: `/grants/${g.id}/overdue-reminders`,
                      body: { enabled: !g.remindOverdue },
                      done: g.remindOverdue
                        ? 'Il delegato non riceverà più i solleciti delle scadenze PAC.'
                        : 'Il delegato riceverà anche i solleciti delle scadenze PAC scadute.',
                    })
                  }
                />
                Avvisa il delegato delle scadenze PAC scadute
              </label>
            )}
            {g.infoCommunications !== null && g.infoCommunications !== undefined && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={g.infoCommunications}
                  disabled={act.isPending}
                  onChange={() =>
                    act.mutate({
                      url: `/grants/${g.id}/info-communications`,
                      body: { enabled: !g.infoCommunications },
                      done: g.infoCommunications
                        ? 'Non riceverai più le comunicazioni informative del CAA; quelle di servizio arrivano sempre.'
                        : 'Riceverai di nuovo le comunicazioni informative del CAA.',
                    })
                  }
                />
                Ricevi le comunicazioni informative del CAA (quelle di servizio arrivano sempre)
              </label>
            )}
            {g.granteeType === 'ORGANIZATION' && (
              <div>
                <strong>Persone che possono usarla</strong>
                {g.beneficiaries.length === 0 && (
                  <p className="muted">
                    Nessuna ancora: l&apos;organizzazione delegata propone i nomi, tu li approvi.
                  </p>
                )}
                <ul className="plain">
                  {g.beneficiaries.map((b) => (
                    <li key={b.userId}>
                      {b.email ?? 'account della chat'} · {BENEFICIARY_NAMES[b.status]}{' '}
                      {b.status === 'PROPOSED' && g.state === 'ACTIVE' && (
                        <button
                          type="button"
                          className="link"
                          disabled={act.isPending}
                          onClick={() =>
                            act.mutate({
                              url: `/grants/${g.id}/beneficiaries/approve`,
                              body: { userId: b.userId },
                              done: 'Persona approvata.',
                            })
                          }
                        >
                          Approva
                        </button>
                      )}
                      {b.status !== 'REVOKED' && (
                        <button
                          type="button"
                          className="link"
                          disabled={act.isPending}
                          onClick={() =>
                            act.mutate({
                              url: `/grants/${g.id}/beneficiaries/remove`,
                              body: { userId: b.userId },
                              done: 'Persona rimossa.',
                            })
                          }
                        >
                          Rimuovi
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {g.state !== 'REVOKED' && (
              <div className="actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={act.isPending}
                  onClick={() =>
                    act.mutate({
                      url: `/grants/${g.id}/renew`,
                      body: { validUntil: endDateIn(maxMonths(g.operations)) },
                      done: `Delega rinnovata per ${maxMonths(g.operations)} mesi.`,
                    })
                  }
                >
                  Rinnova per {maxMonths(g.operations)} mesi
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={act.isPending}
                  onClick={() =>
                    act.mutate({
                      url: `/grants/${g.id}/revoke`,
                      body: {},
                      done: 'Delega revocata: l’accesso è cessato.',
                    })
                  }
                >
                  Revoca
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function NewGrantForm({ me, onDone }: { me: Me; onDone: () => Promise<void> }) {
  const { api } = useSession();
  // The registers of the organization's sector functions, built and on in the dashboard.
  // Fase 3A: «Terreni» is offered apart, not as a register.
  // Fase 5A: «Campagne PAC» too.
  const offeredRegisters = dashboardSectorFeatures(me).filter(
    (f) => f.ready && !(f.id in SECTOR_PAGES),
  );
  const offersLand = dashboardSectorFeatures(me).some((f) => f.id === 'land');
  const [land, setLand] = useState(false);
  const offersPac = dashboardSectorFeatures(me).some((f) => f.id === 'pac_campaign');
  const [pac, setPac] = useState(false);
  // Fase 7A-1: the calls for grants, with whether they may suit the company.
  const offersCalls = dashboardSectorFeatures(me).some((f) => f.id === 'grants');
  const [calls, setCalls] = useState(false);
  // Fase 7B-3: waste and RENTRI, read or changed with the operations chosen.
  const offersWaste = dashboardSectorFeatures(me).some((f) => f.id === 'waste_records');
  const [waste, setWaste] = useState(false);
  // Fase 7C-1: food safety and self-control.
  const offersFoodSafety = dashboardSectorFeatures(me).some((f) => f.id === 'food_safety');
  const [foodSafety, setFoodSafety] = useState(false);
  // Fase 7D-1: the cellar.
  const offersWinery = dashboardSectorFeatures(me).some((f) => f.id === 'winery');
  const [winery, setWinery] = useState(false);
  // Fase ART-A1-2b: the vehicles and km of the excise refund.
  const offersExcise = dashboardSectorFeatures(me).some((f) => f.id === 'excise_refund');
  const [excise, setExcise] = useState(false);
  // Fase 6A-2: off until the company turns it on, also for a CAA.
  const [remindOverdue, setRemindOverdue] = useState(false);
  const [registers, setRegisters] = useState<string[]>([]);
  // Fase 1C: the company profile, for the organizations that have one.
  const offersProfile = hasCompanyProfile(
    me.organizations.find((o) => o.orgId === me.current.orgId),
  );
  const [profile, setProfile] = useState(false);
  // Fase 2A: the archive of documents.
  const [documents, setDocuments] = useState(false);
  const [kind, setKind] = useState<'org' | 'person'>('org');
  const [target, setTarget] = useState('');
  const [operations, setOperations] = useState<GrantOperation[]>(['READ']);
  const [months, setMonths] = useState<number>(12);
  const limit = maxMonths(operations);
  const chosenMonths = Math.min(months, limit);
  // Fase 6A-1: the organization behind the code, shown before granting.
  const code = target.trim();
  const grantee = useQuery({
    queryKey: ['grantee', code],
    queryFn: () => api<GranteeOrganization>(`/grants/grantee/${code}`),
    enabled: kind === 'org' && UUID.test(code),
    retry: false,
  });
  const found = kind === 'org' && UUID.test(code) ? grantee.data : undefined;
  // For a CAA the form proposes its scopes once; the company can take any of them away.
  const [proposedFor, setProposedFor] = useState<string | null>(null);
  const offersFieldBook = offeredRegisters.some((f) => f.id === FIELD_BOOK);
  if (found?.type === 'CAA' && proposedFor !== found.orgId) {
    setProposedFor(found.orgId);
    setPac(offersPac);
    setCalls(offersCalls);
    setDocuments(true);
    setLand(offersLand);
    setProfile(offersProfile);
    if (offersFieldBook) setRegisters((r) => (r.includes(FIELD_BOOK) ? r : [...r, FIELD_BOOK]));
    setOperations(['READ', 'UPDATE', 'EXPORT']);
    setMonths(3);
  }
  const create = useMutation({
    mutationFn: () =>
      api('/grants', {
        method: 'POST',
        body: {
          grantee: kind === 'org' ? { orgId: target.trim() } : { email: target.trim() },
          operations,
          validUntil: endDateIn(chosenMonths),
          ...(registers.length > 0 ? { registers } : {}),
          ...(profile ? { profile: true } : {}),
          ...(documents ? { documents: true } : {}),
          ...(land ? { land: true } : {}),
          ...(pac ? { pac: true } : {}),
          ...(calls ? { calls: true } : {}),
          ...(waste ? { waste: true } : {}),
          ...(foodSafety ? { foodSafety: true } : {}),
          ...(winery ? { winery: true } : {}),
          ...(excise ? { excise: true } : {}),
          ...(pac && remindOverdue ? { remindOverdue: true } : {}),
        },
      }),
    onSuccess: async () => {
      setTarget('');
      await onDone();
    },
  });
  const toggle = (op: GrantOperation) =>
    setOperations((ops) =>
      op === 'READ' ? ops : ops.includes(op) ? ops.filter((o) => o !== op) : [...ops, op],
    );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <form className="card form" onSubmit={submit} aria-labelledby="new-grant-title">
      <h2 id="new-grant-title">Nuova delega</h2>
      <fieldset className="plain-fieldset">
        <legend>A chi</legend>
        <label className="check">
          <input type="radio" checked={kind === 'org'} onChange={() => setKind('org')} />A
          un&apos;organizzazione (es. la rete), con il suo codice
        </label>
        <label className="check">
          <input type="radio" checked={kind === 'person'} onChange={() => setKind('person')} />A una
          persona (es. un consulente), con la sua email
        </label>
      </fieldset>
      <label htmlFor="grant-target">
        {kind === 'org' ? "Codice dell'organizzazione" : 'Email della persona'}
      </label>
      <input
        id="grant-target"
        value={target}
        onChange={(e) => {
          setTarget(e.target.value);
          create.reset();
        }}
      />
      {found && (
        <p role="status">
          {found.name} · {ORGANIZATION_TYPE_LABELS[found.type]}
        </p>
      )}
      {kind === 'org' && UUID.test(code) && grantee.isError && (
        <p className="error" role="alert">
          Nessuna organizzazione attiva con questo codice.
        </p>
      )}
      {found?.type === 'CAA' && (
        <p className="muted">
          È un CAA: sono già scelti gli ambiti che servono per la campagna PAC (campagne, documenti,
          terreni, profilo aziendale e quaderno di campagna, dove li hai) con vedere, aggiornare ed
          esportare. Con l’esportazione la delega dura al massimo 3 mesi: prima della scadenza
          arriva il promemoria per rinnovarla. Puoi togliere quello che vuoi.
        </p>
      )}
      <fieldset className="plain-fieldset">
        <legend>Che cosa può fare</legend>
        {OFFERED_OPERATIONS.filter(
          (op) => (op !== 'DELETE' || registers.length > 0) && (op !== 'APPROVE' || excise),
        ).map((op) => (
          <label key={op} className="check">
            <input
              type="checkbox"
              checked={operations.includes(op)}
              disabled={op === 'READ'}
              onChange={() => toggle(op)}
            />
            {OPERATION_LABELS[op]}
          </label>
        ))}
      </fieldset>
      {offeredRegisters.length > 0 && (
        <fieldset className="plain-fieldset">
          <legend>Registri compresi, oltre alle pratiche</legend>
          {offeredRegisters.map((f) => (
            <label key={f.id} className="check">
              <input
                type="checkbox"
                checked={registers.includes(f.id)}
                onChange={() => {
                  const next = registers.includes(f.id)
                    ? registers.filter((r) => r !== f.id)
                    : [...registers, f.id];
                  setRegisters(next);
                  // Voiding entries needs a register to void them in.
                  if (next.length === 0) setOperations((ops) => ops.filter((o) => o !== 'DELETE'));
                }}
              />
              {f.label}
            </label>
          ))}
        </fieldset>
      )}
      {offersProfile && (
        <label className="check">
          <input type="checkbox" checked={profile} onChange={() => setProfile((p) => !p)} />
          Comprende il profilo aziendale (con «aggiornare» può anche modificarlo e verificarlo)
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={documents} onChange={() => setDocuments((d) => !d)} />
        Comprende l'archivio dei documenti (con «approvare» può anche verificarli)
      </label>
      {offersLand && (
        <label className="check">
          <input type="checkbox" checked={land} onChange={() => setLand((l) => !l)} />
          Comprende i terreni: particelle e appezzamenti (con «aggiornare» può anche modificarli)
        </label>
      )}
      {offersPac && (
        <label className="check">
          <input type="checkbox" checked={pac} onChange={() => setPac((p) => !p)} />
          Comprende le campagne PAC (con «aggiornare» può anche prepararle)
        </label>
      )}
      {offersPac && pac && (
        <label className="check">
          <input
            type="checkbox"
            checked={remindOverdue}
            onChange={() => setRemindOverdue((r) => !r)}
          />
          Avvisa il delegato delle scadenze PAC scadute (riceve anche lui i solleciti)
        </label>
      )}
      {offersCalls && (
        <label className="check">
          <input type="checkbox" checked={calls} onChange={() => setCalls((c) => !c)} />
          Comprende i bandi e la loro compatibilità indicativa con l’azienda (solo lettura)
        </label>
      )}
      {offersWaste && (
        <label className="check">
          <input type="checkbox" checked={waste} onChange={() => setWaste((w) => !w)} />
          Comprende i rifiuti e il RENTRI (registro, FIR, conferimenti, fascicolo), con le
          operazioni scelte
        </label>
      )}
      {offersFoodSafety && (
        <label className="check">
          <input type="checkbox" checked={foodSafety} onChange={() => setFoodSafety((f) => !f)} />
          Comprende HACCP e autocontrollo (stabilimenti, piano, punti di controllo), con le
          operazioni scelte
        </label>
      )}
      {offersWinery && (
        <label className="check">
          <input type="checkbox" checked={winery} onChange={() => setWinery((w) => !w)} />
          Comprende la cantina (cantine, vasi, prodotti, giacenze), con le operazioni scelte
        </label>
      )}
      {offersExcise && (
        <label className="check">
          <input
            type="checkbox"
            checked={excise}
            onChange={() => {
              // Approving is only for the excise declaration.
              if (excise) setOperations((ops) => ops.filter((o) => o !== 'APPROVE'));
              setExcise((x) => !x);
            }}
          />
          Comprende il rimborso accise (mezzi e km del trimestre), con le operazioni scelte
        </label>
      )}
      <label htmlFor="grant-months">Durata</label>
      <select
        id="grant-months"
        value={chosenMonths}
        onChange={(e) => setMonths(Number(e.target.value))}
      >
        {DURATIONS.filter((d) => d <= limit).map((d) => (
          <option key={d} value={d}>
            {d === 1 ? '1 mese' : `${d} mesi`}
          </option>
        ))}
      </select>
      <p className="muted">Scade il {formatDate(endDateIn(chosenMonths))}.</p>
      <button type="submit" disabled={target.trim().length < 5 || create.isPending}>
        Concedi la delega
      </button>
      {create.isError && (
        <p className="error" role="alert">
          {describeError(create.error)}
        </p>
      )}
    </form>
  );
}

function ReceivedTab({ me }: { me: Me }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const proposes = allowsAll(me, 'grant.beneficiaries') && allowsAll(me, 'members.read');
  const [notice, setNotice] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['grants-received', me.current.orgId],
    queryFn: () => api<ReceivedGrant[]>('/grants/received'),
  });
  const members = useQuery({
    queryKey: ['members', me.current.orgId],
    queryFn: () => api<Member[]>('/members'),
    enabled: proposes,
  });
  const propose = useMutation({
    mutationFn: ({ grantId, userId }: { grantId: string; userId: string }) =>
      api(`/grants/${grantId}/beneficiaries`, { method: 'POST', body: { userId } }),
    onSuccess: async () => {
      setNotice("Persona proposta: l'azienda che ha concesso la delega deve approvarla.");
      await queryClient.invalidateQueries({ queryKey: ['grants-received'] });
    },
  });
  const activeMembers = (members.data ?? []).filter((m) => m.status === 'ACTIVE');

  return (
    <>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {propose.isError && (
        <p className="error" role="alert">
          {describeError(propose.error)}
        </p>
      )}
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      {query.data && query.data.length === 0 && <p className="muted">Nessuna delega ricevuta.</p>}
      <ul className="review-list">
        {query.data?.map((g) => {
          const named = new Set(
            g.beneficiaries.filter((b) => b.status !== 'REVOKED').map((b) => b.userId),
          );
          return (
            <li key={g.id} className="card">
              <p>
                <strong>{g.grantor.name}</strong>{' '}
                <span className={`badge ${g.state === 'ACTIVE' ? '' : 'warn'}`}>
                  {STATE_NAMES[g.state]}
                </span>
              </p>
              <p className="muted">
                {g.granteeType === 'USER' ? 'A te' : "All'organizzazione"} · puoi{' '}
                {opsText(g.operations)} · fino al {formatDate(g.validUntil)}
              </p>
              {g.usable ? (
                <div className="actions">
                  <Link to={`/deleghe/${g.id}`} className="button">
                    Apri le pratiche di {g.grantor.name}
                  </Link>
                  {g.registers?.map((r) => (
                    <Link
                      key={r.id}
                      to={`/deleghe/${g.id}/registri/${r.id}`}
                      className="button secondary"
                    >
                      {r.label}
                    </Link>
                  ))}
                  {g.profile && (
                    <Link to={`/deleghe/${g.id}/profilo`} className="button secondary">
                      Profilo aziendale
                    </Link>
                  )}
                  {g.profile && (
                    <Link to={`/deleghe/${g.id}/moduli`} className="button secondary">
                      Moduli agricoli
                    </Link>
                  )}
                  {g.documents && (
                    <Link to={`/deleghe/${g.id}/archivio`} className="button secondary">
                      Archivio documenti
                    </Link>
                  )}
                  {g.land && (
                    <Link to={`/deleghe/${g.id}/terreni`} className="button secondary">
                      Terreni
                    </Link>
                  )}
                  {g.pac && (
                    <Link to={`/deleghe/${g.id}/campagne-pac`} className="button secondary">
                      Campagne PAC
                    </Link>
                  )}
                  {(g.calls || g.profile) && (
                    <Link to={`/deleghe/${g.id}/bandi`} className="button secondary">
                      Bandi
                    </Link>
                  )}
                  {g.waste && (
                    <Link to={`/deleghe/${g.id}/rifiuti`} className="button secondary">
                      Rifiuti
                    </Link>
                  )}
                  {g.foodSafety && (
                    <Link to={`/deleghe/${g.id}/haccp`} className="button secondary">
                      HACCP
                    </Link>
                  )}
                  {g.winery && (
                    <Link to={`/deleghe/${g.id}/cantina`} className="button secondary">
                      Cantina
                    </Link>
                  )}
                  {g.excise && (
                    <Link to={`/deleghe/${g.id}/rimborso-accise`} className="button secondary">
                      Rimborso accise
                    </Link>
                  )}
                </div>
              ) : (
                g.state === 'ACTIVE' &&
                g.granteeType === 'ORGANIZATION' && (
                  <p className="muted">
                    Per usarla devi essere tra le persone approvate da {g.grantor.name}.
                  </p>
                )
              )}
              {g.granteeType === 'ORGANIZATION' && (
                <>
                  <ul className="plain">
                    {g.beneficiaries.map((b) => (
                      <li key={b.userId}>
                        {b.email ?? 'account della chat'} · {BENEFICIARY_NAMES[b.status]}
                      </li>
                    ))}
                  </ul>
                  {proposes && g.state === 'ACTIVE' && (
                    <label>
                      Proponi una persona
                      <select
                        value=""
                        disabled={propose.isPending}
                        onChange={(e) => {
                          if (e.target.value) {
                            setNotice(null);
                            propose.mutate({ grantId: g.id, userId: e.target.value });
                          }
                        }}
                      >
                        <option value="">Scegli…</option>
                        {activeMembers
                          .filter((m) => !named.has(m.userId))
                          .map((m) => (
                            <option key={m.userId} value={m.userId}>
                              {m.email ?? 'account della chat'}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * Work on the practices of another organization through a delegation: always with the name of
 * that organization in view, only the delegated operations offered.
 */
export function DelegatedPracticesPage() {
  const { grantId = '' } = useParams();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['delegated', grantId, page],
    queryFn: () =>
      api<DelegatedPage>(
        `/grants/${grantId}/practices?page=${page}&limit=20&sortBy=updatedAt&sortOrder=desc`,
      ),
    placeholderData: keepPreviousData,
  });
  const move = useMutation({
    mutationFn: ({ id, nextState }: { id: string; nextState: string }) =>
      api(`/grants/${grantId}/practices/${id}/transition`, {
        method: 'POST',
        body: { nextState },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['delegated', grantId] }),
    onError: (err: unknown) => setError(describeError(err)),
  });
  const [format, setFormat] = useState<ExportFormat>('csv');
  const exportCsv = useMutation({
    mutationFn: () =>
      api<{ csv: string; title: string; count: number }>(`/grants/${grantId}/export`, {
        method: 'POST',
        body: {},
      }),
    onSuccess: async (result) => {
      if (result.count === 0) return;
      await saveExport(api, { title: result.title, csv: result.csv, format });
    },
    onError: (err: unknown) => setError(describeError(err)),
  });
  const data = query.data;
  const canUpdate = data?.delegation.operations.includes('UPDATE') ?? false;
  const canExport = data?.delegation.operations.includes('EXPORT') ?? false;
  const canCreate = data?.delegation.operations.includes('CREATE') ?? false;

  return (
    <>
      <p>
        <Link to="/deleghe">← Deleghe</Link>
      </p>
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      {data && (
        <>
          <p className="notice banner" role="note">
            Stai lavorando sui dati di <strong>{data.delegation.grantorName}</strong> per delega,
            fino al {formatDate(data.delegation.validUntil)}. Ogni operazione resta nel suo registro
            attività.
          </p>
          <div className="page-head">
            <h1>Pratiche di {data.delegation.grantorName}</h1>
            {canExport && (
              <div className="actions">
                <FormatSelect id="delegated-export-format" value={format} onChange={setFormat} />
                <button
                  type="button"
                  className="secondary"
                  disabled={exportCsv.isPending}
                  onClick={() => exportCsv.mutate()}
                >
                  Esporta {FORMAT_LABELS[format]}
                </button>
              </div>
            )}
          </div>
          {canCreate && data.module && (
            <DelegatedNewPractice
              grantId={grantId}
              module={data.module}
              onDone={() => queryClient.invalidateQueries({ queryKey: ['delegated', grantId] })}
            />
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {data.items.length === 0 && <p className="muted">Nessuna pratica.</p>}
          {data.items.length > 0 && (
            <table className="list cards">
              <thead>
                <tr>
                  <th scope="col">Pratica</th>
                  <th scope="col">Stato</th>
                  <th scope="col">Aggiornata</th>
                  {canUpdate && (
                    <th scope="col">
                      <span className="visually-hidden">Azioni</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => (
                  <tr key={p.id}>
                    <td data-label="Pratica">
                      <Link to={`/deleghe/${grantId}/pratiche/${p.id}`}>{p.name}</Link>
                    </td>
                    <td data-label="Stato">{STATE_LABELS[p.status]}</td>
                    <td data-label="Aggiornata">{formatDate(p.updatedAt)}</td>
                    {canUpdate && (
                      <td data-label="Azioni">
                        <span className="actions">
                          {NEXT_STATES[p.status].map((s) => (
                            <button
                              key={s}
                              type="button"
                              className="secondary"
                              disabled={move.isPending}
                              onClick={() => {
                                setError(null);
                                move.mutate({ id: p.id, nextState: s });
                              }}
                            >
                              {TRANSITION_LABELS[s]}
                            </button>
                          ))}
                        </span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data.totalPages > 1 && (
            <nav className="pager" aria-label="Pagine">
              <button
                type="button"
                className="secondary"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                Precedenti
              </button>
              <span>
                Pagina {data.page} di {data.totalPages}
              </span>
              <button
                type="button"
                className="secondary"
                disabled={page >= data.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Successive
              </button>
            </nav>
          )}
        </>
      )}
    </>
  );
}

/**
 * AGX-04: one practice of another organization, worked on through a delegation: its documents
 * (download with READ; upload, check of the data, state and step with UPDATE). Every request is
 * checked against the delegation and recorded in that organization's log.
 */
export function DelegatedPracticeDetailPage() {
  const { grantId = '', practiceId = '' } = useParams();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState<PracticeState | null>(null);
  const key = ['delegated-practice', grantId, practiceId] as const;
  const base = `/grants/${grantId}/practices/${practiceId}`;
  const query = useQuery({
    queryKey: key,
    queryFn: () => api<DelegatedPracticeDetail>(base),
  });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: key });
    await queryClient.invalidateQueries({ queryKey: ['delegated', grantId] });
  };
  const transition = useMutation({
    mutationFn: (nextState: PracticeState) =>
      api(`${base}/transition`, { method: 'POST', body: { nextState } }),
    onSuccess: async () => {
      setConfirm(null);
      await refresh();
    },
  });
  const subState = useMutation({
    mutationFn: (value: string | null) =>
      api(`${base}/sub-state`, { method: 'POST', body: { subState: value } }),
    onSuccess: refresh,
  });

  const back = (
    <p>
      <Link to={`/deleghe/${grantId}`}>← Pratiche per delega</Link>
    </p>
  );
  if (query.isPending) return <p className="muted">Caricamento…</p>;
  if (query.isError) {
    return (
      <>
        {back}
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      </>
    );
  }
  const p = query.data;
  const canUpdate = p.delegation.operations.includes('UPDATE');
  const type = p.module.practiceTypes.find((t) => t.kind === p.kind);
  const steps = type?.subStates.filter((s) => s.during.includes(p.status)) ?? [];
  const currentStep = type?.subStates.find((s) => s.key === p.subState);
  const fields = type ? shownFields(type, p.fields) : [];
  const next = canUpdate ? NEXT_STATES[p.status] : [];

  return (
    <>
      {back}
      <p className="notice banner" role="note">
        Stai lavorando sui dati di <strong>{p.delegation.grantorName}</strong> per delega, fino al{' '}
        {formatDate(p.delegation.validUntil)}. Ogni operazione resta nel suo registro attività.
      </p>
      <div className="page-head">
        <h1>{p.name}</h1>
        <span className={`state state-${p.status.toLowerCase()}`}>{STATE_LABELS[p.status]}</span>
      </div>
      <section className="card">
        <dl className="facts">
          <dt>Tipo</dt>
          <dd>{kindLabel(p)}</dd>
          {fields.map((f) => (
            <Fragment key={f.key}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </Fragment>
          ))}
          {currentStep && (
            <>
              <dt>Fase</dt>
              <dd>{currentStep.label}</dd>
            </>
          )}
          <dt>Aggiornata</dt>
          <dd>{formatDate(p.updatedAt)}</dd>
        </dl>
        {next.length > 0 && (
          <div className="actions">
            {confirm ? (
              <>
                <span>Confermi «{TRANSITION_LABELS[confirm]}» per questa pratica?</span>
                <button
                  type="button"
                  disabled={transition.isPending}
                  onClick={() => transition.mutate(confirm)}
                >
                  Conferma
                </button>
                <button type="button" className="link" onClick={() => setConfirm(null)}>
                  Annulla
                </button>
              </>
            ) : (
              next.map((s) => (
                <button key={s} type="button" className="secondary" onClick={() => setConfirm(s)}>
                  {TRANSITION_LABELS[s]}
                </button>
              ))
            )}
          </div>
        )}
        {transition.isError && (
          <p className="error" role="alert">
            {describeError(transition.error)}
          </p>
        )}
        {canUpdate && steps.length > 0 && (
          <div className="actions">
            <label htmlFor="sub-state">Fase</label>
            <select
              id="sub-state"
              value={currentStep?.key ?? ''}
              disabled={subState.isPending}
              onChange={(e) => subState.mutate(e.target.value || null)}
            >
              <option value="">Nessuna</option>
              {steps.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        )}
        {subState.isError && (
          <p className="error" role="alert">
            {describeError(subState.error)}
          </p>
        )}
      </section>

      {p.checklist && <DocumentChecklist checklist={p.checklist} />}
      {p.documentRequests && (
        <DocumentRequests
          practiceId={practiceId}
          basePath={base}
          requests={p.documentRequests}
          expected={type?.expectedDocuments ?? []}
          attachments={p.attachments}
          canManage={canUpdate}
          refreshKeys={[key]}
        />
      )}

      {/* Fase 2B: who works through a delegation reads and writes comments and notes. */}
      <PracticeComments basePath={base} canComment={canUpdate} canNote />

      <section className="card" aria-labelledby="attachments-title">
        <h2 id="attachments-title">Allegati</h2>
        {p.attachments.length === 0 && <p className="muted">Nessun allegato.</p>}
        <ul className="attachments">
          {p.attachments.map((a) => (
            <AttachmentItem
              key={a.id}
              practiceId={practiceId}
              attachment={a}
              basePath={base}
              refreshKey={key}
              canValidate={canUpdate}
              expected={type?.expectedDocuments ?? []}
            />
          ))}
        </ul>
        {canUpdate && (
          <UploadForm
            practiceId={practiceId}
            basePath={base}
            refreshKey={key}
            expected={type?.expectedDocuments ?? []}
            openRequests={(p.documentRequests ?? []).filter((r) => r.status === 'OPEN')}
          />
        )}
      </section>
    </>
  );
}

/** AGX-04: opening a practice for the organization that gave the delegation. */
function DelegatedNewPractice({
  grantId,
  module,
  onDone,
}: {
  grantId: string;
  module: CurrentModule;
  onDone: () => Promise<void>;
}) {
  const { api } = useSession();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [chosenKind, setKind] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const type =
    module.practiceTypes.find((t) => t.kind === (chosenKind ?? module.defaultKind)) ??
    module.practiceTypes[0];
  const create = useMutation({
    mutationFn: () => {
      const fields = fieldValues(type, values);
      return api<Practice>(`/grants/${grantId}/practices`, {
        method: 'POST',
        body: {
          name: name.trim(),
          kind: type.kind,
          ...(Object.keys(fields).length > 0 ? { fields } : {}),
        },
      });
    },
    onSuccess: async () => {
      setName('');
      setValues({});
      setOpen(false);
      await onDone();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Nuova pratica
      </button>
    );
  }
  return (
    <form className="card form" onSubmit={submit} aria-label="Nuova pratica per delega">
      <label htmlFor="delegated-name">Nome</label>
      <input
        id="delegated-name"
        required
        maxLength={200}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <label htmlFor="delegated-kind">Tipo</label>
      <select
        id="delegated-kind"
        value={type.kind}
        onChange={(e) => {
          setKind(e.target.value);
          setValues({});
        }}
      >
        {module.practiceTypes.map((t) => (
          <option key={t.kind} value={t.kind}>
            {t.label}
          </option>
        ))}
      </select>
      <PracticeFieldInputs
        type={type}
        values={values}
        idPrefix="delegated-field"
        onChange={(key, value) => setValues((v) => ({ ...v, [key]: value }))}
      />
      <p className="muted">
        La pratica sarà dell’organizzazione che ti ha dato la delega, intestata a chi l’ha concessa.
      </p>
      <div className="actions">
        <button
          type="submit"
          disabled={!name.trim() || missingRequired(type, values) || create.isPending}
        >
          Crea pratica
        </button>
        <button type="button" className="link" onClick={() => setOpen(false)}>
          Annulla
        </button>
      </div>
      {create.isError && (
        <p className="error" role="alert">
          {describeError(create.error)}
        </p>
      )}
    </form>
  );
}
