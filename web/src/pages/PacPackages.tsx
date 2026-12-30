import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { describePacError, type PacPackage, type PacPackageRecipient } from '../api/pac';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 5E-1: the package a company delivers to whom it delegated its CAP campaign (a CAA): the
 * dossier and the files of the documents it cites, in a ZIP with an index of versions and SHA-256.
 * Prepared, approved by an administrator of the company, received when an approved person of the
 * delegate downloads it. Never a sending to the paying agency.
 */

const when = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} kB`
    : `${(bytes / 1024 / 1024).toLocaleString('it-IT', { maximumFractionDigits: 1 })} MB`;

export function packagesKey(apiBase: string, campaignId: string) {
  return ['pac', apiBase, 'packages', campaignId];
}

export function CampaignPackages({
  apiBase,
  campaignId,
  canPrepare,
  canDownload,
  canManage,
  canApprove,
  owner,
}: {
  apiBase: string;
  campaignId: string;
  /** Who may prepare one: who manages the campaigns, or a delegate with «esportare». */
  canPrepare: boolean;
  /** Who may open one: in the company, who reads the whole archive. */
  canDownload: boolean;
  /** Who may withdraw one: who manages the campaigns of the company. */
  canManage: boolean;
  /** Only the administrators of the company approve what leaves it. */
  canApprove: boolean;
  /** The company, when working through a delegation; null for the company's own. */
  owner: string | null;
}) {
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const delegated = owner !== null;
  const key = packagesKey(apiBase, campaignId);
  const [grantId, setGrantId] = useState('');
  const [why, setWhy] = useState<Record<string, string>>({});
  const packages = useQuery({
    queryKey: key,
    queryFn: () => api<PacPackage[]>(`${apiBase}/campaigns/${campaignId}/packages`),
  });
  const recipients = useQuery({
    queryKey: ['pac', 'package-recipients', campaignId],
    queryFn: () => api<PacPackageRecipient[]>(`/pac/campaigns/${campaignId}/package-recipients`),
    enabled: !delegated && canPrepare,
  });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: key });
    await queryClient.invalidateQueries({ queryKey: ['pac', apiBase, 'campaign', campaignId] });
  };
  const prepare = useMutation({
    mutationFn: () =>
      api<{ id: string; files: number; reserved: number }>(
        `${apiBase}/campaigns/${campaignId}/packages`,
        { method: 'POST', body: delegated ? {} : { grantId } },
      ),
    onSuccess: refresh,
  });
  const act = useMutation({
    mutationFn: (input: { id: string; action: 'approve' | 'withdraw'; reason?: string }) =>
      api(`${apiBase}/campaigns/${campaignId}/packages/${input.id}/${input.action}`, {
        method: 'POST',
        body: input.action === 'withdraw' ? { reason: input.reason?.trim() || null } : {},
      }),
    onSuccess: refresh,
  });
  const fetchFile = useMutation({
    mutationFn: (id: string) =>
      download(`${apiBase}/campaigns/${campaignId}/packages/${id}/download`),
    onSuccess: async ({ blob, fileName }) => {
      saveBlob(blob, fileName);
      await refresh();
    },
  });
  const choices = recipients.data ?? [];
  const rows = packages.data ?? [];
  return (
    <section aria-labelledby="pac-packages">
      <h3 id="pac-packages">Pacchetto per la consegna</h3>
      <p className="muted">
        {delegated
          ? `Un file ZIP con il dossier e i file dei documenti che la delega comprende, con l’indice delle versioni e delle impronte SHA-256. Lo approva un amministratore di ${owner}; quando lo scarichi, vale come ricevuta per l’azienda.`
          : 'Un file ZIP per chi ha la delega sulle campagne PAC (per esempio il CAA): il dossier e i file dei documenti citati, con l’indice delle versioni e delle impronte SHA-256. Ci sono solo i documenti che la delega comprende. Lo approva un amministratore; quando il delegato lo scarica, vale come ricevuta. Non è un invio all’organismo pagatore.'}
      </p>
      {canPrepare && (
        <form
          className="actions"
          onSubmit={(e) => {
            e.preventDefault();
            prepare.mutate();
          }}
        >
          {!delegated && (
            <>
              <label htmlFor="pac-package-for">Per</label>
              <select
                id="pac-package-for"
                value={grantId}
                onChange={(e) => setGrantId(e.target.value)}
              >
                <option value="">Scegli la delega…</option>
                {choices.map((r) => (
                  <option key={r.grantId} value={r.grantId}>
                    {r.name}
                  </option>
                ))}
              </select>
            </>
          )}
          <button type="submit" disabled={(!delegated && !grantId) || prepare.isPending}>
            {prepare.isPending ? 'Preparo il pacchetto…' : 'Prepara il pacchetto'}
          </button>
        </form>
      )}
      {!delegated && canPrepare && recipients.isSuccess && choices.length === 0 && (
        <p className="muted">
          Nessuna delega attiva comprende le campagne PAC: prima concedila da «Deleghe».
        </p>
      )}
      {prepare.isError && (
        <p className="error" role="alert">
          {describePacError(prepare.error)}
        </p>
      )}
      {prepare.data && (
        <p role="status">
          Pacchetto preparato con {prepare.data.files}{' '}
          {prepare.data.files === 1 ? 'file' : 'file di documenti'}
          {prepare.data.reserved > 0
            ? `; ${prepare.data.reserved} ${prepare.data.reserved === 1 ? 'documento riservato resta fuori' : 'documenti riservati restano fuori'}`
            : ''}
          .{' '}
          {delegated
            ? 'Ora lo deve approvare l’azienda.'
            : 'Ora lo deve approvare un amministratore.'}
        </p>
      )}
      {(act.isError || fetchFile.isError || packages.isError) && (
        <p className="error" role="alert">
          {describePacError(act.error ?? fetchFile.error ?? packages.error)}
        </p>
      )}
      {packages.isSuccess && rows.length === 0 && (
        <p className="muted">Nessun pacchetto preparato ancora.</p>
      )}
      {rows.length > 0 && (
        <ul className="plain" aria-label="Pacchetti">
          {rows.map((p) => {
            const open = p.state === 'PREPARED' || p.state === 'APPROVED';
            const ready = !delegated || p.state === 'APPROVED' || p.state === 'RECEIVED';
            return (
              <li key={p.id} className="card">
                <strong>Per {p.recipient}</strong>{' '}
                <span className={`badge ${p.state === 'PREPARED' ? 'warn' : ''}`}>
                  {p.stateLabel}
                </span>
                <p className="muted">
                  Preparato il {when(p.createdAt)}
                  {p.preparedBy ? ` da ${p.preparedBy}` : ''}
                  {p.byDelegation ? ' tramite la delega' : ''} · {p.files}{' '}
                  {p.files === 1 ? 'file' : 'file di documenti'} · {size(p.fileSize)}
                  {p.reserved > 0 ? ` · ${p.reserved} riservati fuori` : ''}
                  {p.approvedAt
                    ? ` · approvato il ${when(p.approvedAt)}${p.approvedBy ? ` da ${p.approvedBy}` : ''}`
                    : ''}
                  {p.receivedAt
                    ? ` · ricevuto il ${when(p.receivedAt)}${p.receivedBy ? ` da ${p.receivedBy}` : ''}`
                    : ''}
                  {p.withdrawnAt
                    ? ` · ritirato il ${when(p.withdrawnAt)}${p.withdrawReason ? `: ${p.withdrawReason}` : ''}`
                    : ''}
                  <br />
                  <code>SHA-256 {p.sha256}</code>
                </p>
                <span className="actions">
                  {canDownload && ready && p.state !== 'WITHDRAWN' && (
                    <button
                      type="button"
                      className={delegated && p.state === 'APPROVED' ? undefined : 'secondary'}
                      disabled={fetchFile.isPending}
                      onClick={() => fetchFile.mutate(p.id)}
                    >
                      {delegated && p.state === 'APPROVED'
                        ? 'Scarica (vale come ricevuta)'
                        : 'Scarica'}
                    </button>
                  )}
                  {!delegated && canApprove && p.state === 'PREPARED' && (
                    <button
                      type="button"
                      disabled={act.isPending}
                      onClick={() => act.mutate({ id: p.id, action: 'approve' })}
                    >
                      Approva la consegna
                    </button>
                  )}
                  {!delegated && canManage && open && (
                    <>
                      <label htmlFor={`pac-withdraw-${p.id}`} className="visually-hidden">
                        Motivo del ritiro
                      </label>
                      <input
                        id={`pac-withdraw-${p.id}`}
                        placeholder="Motivo del ritiro (facoltativo)"
                        maxLength={500}
                        value={why[p.id] ?? ''}
                        onChange={(e) => setWhy({ ...why, [p.id]: e.target.value })}
                      />
                      <button
                        type="button"
                        className="secondary"
                        disabled={act.isPending}
                        onClick={() =>
                          act.mutate({ id: p.id, action: 'withdraw', reason: why[p.id] })
                        }
                      >
                        Ritira
                      </button>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
