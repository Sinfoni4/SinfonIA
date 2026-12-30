import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { describeError } from '../api/client';
import { fileToBase64 } from '../api/land';
import {
  CAA_IMPORT_STATUS_LABELS,
  CAA_IMPORTED_STATUS_LABELS,
  IMPORT_MODULE_LABELS,
  IMPORTED_STATUS_LABELS,
  importedCompaniesCsv,
  type ImportedCompanies,
  type ImportedCompany,
  MEMBER_IMPORT_STATUS_LABELS,
  proposedImportModule,
  type ImportModule,
  type MemberImportPreview,
  type MemberImportResult,
} from '../api/network';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase IMP-1: the member companies of an association from a file, for the association («Import
 * aziende») and for the console (`platform`). The console sees the preview only, with which
 * companies are already on the platform. Fase IMP-CAA: a CAA (`caa`) prepares the companies to
 * invite to a delegation. Fase IMP-2: the association and the CAA import (`importPath`) after the
 * preview, choosing the sector of the companies created.
 */
export function MemberImportCard({
  templatePath,
  previewPath,
  importPath,
  module,
  platform = false,
  caa = false,
}: {
  templatePath: string;
  previewPath: string;
  importPath?: string;
  /** The sector of the network or CAA, proposed for the companies created. */
  module?: string;
  platform?: boolean;
  caa?: boolean;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<MemberImportPreview | null>(null);
  const [sector, setSector] = useState<ImportModule>(proposedImportModule(module));
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<MemberImportResult | null>(null);
  const run = useMutation({
    mutationFn: async () =>
      api<MemberImportResult>(importPath!, {
        method: 'POST',
        body: {
          fileName: file!.name,
          contentBase64: await fileToBase64(file!),
          module: sector,
        },
      }),
    onSuccess: async (r) => {
      setResult(r);
      setPreview(null);
      setConfirming(false);
      await queryClient.invalidateQueries({ queryKey: ['imported-companies'] });
    },
  });
  const check = useMutation({
    mutationFn: async () =>
      api<MemberImportPreview>(previewPath, {
        method: 'POST',
        body: { fileName: file!.name, contentBase64: await fileToBase64(file!) },
      }),
    onSuccess: setPreview,
  });
  const template = useMutation({
    mutationFn: () => api<{ fileName: string; csv: string }>(templatePath),
    onSuccess: (t) => saveBlob(new Blob([t.csv], { type: 'text/csv;charset=utf-8' }), t.fileName),
  });
  const counts = preview?.counts;
  const labels = preview?.kind === 'caa' ? CAA_IMPORT_STATUS_LABELS : MEMBER_IMPORT_STATUS_LABELS;

  return (
    <section className="card form" aria-labelledby="member-import-title">
      <h2 id="member-import-title">
        {caa ? 'Importa le aziende assistite da file' : 'Importa le imprese aderenti da file'}
      </h2>
      <p className="muted">
        Compila il modello (CSV, si apre con Excel) oppure un file Excel con le stesse colonne:
        ragione sociale, partita IVA, codice fiscale, comune, settore ed email del referente.{' '}
        {importPath
          ? 'Prima vedi cosa succede a ogni riga, poi importi.'
          : 'Qui vedi solo cosa succederebbe a ogni riga: non viene importato né inviato nulla.'}{' '}
        {caa
          ? 'La delega al CAA la concede solo l’azienda, scegliendo cosa permettere.'
          : 'L’adesione partirà solo quando l’impresa la conferma e non darà accesso ai suoi dati.'}
      </p>
      <button type="button" className="secondary" onClick={() => template.mutate()}>
        Scarica il modello
      </button>
      {template.isError && (
        <p className="error" role="alert">
          {describeError(template.error)}
        </p>
      )}
      <label htmlFor="member-import-file">File (.csv o .xlsx)</label>
      <input
        id="member-import-file"
        type="file"
        accept=".csv,.xlsx"
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null);
          setPreview(null);
          setResult(null);
          setConfirming(false);
          check.reset();
          run.reset();
        }}
      />
      <button type="button" disabled={!file || check.isPending} onClick={() => check.mutate()}>
        Controlla il file
      </button>
      {check.isError && (
        <p className="error" role="alert">
          {describeError(check.error)}
        </p>
      )}
      {preview && counts && (
        <>
          <p role="status">
            Da invitare: {counts.INVITE}
            {platform && preview.newCompanies !== undefined
              ? ` (di cui ${preview.newCompanies} da creare)`
              : ''}{' '}
            · {preview.kind === 'caa' ? 'con delega già attiva' : 'già aderenti'}: {counts.MEMBER}
            {preview.kind === 'caa' ? '' : ` · già invitate: ${counts.PENDING}`} · ripetute nel
            file: {counts.REPEATED} · da verificare: {counts.CHECK} · da correggere: {counts.ERROR}
          </p>
          <table
            className="list cards"
            aria-label={
              preview.kind === 'caa'
                ? "Anteprima dell'import delle aziende assistite"
                : "Anteprima dell'import delle imprese aderenti"
            }
          >
            <thead>
              <tr>
                <th scope="col">Riga</th>
                <th scope="col">Impresa</th>
                <th scope="col">Partita IVA</th>
                <th scope="col">Esito</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((r) => (
                <tr key={r.line}>
                  <td data-label="Riga">{r.line}</td>
                  <td data-label="Impresa">{r.name ?? '—'}</td>
                  <td data-label="Partita IVA">{r.vatNumber ?? '—'}</td>
                  <td data-label="Esito">
                    {labels[r.status]}
                    {platform && r.status === 'INVITE' && r.existing !== undefined
                      ? r.existing
                        ? ' (già sulla piattaforma)'
                        : ' (nuova impresa)'
                      : ''}
                    {r.errors.length > 0 &&
                      `: ${r.errors.map((e) => e.replace(/\.$/, '')).join('; ')}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {importPath && counts.INVITE > 0 && (
            <>
              <label htmlFor="member-import-sector">Settore delle aziende nuove</label>
              <select
                id="member-import-sector"
                value={sector}
                onChange={(e) => setSector(e.target.value as ImportModule)}
              >
                {(Object.keys(IMPORT_MODULE_LABELS) as ImportModule[]).map((m) => (
                  <option key={m} value={m}>
                    {IMPORT_MODULE_LABELS[m]}
                  </option>
                ))}
              </select>
              <p className="muted">
                Le aziende non ancora su SinfonIA vengono registrate con questo settore, senza
                funzioni attive: le accendi poi da «Moduli delle aziende». Il referente riceve un
                invito email come primo amministratore; gli inviti partono a scaglioni. Le aziende
                già presenti non vengono modificate.
              </p>
              {!confirming ? (
                <button type="button" onClick={() => setConfirming(true)}>
                  Importa {counts.INVITE} {counts.INVITE === 1 ? 'azienda' : 'aziende'}
                </button>
              ) : (
                <div role="alertdialog" aria-labelledby="member-import-confirm">
                  <p id="member-import-confirm">
                    {caa
                      ? `Confermi l'import di ${counts.INVITE} ${counts.INVITE === 1 ? 'azienda' : 'aziende'} e l'invito alla delega?`
                      : `Confermi l'import di ${counts.INVITE} ${counts.INVITE === 1 ? 'impresa' : 'imprese'} e l'invito di adesione?`}{' '}
                    Le righe da correggere, da verificare o già presenti restano fuori.
                  </p>
                  <button type="button" disabled={run.isPending} onClick={() => run.mutate()}>
                    Sì, importa
                  </button>{' '}
                  <button
                    type="button"
                    className="secondary"
                    disabled={run.isPending}
                    onClick={() => setConfirming(false)}
                  >
                    Annulla
                  </button>
                </div>
              )}
            </>
          )}
          {run.isError && (
            <p className="error" role="alert">
              {describeError(run.error)}
            </p>
          )}
        </>
      )}
      {result && (
        <p role="status">
          Import fatto: {result.invited}{' '}
          {result.invited === 1 ? 'azienda invitata' : 'aziende invitate'}{' '}
          {caa ? 'alla delega' : 'ad aderire'}. Lo stato di ogni invito è nell&apos;elenco qui sotto
          {result.skipped > 0
            ? ` · ${result.skipped} cambiate nel frattempo e lasciate fuori: ricontrolla il file`
            : ''}
          .
        </p>
      )}
    </section>
  );
}

/**
 * Fase IMP-3: the companies imported, with the state of each invitation, as a CSV file too; the
 * invitation sent again when it expired or could not leave, or withdrawn while the company has
 * not answered. It never says which companies were already on SinfonIA.
 */
export function ImportedCompaniesCard({ caa = false }: { caa?: boolean }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [withdrawing, setWithdrawing] = useState<ImportedCompany | null>(null);
  const list = useQuery({
    queryKey: ['imported-companies'],
    queryFn: () => api<ImportedCompanies>('/network/members/imported'),
  });
  const act = useMutation({
    mutationFn: ({ orgId, action }: { orgId: string; action: 'resend' | 'withdraw' }) =>
      api<ImportedCompany>(`/network/members/imported/${orgId}/${action}`, { method: 'POST' }),
    onSuccess: async () => {
      setWithdrawing(null);
      await queryClient.invalidateQueries({ queryKey: ['imported-companies'] });
    },
  });
  const labels = caa ? CAA_IMPORTED_STATUS_LABELS : IMPORTED_STATUS_LABELS;
  const companies = list.data?.companies ?? [];
  const count = (status: ImportedCompany['status']) =>
    companies.filter((c) => c.status === status).length;

  return (
    <section className="card" aria-labelledby="imported-title">
      <h2 id="imported-title">{caa ? 'Aziende importate' : 'Imprese importate'}</h2>
      {list.isPending && <p className="muted">Caricamento…</p>}
      {list.isError && (
        <p className="error" role="alert">
          {describeError(list.error)}
        </p>
      )}
      {list.isSuccess && companies.length === 0 && (
        <p className="muted">Nessuna azienda importata finora.</p>
      )}
      {companies.length > 0 && (
        <>
          <p role="status">
            {caa ? 'Delega attiva' : 'Confermate'}: {count('CONFIRMED')} · in attesa:{' '}
            {count('PENDING') + count('QUEUED')} · inviti scaduti: {count('EXPIRED')} · email non
            partite: {count('EMAIL_FAILED')}
            {caa ? '' : ` · rifiutate: ${count('REFUSED')}`} · ritirate: {count('WITHDRAWN')}
          </p>
          <button
            type="button"
            className="secondary"
            onClick={() =>
              saveBlob(
                new Blob([importedCompaniesCsv(list.data!)], { type: 'text/csv;charset=utf-8' }),
                caa ? 'aziende-importate.csv' : 'imprese-importate.csv',
              )
            }
          >
            Scarica l&apos;elenco (CSV)
          </button>
          {act.isError && (
            <p className="error" role="alert">
              {describeError(act.error)}
            </p>
          )}
          {withdrawing && (
            <div role="alertdialog" aria-labelledby="withdraw-confirm">
              <p id="withdraw-confirm">
                Ritiri l&apos;invito a {withdrawing.name}? Se nessuno è ancora entrato
                nell&apos;azienda, l&apos;azienda registrata dall&apos;import viene sospesa e
                l&apos;invito email annullato.
              </p>
              <button
                type="button"
                disabled={act.isPending}
                onClick={() => act.mutate({ orgId: withdrawing.orgId, action: 'withdraw' })}
              >
                Sì, ritira
              </button>{' '}
              <button
                type="button"
                className="secondary"
                disabled={act.isPending}
                onClick={() => setWithdrawing(null)}
              >
                Annulla
              </button>
            </div>
          )}
          <div className="mt-2 w-full overflow-x-auto" data-slot="table-container">
            <table className="list cards" aria-label="Aziende importate e stato degli inviti">
              <thead>
                <tr>
                  <th scope="col">Azienda</th>
                  <th scope="col">Partita IVA</th>
                  <th scope="col">Stato</th>
                  <th scope="col">Importata il</th>
                  <th scope="col">
                    <span className="sr-only">Azioni</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {companies.map((c) => (
                  <tr key={c.orgId}>
                    <td data-label="Azienda">{c.name}</td>
                    <td data-label="Partita IVA">{c.vatNumber ?? '—'}</td>
                    <td data-label="Stato">{labels[c.status]}</td>
                    <td data-label="Importata il">
                      {new Date(c.importedAt).toLocaleDateString('it-IT', {
                        timeZone: 'Europe/Rome',
                      })}
                    </td>
                    <td data-label="Azioni">
                      {c.canResend && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={act.isPending}
                          aria-label={`Rinvia l'invito a ${c.name}`}
                          onClick={() => act.mutate({ orgId: c.orgId, action: 'resend' })}
                        >
                          Rinvia
                        </button>
                      )}{' '}
                      {c.canWithdraw && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={act.isPending}
                          aria-label={`Ritira l'invito a ${c.name}`}
                          onClick={() => setWithdrawing(c)}
                        >
                          Ritira
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
