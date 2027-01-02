import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { saveBlob } from '../api/sector';
import {
  describeWasteError,
  WASTE_EXPORT_KIND_LABELS,
  type WasteExport,
  type WasteFileCheck,
  type WasteOverview,
  type WasteSummary,
} from '../api/waste';
import { useSession } from '../session/session';

import { useWasteScope } from './waste-scope';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7B-3 (AGR-09): what leaves SinfonIA about waste. The register of a year (a site or all) as
 * CSV, Excel or PDF; the yearly summary by EER code, a help for whoever fills in the MUD; the
 * dossier of the year (a ZIP with a PDF and the documents cited). Every file keeps its SHA-256 in
 * SinfonIA: «Verifica un file» says whether a file is one of them, unchanged.
 */

type Format = 'csv' | 'xlsx' | 'pdf';
const FORMATS: Array<{ id: Format; label: string }> = [
  { id: 'csv', label: 'CSV' },
  { id: 'xlsx', label: 'Excel' },
  { id: 'pdf', label: 'PDF' },
];

const when = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeWasteError(error)}
    </p>
  );
}

/** The years that can be chosen: from this one back to five years ago. */
function yearsUpToNow(): number[] {
  const now = new Date().getFullYear();
  return Array.from({ length: 6 }, (_, i) => now - i);
}

export function WasteExportsTab({ data }: { data: WasteOverview }) {
  const { base, canExport, delegatedFor } = useWasteScope();
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const years = yearsUpToNow();
  // In the first months the year to close is the one before.
  const [year, setYear] = useState(new Date().getMonth() < 6 ? years[1] : years[0]);
  const [siteId, setSiteId] = useState('');
  const [format, setFormat] = useState<Format>('csv');
  const [file, setFile] = useState<File | null>(null);
  const listKey = ['waste', base, 'exports'];

  const summary = useQuery({
    queryKey: ['waste', base, 'summary', year],
    queryFn: () => api<WasteSummary>(`${base}/summary?year=${year}`),
    retry: false,
  });
  const list = useQuery({
    queryKey: listKey,
    queryFn: () => api<WasteExport[]>(`${base}/exports`),
    retry: false,
  });
  const fetchFile = useMutation({
    mutationFn: (path: string) => download(path),
    onSuccess: async ({ blob, fileName }) => {
      saveBlob(blob, fileName);
      await queryClient.invalidateQueries({ queryKey: listKey });
    },
  });
  const verify = useMutation({
    mutationFn: (chosen: File) => {
      const form = new FormData();
      form.append('file', chosen);
      return api<WasteFileCheck>(`${base}/exports/verify`, { method: 'POST', form });
    },
  });
  const sites = data.sites.filter((s) => !s.archivedAt);
  const query = (extra: Record<string, string>) =>
    new URLSearchParams({ year: String(year), ...extra }).toString();

  return (
    <section aria-label="Export e fascicolo">
      <h2>Export e fascicolo</h2>
      {!canExport && (
        <p className="notice" role="note">
          {delegatedFor
            ? 'La delega permette di leggere, non di scaricare: per gli export e il fascicolo serve l’operazione «Esportare».'
            : 'Il tuo ruolo permette di leggere, non di esportare: i file li scarica chi ha il permesso «Esportare».'}
        </p>
      )}
      <div className="actions">
        <label>
          Anno
          <select value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
      </div>

      <h3>Registro di carico e scarico</h3>
      <p className="muted">
        Tutte le righe dell’anno con il loro numero; quelle annullate restano, con il motivo. È un
        estratto di SinfonIA: non sostituisce il registro vidimato o il RENTRI.
      </p>
      <div className="actions">
        <label>
          Sede
          <select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            <option value="">Tutte le sedi</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Formato
          <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
            {FORMATS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={!canExport || fetchFile.isPending}
          onClick={() =>
            fetchFile.mutate(
              `${base}/register/export?${query({ format, ...(siteId ? { siteId } : {}) })}`,
            )
          }
        >
          Scarica il registro
        </button>
      </div>

      <h3>Riepilogo {year} per il MUD</h3>
      {summary.isError && <Problem error={summary.error} />}
      {summary.data && (
        <>
          {summary.data.notes.map((n) => (
            <p key={n} className="muted">
              {n}
            </p>
          ))}
          {summary.data.lines.length === 0 ? (
            <p className="muted">Nessun movimento nel {year}.</p>
          ) : (
            <div>
              <table className="list">
                <caption className="visually-hidden">Riepilogo per codice EER</caption>
                <thead>
                  <tr>
                    <th>Codice EER</th>
                    <th>Rifiuto</th>
                    <th>Al 1° gennaio</th>
                    <th>Prodotto</th>
                    <th>Con FIR</th>
                    <th>Con conferimenti</th>
                    <th>Altri scarichi</th>
                    <th>Al 31 dicembre</th>
                    <th>Destinatari</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.data.lines.map((l) => (
                    <tr key={`${l.eerCode}-${l.unit}`}>
                      <td>
                        {l.eerCode}
                        {l.hazardous && ' (pericoloso)'}
                      </td>
                      <td>{l.description}</td>
                      <td>
                        {l.stockAtStart} {l.unitLabel}
                      </td>
                      <td>
                        {l.produced} {l.unitLabel}
                      </td>
                      <td>
                        {l.withForms} {l.unitLabel}
                      </td>
                      <td>
                        {l.withDeliveries} {l.unitLabel}
                      </td>
                      <td>
                        {l.otherUnloads} {l.unitLabel}
                      </td>
                      <td>
                        {l.stockAtEnd} {l.unitLabel}
                      </td>
                      <td>
                        {l.destinations
                          .map(
                            (d) =>
                              `${d.name}${d.operation ? ` (${d.operation})` : ''}: ${d.quantity} ${l.unitLabel}`,
                          )
                          .join('; ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={!canExport || fetchFile.isPending}
              onClick={() => fetchFile.mutate(`${base}/summary/export?${query({ format })}`)}
            >
              Scarica il riepilogo ({FORMATS.find((f) => f.id === format)?.label})
            </button>
          </div>
        </>
      )}

      <h3>Fascicolo {year}</h3>
      <p className="muted">
        Uno ZIP con un PDF (iscrizione, regime delle sedi, tipologie, trasportatori e impianti,
        registro, FIR, conferimenti, riepilogo) e i documenti citati, con l’impronta SHA-256 di ogni
        file.
        {delegatedFor &&
          ' Con la delega, i documenti ci sono solo se la delega comprende l’archivio.'}
      </p>
      <div className="actions">
        <button
          type="button"
          disabled={!canExport || fetchFile.isPending}
          onClick={() => fetchFile.mutate(`${base}/dossier?${query({})}`)}
        >
          {fetchFile.isPending ? 'Preparo il file…' : 'Scarica il fascicolo (ZIP)'}
        </button>
      </div>
      {fetchFile.isError && <Problem error={fetchFile.error} />}

      <h3>File scaricati</h3>
      {list.isError && <Problem error={list.error} />}
      {list.data && list.data.length === 0 && (
        <p className="muted">Nessun file scaricato ancora.</p>
      )}
      {list.data && list.data.length > 0 && (
        <ul className="plain" aria-label="File scaricati">
          {list.data.map((x) => (
            <li key={x.id}>
              {when(x.createdAt)} · {WASTE_EXPORT_KIND_LABELS[x.kind]}
              {x.year ? ` ${x.year}` : ''}
              {x.by ? ` · ${x.by}` : ''} · {x.fileName}
              <br />
              <code className="muted">SHA-256 {x.sha256}</code>
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        <label htmlFor="waste-check-file">Verifica un file</label>
        <input
          id="waste-check-file"
          type="file"
          onChange={(ev) => {
            setFile(ev.target.files?.[0] ?? null);
            verify.reset();
          }}
        />
        <button
          type="button"
          className="secondary"
          disabled={!file || (delegatedFor !== null && !canExport) || verify.isPending}
          onClick={() => file && verify.mutate(file)}
        >
          Verifica
        </button>
      </div>
      {verify.isError && <Problem error={verify.error} />}
      {verify.data && (
        <p role="status">
          {verify.data.match
            ? `È il file «${verify.data.match.fileName}» del ${when(verify.data.match.createdAt)}, senza modifiche.`
            : 'Non è uno dei file dei rifiuti scaricati da SinfonIA, oppure è stato modificato.'}
        </p>
      )}
    </section>
  );
}
