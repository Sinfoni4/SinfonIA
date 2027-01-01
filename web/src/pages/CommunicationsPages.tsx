import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';

import { describeError, type Me, allowsAll } from '../api/client';
import {
  choicesOf,
  filterTargets,
  KIND_LABELS,
  kindHint,
  MAX_BODY,
  MAX_REPLY,
  MAX_TITLE,
  type CommunicationKind,
  type ReceivedDetail,
  type ReceivedSummary,
  type SendResult,
  type SentDetail,
  type SentSummary,
  type Target,
} from '../api/communications';
import { formatDateTime, NETWORK_TYPES } from '../api/organization';
import { DictateButton, withDictated } from '../components/DictateButton';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

/** Fase 2D: whether the current organization is a network (Fase 6A-2: or a CAA) the person writes for. */
function canSend(me: Me): boolean {
  const current = me.organizations.find((o) => o.orgId === me.current.orgId);
  return (
    allowsAll(me, 'communications.send') &&
    current?.type !== undefined &&
    (NETWORK_TYPES.includes(current.type) || current.type === 'CAA')
  );
}

/** Fase 6A-2: a CAA writes to the companies that delegated it, not to members. */
function isCaa(me: Me): boolean {
  return me.organizations.find((o) => o.orgId === me.current.orgId)?.type === 'CAA';
}

function KindBadge({ kind, confidential }: { kind: CommunicationKind; confidential: boolean }) {
  return (
    <span className="muted">
      {KIND_LABELS[kind]}
      {confidential ? ' · riservata' : ''}
    </span>
  );
}

// --- the company -------------------------------------------------------------------------------

/** What the networks of the company sent, the unread ones first in bold. */
export function CommunicationsInboxPage({ me }: { me: Me }) {
  const { api } = useSession();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const query = useQuery({
    queryKey: ['communications', me.current.orgId, unreadOnly],
    queryFn: () => api<ReceivedSummary[]>(`/communications${unreadOnly ? '?unread=true' : ''}`),
  });
  const rows = query.data ?? [];

  return (
    <>
      <h1>Comunicazioni</h1>
      <p className="muted">
        Avvisi e comunicazioni delle reti, dei consorzi e delle associazioni a cui l&apos;azienda
        aderisce, e dei CAA a cui ha dato una delega. Quando qualcuno dell&apos;azienda ne apre una,
        chi l&apos;ha scritta la vede come letta.
        {canSend(me) && (
          <>
            {' '}
            <Link to="/comunicazioni/inviate">
              {isCaa(me) ? 'Scrivi alle aziende assistite' : 'Scrivi alle aziende della rete'}
            </Link>
            .
          </>
        )}
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={unreadOnly}
          onChange={(e) => setUnreadOnly(e.target.checked)}
        />
        Solo da leggere
      </label>
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      {query.data && rows.length === 0 && (
        <p className="muted">
          {unreadOnly ? 'Nessuna comunicazione da leggere.' : 'Ancora nessuna comunicazione.'}
        </p>
      )}
      {rows.length > 0 && (
        <table className="list cards" aria-label="Comunicazioni ricevute">
          <thead>
            <tr>
              <th>Data</th>
              <th>Da</th>
              <th>Titolo</th>
              <th>Tipo</th>
              <th>Stato</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <td data-label="Data">{formatDateTime(c.createdAt)}</td>
                <td data-label="Da">{c.network}</td>
                <td data-label="Titolo">
                  <Link to={`/comunicazioni/${c.id}`}>
                    {c.readAt ? c.title : <strong>{c.title}</strong>}
                  </Link>
                </td>
                <td data-label="Tipo">
                  <KindBadge kind={c.kind} confidential={c.confidential} />
                </td>
                <td data-label="Stato">
                  {c.withdrawn
                    ? 'ritirata da chi l’ha scritta'
                    : c.readAt
                      ? `letta il ${formatDateTime(c.readAt)}`
                      : 'da leggere'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

/** One communication received: opening it marks it as read; who may answers the network. */
export function ReceivedCommunicationPage({ me }: { me: Me }) {
  const { id } = useParams();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const query = useQuery({
    queryKey: ['communications', me.current.orgId, 'detail', id],
    queryFn: async () => {
      const detail = await api<ReceivedDetail>(`/communications/${id}`);
      // The list changes once it is read (not this detail: it would load again and again).
      void queryClient.invalidateQueries({
        queryKey: ['communications', me.current.orgId],
        predicate: (q) => q.queryKey[2] !== 'detail',
      });
      return detail;
    },
    enabled: Boolean(id),
  });
  const reply = useMutation({
    mutationFn: () =>
      api(`/communications/${id}/replies`, { method: 'POST', body: { body: text.trim() } }),
    onSuccess: async () => {
      setText('');
      await queryClient.invalidateQueries({
        queryKey: ['communications', me.current.orgId, 'detail', id],
      });
    },
  });
  const answers = allowsAll(me, 'communications.reply');
  const c = query.data;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    reply.mutate();
  };

  return (
    <>
      <p>
        <Link to="/comunicazioni">← Tutte le comunicazioni</Link>
      </p>
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      {c && (
        <>
          <h1>{c.title}</h1>
          <p className="muted">
            {c.network} · {formatDateTime(c.createdAt)} ·{' '}
            <KindBadge kind={c.kind} confidential={c.confidential} />
          </p>
          {c.withdrawn && (
            <p className="notice" role="status">
              Chi l&apos;ha scritta ha ritirato questa comunicazione.
            </p>
          )}
          <section className="card">
            <p style={{ whiteSpace: 'pre-wrap' }}>{c.body}</p>
          </section>
          {(c.answers.length > 0 || (answers && c.canReply)) && (
            <section className="card form" aria-labelledby="answers-title">
              <h2 id="answers-title">Risposte a {c.network}</h2>
              {c.answers.length > 0 && (
                <ul className="plain">
                  {c.answers.map((a) => (
                    <li key={a.id}>
                      <span className="muted">{formatDateTime(a.createdAt)}</span>
                      <p style={{ whiteSpace: 'pre-wrap' }}>{a.body}</p>
                    </li>
                  ))}
                </ul>
              )}
              {answers && c.canReply && (
                <form onSubmit={submit}>
                  <label htmlFor="reply-text">Rispondi</label>
                  <textarea
                    id="reply-text"
                    rows={4}
                    maxLength={MAX_REPLY}
                    value={text}
                    onChange={(e) => {
                      setText(e.target.value);
                      reply.reset();
                    }}
                  />
                  <DictateButton
                    disabled={reply.isPending}
                    onText={(heard) => {
                      setText((t) => withDictated(t, heard, MAX_REPLY));
                      reply.reset();
                    }}
                  />
                  <p className="muted">La risposta la legge solo {c.network}.</p>
                  <button type="submit" disabled={!text.trim() || reply.isPending}>
                    Invia la risposta
                  </button>
                  {reply.isError && (
                    <p className="error" role="alert">
                      {describeError(reply.error)}
                    </p>
                  )}
                  {reply.isSuccess && <p role="status">Risposta inviata.</p>}
                </form>
              )}
            </section>
          )}
        </>
      )}
    </>
  );
}

// --- the network -------------------------------------------------------------------------------

/** A network writes to its member companies and sees what it sent. */
export function SentCommunicationsPage({ me }: { me: Me }) {
  const { api } = useSession();
  const allowed = canSend(me);
  const sent = useQuery({
    queryKey: ['network-communications', me.current.orgId],
    queryFn: () => api<SentSummary[]>('/network/communications'),
    enabled: allowed,
  });

  if (!allowed) {
    return (
      <>
        <h1>Comunicazioni inviate</h1>
        <p className="muted">
          Scrivono alle aziende aderenti gli amministratori e gli operatori di una rete, di un
          consorzio o di un&apos;associazione, e quelli di un CAA alle aziende che gli hanno dato
          una delega.
        </p>
      </>
    );
  }
  const rows = sent.data ?? [];

  return (
    <>
      <h1>Comunicazioni alle aziende</h1>
      <Compose me={me} />
      <h2>Inviate</h2>
      {sent.isError && (
        <p className="error" role="alert">
          {describeError(sent.error)}
        </p>
      )}
      {sent.data && rows.length === 0 && <p className="muted">Ancora nessuna comunicazione.</p>}
      {rows.length > 0 && (
        <table className="list cards" aria-label="Comunicazioni inviate">
          <thead>
            <tr>
              <th>Data</th>
              <th>Titolo</th>
              <th>Tipo</th>
              <th>Lette</th>
              <th>Risposte</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <td data-label="Data">{formatDateTime(c.createdAt)}</td>
                <td data-label="Titolo">
                  <Link to={`/comunicazioni/inviate/${c.id}`}>{c.title}</Link>
                  {c.withdrawnAt && <span className="muted"> · ritirata</span>}
                </td>
                <td data-label="Tipo">
                  <KindBadge kind={c.kind} confidential={c.confidential} />
                </td>
                <td data-label="Lette">
                  {c.read} su {c.recipients}
                </td>
                <td data-label="Risposte">{c.replies}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function Compose({ me }: { me: Me }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<CommunicationKind>('SERVICE');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [confidential, setConfidential] = useState(false);
  const [all, setAll] = useState(true);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState({ text: '', municipality: '', sector: '' });
  const targets = useQuery({
    queryKey: ['network-communications', me.current.orgId, 'targets'],
    queryFn: () => api<Target[]>('/network/communications/targets'),
  });
  const list = useMemo(() => targets.data ?? [], [targets.data]);
  const shown = filterTargets(list, filter);
  const reachable = (t: Target) => kind === 'SERVICE' || t.infoCommunications;
  const reached = (all ? list : list.filter((t) => chosen.has(t.orgId))).filter(reachable);
  const send = useMutation({
    mutationFn: () =>
      api<SendResult>('/network/communications', {
        method: 'POST',
        body: {
          kind,
          title: title.trim(),
          body: body.trim(),
          confidential,
          recipients: all ? { all: true } : { orgIds: [...chosen] },
        },
      }),
    onSuccess: async () => {
      setTitle('');
      setBody('');
      setConfidential(false);
      setChosen(new Set());
      await queryClient.invalidateQueries({
        queryKey: ['network-communications', me.current.orgId],
      });
    },
  });
  const toggle = (orgId: string, on: boolean) => {
    setChosen((c) => {
      const next = new Set(c);
      if (on) next.add(orgId);
      else next.delete(orgId);
      return next;
    });
    send.reset();
  };
  const ready = title.trim().length > 0 && body.trim().length > 0 && reached.length > 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    send.mutate();
  };

  return (
    <form className="card form" onSubmit={submit} aria-labelledby="compose-title">
      <h2 id="compose-title">Nuova comunicazione</h2>
      <fieldset className="plain-fieldset">
        <legend>Tipo</legend>
        {(['SERVICE', 'INFO'] as const).map((k) => (
          <label key={k} className="check">
            <input
              type="radio"
              name="kind"
              checked={kind === k}
              onChange={() => {
                setKind(k);
                send.reset();
              }}
            />
            {KIND_LABELS[k]}{' '}
            <span className="muted">— {kindHint(k, isCaa(me) ? 'CAA' : 'rete')}</span>
          </label>
        ))}
      </fieldset>
      <label htmlFor="communication-title">Titolo</label>
      <input
        id="communication-title"
        maxLength={MAX_TITLE}
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          send.reset();
        }}
      />
      <label htmlFor="communication-body">Testo</label>
      <textarea
        id="communication-body"
        rows={8}
        maxLength={MAX_BODY}
        value={body}
        onChange={(e) => {
          setBody(e.target.value);
          send.reset();
        }}
      />
      <p className="muted">
        {body.length} / {MAX_BODY} caratteri. Una comunicazione inviata non si modifica: si può solo
        ritirare.
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={confidential}
          onChange={(e) => setConfidential(e.target.checked)}
        />
        Riservata: in chat arriva solo il titolo, il testo si legge nell&apos;app
      </label>

      <fieldset className="plain-fieldset">
        <legend>Destinatari</legend>
        <label className="check">
          <input type="radio" name="to" checked={all} onChange={() => setAll(true)} />
          {isCaa(me) ? 'Tutte le aziende assistite' : 'Tutte le aziende aderenti'} ({list.length})
        </label>
        <label className="check">
          <input type="radio" name="to" checked={!all} onChange={() => setAll(false)} />
          Aziende scelte ({chosen.size})
        </label>
        {!all && (
          <>
            <div className="actions">
              <input
                aria-label="Cerca per nome"
                placeholder="Cerca per nome"
                value={filter.text}
                onChange={(e) => setFilter((f) => ({ ...f, text: e.target.value }))}
              />
              <select
                aria-label="Comune"
                value={filter.municipality}
                onChange={(e) => setFilter((f) => ({ ...f, municipality: e.target.value }))}
              >
                <option value="">Tutti i comuni</option>
                {choicesOf(list, 'municipality').map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
              <select
                aria-label="Settore"
                value={filter.sector}
                onChange={(e) => setFilter((f) => ({ ...f, sector: e.target.value }))}
              >
                <option value="">Tutti i settori</option>
                {choicesOf(list, 'sector').map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              <button
                type="button"
                className="link"
                onClick={() => shown.forEach((t) => toggle(t.orgId, true))}
              >
                Scegli tutte quelle mostrate
              </button>
            </div>
            <ul className="plain">
              {shown.map((t) => (
                <li key={t.orgId}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={chosen.has(t.orgId)}
                      onChange={(e) => toggle(t.orgId, e.target.checked)}
                    />
                    {t.name}
                    <span className="muted">
                      {[t.municipality, t.sector].filter(Boolean).map((v) => ` · ${v}`)}
                      {!t.infoCommunications && ' · non riceve le informative'}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
      </fieldset>
      <p className="muted">
        La riceveranno {reached.length} {reached.length === 1 ? 'azienda' : 'aziende'}: in chat gli
        amministratori, nell&apos;app chi ha accesso alle comunicazioni.
      </p>
      <button type="submit" disabled={!ready || send.isPending}>
        Invia
      </button>
      {targets.isError && (
        <p className="error" role="alert">
          {describeError(targets.error)}
        </p>
      )}
      {send.isError && (
        <p className="error" role="alert">
          {describeError(send.error)}
        </p>
      )}
      {send.isSuccess && (
        <p role="status">
          Comunicazione inviata a {send.data.recipients}{' '}
          {send.data.recipients === 1 ? 'azienda' : 'aziende'}
          {send.data.skipped > 0
            ? `; ${send.data.skipped} non ricevono le informative ${isCaa(me) ? 'del CAA' : 'della rete'}.`
            : '.'}
        </p>
      )}
    </form>
  );
}

/** One communication of the network: who read it, the answers, and withdrawing it. */
export function SentCommunicationPage({ me }: { me: Me }) {
  const { id } = useParams();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const query = useQuery({
    queryKey: ['network-communications', me.current.orgId, 'detail', id],
    queryFn: () => api<SentDetail>(`/network/communications/${id}`),
    enabled: Boolean(id) && canSend(me),
  });
  const withdraw = useMutation({
    mutationFn: () => api(`/network/communications/${id}/withdraw`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      setConfirming(false);
      await queryClient.invalidateQueries({
        queryKey: ['network-communications', me.current.orgId],
      });
    },
  });
  const c = query.data;

  return (
    <>
      <p>
        <Link to="/comunicazioni/inviate">← Comunicazioni inviate</Link>
      </p>
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && canSend(me) && <p className="muted">Caricamento…</p>}
      {c && (
        <>
          <h1>{c.title}</h1>
          <p className="muted">
            {formatDateTime(c.createdAt)} ·{' '}
            <KindBadge kind={c.kind} confidential={c.confidential} /> · letta da {c.read} su{' '}
            {c.recipients}
          </p>
          {c.withdrawnAt ? (
            <p className="notice" role="status">
              Ritirata il {formatDateTime(c.withdrawnAt)}: chi non l&apos;aveva aperta non la vede
              più.
            </p>
          ) : (
            <div className="actions">
              {confirming ? (
                <>
                  <span>Ritirarla? Chi non l&apos;ha ancora aperta non la vedrà più.</span>
                  <button
                    type="button"
                    className="danger"
                    disabled={withdraw.isPending}
                    onClick={() => withdraw.mutate()}
                  >
                    Sì, ritira
                  </button>
                  <button type="button" className="link" onClick={() => setConfirming(false)}>
                    Annulla
                  </button>
                </>
              ) : (
                <button type="button" className="secondary" onClick={() => setConfirming(true)}>
                  Ritira la comunicazione
                </button>
              )}
            </div>
          )}
          {withdraw.isError && (
            <p className="error" role="alert">
              {describeError(withdraw.error)}
            </p>
          )}
          <section className="card">
            <p style={{ whiteSpace: 'pre-wrap' }}>{c.body}</p>
          </section>
          <h2>Risposte</h2>
          {c.answers.length === 0 && <p className="muted">Nessuna risposta.</p>}
          <ul className="review-list">
            {c.answers.map((a) => (
              <li key={a.id} className="card">
                <p>
                  <strong>{a.organization}</strong>{' '}
                  <span className="muted">· {formatDateTime(a.createdAt)}</span>
                </p>
                <p style={{ whiteSpace: 'pre-wrap' }}>{a.body}</p>
              </li>
            ))}
          </ul>
          <h2>Aziende</h2>
          <table className="list cards" aria-label="Lettura per azienda">
            <thead>
              <tr>
                <th>Azienda</th>
                <th>Comune</th>
                <th>Lettura</th>
              </tr>
            </thead>
            <tbody>
              {c.companies.map((r) => (
                <tr key={r.orgId}>
                  <td data-label="Azienda">{r.name}</td>
                  <td data-label="Comune">{r.municipality ?? ''}</td>
                  <td data-label="Lettura">
                    {r.readAt ? `letta il ${formatDateTime(r.readAt)}` : 'non ancora letta'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}
