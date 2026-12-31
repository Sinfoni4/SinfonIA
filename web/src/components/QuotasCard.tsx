import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';

import { describeError } from '../api/client';
import { USAGE_LABELS, type QuotaStatus, type UsageKind } from '../api/usage';
import { ConfirmationCode, useConfirmationCode } from '../pages/platform-confirmation';
import { useSession } from '../session/session';

import type { Verification } from '../api/platform';

import { useMutation } from '@/hooks/use-mutation';

/** The kinds a quota makes sense for (not the tokens, counted with the requests). */
const QUOTA_KINDS: UsageKind[] = [
  'DOCUMENT_RECEIVED',
  'OCR_PAGES',
  'AI_CALL',
  'PRACTICE_OPENED',
  'DOCUMENT_REQUESTED',
  'NOTIFICATION_SENT',
  'COMMUNICATION_SENT',
];

/**
 * Fase 2E-2: the monthly quotas of an organization, set from the console. Empty = no quota. Only
 * warnings at 80% and 100%; nothing is ever blocked.
 */
export function QuotasCard({ orgId }: { orgId: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const key = ['platform', 'organization', orgId, 'quotas'];
  const query = useQuery({
    queryKey: key,
    queryFn: () => api<QuotaStatus[]>(`/platform/organizations/${orgId}/quotas`),
    retry: false,
  });
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!query.data) return;
    setValues(Object.fromEntries(query.data.map((q) => [q.kind, String(q.monthlyLimit)])));
  }, [query.data]);
  const confirm = useConfirmationCode();
  const save = useMutation({
    mutationFn: (verification: Verification) =>
      api<QuotaStatus[]>(`/platform/organizations/${orgId}/quotas`, {
        method: 'PUT',
        body: {
          quotas: QUOTA_KINDS.map((kind) => {
            const v = (values[kind] ?? '').trim();
            return { kind, monthlyLimit: v === '' ? null : Number(v) };
          }),
          verification,
        },
      }),
    onSuccess: (data) => queryClient.setQueryData(key, data),
    onSettled: () => confirm.reset(),
  });
  if (query.isError) return null;
  const invalid = QUOTA_KINDS.some((k) => {
    const v = (values[k] ?? '').trim();
    return v !== '' && !/^[1-9]\d{0,6}$/.test(v);
  });
  const usedOf = (kind: UsageKind) => query.data?.find((q) => q.kind === kind);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (confirm.verification) save.mutate(confirm.verification);
  };

  return (
    <form className="card form" onSubmit={submit} aria-labelledby="quotas-title">
      <h2 id="quotas-title">Quote mensili</h2>
      <p className="muted">
        Solo indicative: all&apos;80% e al 100% gli amministratori dell&apos;organizzazione ricevono
        un avviso, al controllo delle 8:00. Il servizio non si blocca mai. Lascia vuoto per nessuna
        quota.
      </p>
      {QUOTA_KINDS.map((kind) => {
        const status = usedOf(kind);
        return (
          <div key={kind}>
            <label htmlFor={`quota-${kind}`}>{USAGE_LABELS[kind]}</label>
            <input
              id={`quota-${kind}`}
              inputMode="numeric"
              value={values[kind] ?? ''}
              placeholder="nessuna quota"
              onChange={(e) => {
                setValues((v) => ({ ...v, [kind]: e.target.value }));
                save.reset();
              }}
            />
            {status && (
              <span className="muted">
                {' '}
                questo mese {status.used} ({status.percent}%)
              </span>
            )}
          </div>
        );
      })}
      {invalid && (
        <p className="error" role="alert">
          Le quote sono numeri interi da 1 in su.
        </p>
      )}
      <ConfirmationCode confirm={confirm} idPrefix="quotas" />
      <button
        type="submit"
        disabled={!confirm.verification || invalid || save.isPending || !query.data}
      >
        Salva le quote
      </button>
      {save.isError && (
        <p className="error" role="alert">
          {describeError(save.error)}
        </p>
      )}
      {save.isSuccess && <p role="status">Quote salvate.</p>}
    </form>
  );
}
