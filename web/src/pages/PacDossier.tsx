import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { describePacError, type PacDossier, type PacDossierCheck } from '../api/pac';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 5D-2B: the dossier of a CAP campaign, a PDF of what SinfonIA holds about it. Every dossier
 * is recorded with its SHA-256, so a file can be checked later. An extract, never a statement of
 * compliance.
 */

const when = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });

export function CampaignDossier({ apiBase, campaignId }: { apiBase: string; campaignId: string }) {
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const key = ['pac', apiBase, 'dossiers', campaignId];
  const dossiers = useQuery({
    queryKey: key,
    queryFn: () => api<PacDossier[]>(`${apiBase}/campaigns/${campaignId}/dossiers`),
  });
  const make = useMutation({
    mutationFn: () => download(`${apiBase}/campaigns/${campaignId}/dossier`),
    onSuccess: async ({ blob, fileName }) => {
      saveBlob(blob, fileName);
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const verify = useMutation({
    mutationFn: (chosen: File) => {
      const form = new FormData();
      form.append('file', chosen);
      return api<PacDossierCheck>(`${apiBase}/campaigns/${campaignId}/dossiers/verify`, {
        method: 'POST',
        form,
      });
    },
  });
  const latest = dossiers.data?.[0];
  return (
    <section aria-labelledby="pac-dossier">
      <h3 id="pac-dossier">Dossier</h3>
      <p className="muted">
        Un PDF con tutto quello che SinfonIA ha della campagna: interventi e superfici, adempimenti
        con risposte ed evidenze, verifiche, controlli, non conformità e azioni correttive, anomalie
        con le loro prove, cronologia, e i documenti citati con l’impronta SHA-256 del loro file. È
        un estratto, non un attestato di conformità. L’impronta di ogni dossier resta registrata,
        così più avanti si può controllare un file.
      </p>
      <span className="actions">
        <button type="button" disabled={make.isPending} onClick={() => make.mutate()}>
          {make.isPending ? 'Preparo il dossier…' : 'Scarica il dossier PDF'}
        </button>
      </span>
      {make.isError && (
        <p className="error" role="alert">
          {describePacError(make.error)}
        </p>
      )}
      {make.isSuccess && latest && (
        <p role="status">
          Dossier scaricato. Impronta SHA-256: <code>{latest.sha256}</code>
        </p>
      )}
      {dossiers.isError && (
        <p className="error" role="alert">
          {describePacError(dossiers.error)}
        </p>
      )}
      {dossiers.data && dossiers.data.length > 0 && (
        <ul className="plain" aria-label="Dossier scaricati">
          {dossiers.data.map((d) => (
            <li key={d.id}>
              {when(d.createdAt)}
              {d.by ? ` · ${d.by}` : ''} · {d.fileName}
              <br />
              <code className="muted">SHA-256 {d.sha256}</code>
            </li>
          ))}
        </ul>
      )}
      {dossiers.data && dossiers.data.length === 0 && (
        <p className="muted">Nessun dossier scaricato ancora.</p>
      )}
      <span className="actions">
        <label htmlFor="pac-dossier-file">Verifica un file</label>
        <input
          id="pac-dossier-file"
          type="file"
          accept="application/pdf"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            verify.reset();
          }}
        />
        <button
          type="button"
          className="secondary"
          disabled={!file || verify.isPending}
          onClick={() => file && verify.mutate(file)}
        >
          Verifica
        </button>
      </span>
      {verify.isError && (
        <p className="error" role="alert">
          {describePacError(verify.error)}
        </p>
      )}
      {verify.data && (
        <p role="status">
          {verify.data.match
            ? `È il file «${verify.data.match.fileName}» del ${when(verify.data.match.createdAt)}, senza modifiche.`
            : 'Non è uno dei dossier di questa campagna né il PDF di una sua anomalia, oppure è stato modificato.'}
        </p>
      )}
    </section>
  );
}
