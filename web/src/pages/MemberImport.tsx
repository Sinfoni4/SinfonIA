import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { describeError } from '../api/client';
import { fileToBase64 } from '../api/land';
import {
  CAA_IMPORT_STATUS_LABELS,
  MEMBER_IMPORT_STATUS_LABELS,
  type MemberImportPreview,
} from '../api/network';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

/**
 * Fase IMP-1: the member companies of an association from a file, for the association («Import
 * aziende») and for the console (`platform`). This phase shows the preview only: nothing is
 * imported yet. The console also sees which companies are already on the platform. Fase IMP-CAA:
 * a CAA (`caa`) prepares the companies to invite to a delegation.
 */
export function MemberImportCard({
  templatePath,
  previewPath,
  platform = false,
  caa = false,
}: {
  templatePath: string;
  previewPath: string;
  platform?: boolean;
  caa?: boolean;
}) {
  const { api } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<MemberImportPreview | null>(null);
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
        ragione sociale, partita IVA, codice fiscale, comune, settore ed email del referente. Per
        ora vedi solo cosa succederebbe a ogni riga: non viene importato né inviato nulla.{' '}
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
          check.reset();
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
          <p className="muted">L&apos;import vero e gli inviti arriveranno nella prossima fase.</p>
        </>
      )}
    </section>
  );
}
