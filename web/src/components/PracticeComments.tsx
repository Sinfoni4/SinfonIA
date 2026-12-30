import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';

import { describeError } from '../api/client';
import { formatDate, type PracticeComment } from '../api/practices';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 2B: the comments of a practice and, for who may read them, its internal notes. A comment
 * is never edited: it can be withdrawn, and the withdrawal stays. Shared by one's own practices
 * and those reached through a delegation (`basePath`).
 */
export function PracticeComments({
  basePath,
  canComment,
  canNote,
}: {
  /** `/practices/<id>` or `/grants/<grant>/practices/<id>`. */
  basePath: string;
  canComment: boolean;
  canNote: boolean;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const key = ['practice-comments', basePath];

  const comments = useQuery({
    queryKey: key,
    queryFn: () => api<PracticeComment[]>(`${basePath}/comments`),
    retry: false,
  });
  const add = useMutation({
    mutationFn: () =>
      api(`${basePath}/comments`, { method: 'POST', body: { body: body.trim(), internal } }),
    onSuccess: async () => {
      setBody('');
      setInternal(false);
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const withdraw = useMutation({
    mutationFn: (commentId: string) =>
      api(`${basePath}/comments/${commentId}/withdraw`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });

  // An older backend has no comments: nothing is shown.
  if (comments.isError) return null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (body.trim()) add.mutate();
  };

  return (
    <section className="card" aria-labelledby="comments-title">
      <h2 id="comments-title">Commenti{canNote ? ' e note interne' : ''}</h2>
      {comments.isPending && <p className="muted">Caricamento…</p>}
      {comments.data && comments.data.length === 0 && (
        <p className="muted">Ancora nessun commento.</p>
      )}
      {comments.data && comments.data.length > 0 && (
        <ul className="plain">
          {comments.data.map((c) => (
            <li key={c.id} aria-label={c.internal ? 'Nota interna' : 'Commento'}>
              <p className="muted">
                {c.author?.label ?? 'persona dell’azienda'}
                {c.delegated ? ' (per delega)' : ''} · {formatDate(c.createdAt)}
                {c.internal && <span className="badge warn"> nota interna</span>}
              </p>
              {c.body !== null ? (
                <p>{c.body}</p>
              ) : (
                <p className="muted">
                  Commento ritirato il {formatDate(c.withdrawnAt ?? c.createdAt)}.
                </p>
              )}
              {c.body !== null && (c.mine || canNote) && (
                <button
                  type="button"
                  className="link"
                  disabled={withdraw.isPending}
                  onClick={() => withdraw.mutate(c.id)}
                >
                  Ritira
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {withdraw.isError && (
        <p className="error" role="alert">
          {describeError(withdraw.error)}
        </p>
      )}
      {canComment && (
        <form className="comment-form" onSubmit={submit}>
          <label htmlFor="comment-body">{internal ? 'Nota interna' : 'Nuovo commento'}</label>
          <textarea
            id="comment-body"
            value={body}
            maxLength={2000}
            rows={3}
            onChange={(e) => setBody(e.target.value)}
          />
          {canNote && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={internal}
                onChange={(e) => setInternal(e.target.checked)}
              />{' '}
              Nota interna: la vedono solo amministratori, operatori e delegati
            </label>
          )}
          <div className="actions">
            <button type="submit" disabled={add.isPending || !body.trim()}>
              {internal ? 'Aggiungi la nota' : 'Aggiungi il commento'}
            </button>
          </div>
          {add.isError && (
            <p className="error" role="alert">
              {describeError(add.error)}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
