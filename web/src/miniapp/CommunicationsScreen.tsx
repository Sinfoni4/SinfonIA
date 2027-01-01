import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';

import { allows, describeError, type Me, allowsAll } from '../api/client';
import {
  KIND_LABELS,
  MAX_REPLY,
  type ReceivedDetail,
  type ReceivedSummary,
} from '../api/communications';
import { DictateButton, withDictated } from '../components/DictateButton';
import { useSession } from '../session/session';

import { BackIcon, MegaphoneIcon } from './icons';

import { useMutation } from '@/hooks/use-mutation';

/** «12/11» or «12/11/2025» for another year. */
function shortDate(iso: string): string {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('it-IT', {
    day: '2-digit',
    month: '2-digit',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** Fase 2E: how many communications of the networks wait to be read (0 when unknown). */
export function useUnreadCommunications(me: Me): number {
  const { api } = useSession();
  const query = useQuery({
    queryKey: ['communications', me.current.orgId, 'unread'],
    queryFn: () => api<{ count: number }>('/communications/unread'),
    enabled: allows(me, 'communications.read'),
    retry: false,
    staleTime: 60 * 1000,
  });
  return query.data?.count ?? 0;
}

function Head({ title, back }: { title: string; back: string }) {
  return (
    <header className="ma-panel-head">
      <Link to={back} className="ma-iconbtn" aria-label="Indietro">
        <BackIcon />
      </Link>
      <h1>{title}</h1>
      <span style={{ width: 44 }} aria-hidden="true" />
    </header>
  );
}

/** Fase 2E: what the networks of the organization sent, the unread ones in bold. */
export function CommunicationsScreen({ me }: { me: Me }) {
  const { api } = useSession();
  const query = useQuery({
    queryKey: ['communications', me.current.orgId, false],
    queryFn: () => api<ReceivedSummary[]>('/communications'),
  });
  const rows = query.data ?? [];
  return (
    <>
      <Head title="Comunicazioni" back="/tg" />
      {query.isError && (
        <p className="ma-message error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.data && (
        <section className="ma-list" aria-label="Comunicazioni ricevute">
          {rows.map((c) => (
            <Link key={c.id} to={`/tg/comunicazioni/${c.id}`} className="ma-row">
              <MegaphoneIcon size={20} />
              <span className={`ma-row-title${c.readAt ? '' : ' unread'}`}>
                {c.title}
                <small className="ma-muted"> · {c.network}</small>
              </span>
              <span className="ma-row-when">
                {c.withdrawn ? 'ritirata' : c.readAt ? shortDate(c.createdAt) : 'da leggere'}
              </span>
            </Link>
          ))}
          {rows.length === 0 && (
            <p className="ma-muted">Nessuna comunicazione dalle reti a cui aderisci.</p>
          )}
        </section>
      )}
    </>
  );
}

/** Fase 2E: one communication; opening it marks it as read; who may answers the network. */
export function CommunicationScreen({ me }: { me: Me }) {
  const { id } = useParams();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const query = useQuery({
    queryKey: ['communications', me.current.orgId, 'detail', id],
    queryFn: async () => {
      const detail = await api<ReceivedDetail>(`/communications/${id}`);
      // The list and the count change once it is read (not this detail).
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
      <Head title="Comunicazione" back="/tg/comunicazioni" />
      {query.isError && (
        <p className="ma-message error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {c && (
        <section className="ma-list" aria-label={c.title}>
          <h2>{c.title}</h2>
          <p className="ma-muted">
            {c.network} · {shortDate(c.createdAt)} · {KIND_LABELS[c.kind].toLowerCase()}
            {c.confidential ? ' · riservata' : ''}
          </p>
          {c.withdrawn && <p className="ma-message">La rete ha ritirato questa comunicazione.</p>}
          <p className="ma-text">{c.body}</p>
          {c.answers.length > 0 && (
            <>
              <h2>Le vostre risposte</h2>
              {c.answers.map((a) => (
                <p key={a.id} className="ma-text">
                  <small className="ma-muted">{shortDate(a.createdAt)}</small>
                  <br />
                  {a.body}
                </p>
              ))}
            </>
          )}
          {answers && c.canReply && (
            <form className="ma-form" onSubmit={submit}>
              <label>
                Rispondi a {c.network}
                <textarea
                  rows={4}
                  maxLength={MAX_REPLY}
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    reply.reset();
                  }}
                />
                <DictateButton
                  variant="miniapp"
                  disabled={reply.isPending}
                  onText={(heard) => {
                    setText((t) => withDictated(t, heard, MAX_REPLY));
                    reply.reset();
                  }}
                />
              </label>
              <button
                type="submit"
                className="ma-primary"
                disabled={!text.trim() || reply.isPending}
              >
                Invia la risposta
              </button>
              {reply.isError && (
                <p className="ma-message error" role="alert">
                  {describeError(reply.error)}
                </p>
              )}
              {reply.isSuccess && (
                <p className="ma-message" role="status">
                  Risposta inviata: la legge solo {c.network}.
                </p>
              )}
            </form>
          )}
        </section>
      )}
    </>
  );
}
