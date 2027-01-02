import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { italianDate } from '../api/land';
import { saveBlob, todayInRome } from '../api/sector';
import {
  campaignOf,
  decimalText,
  HARVEST_ORIGIN_LABELS,
  kgText,
  litersText,
  WINE_EXPORT_KIND_LABELS,
  type WineExport,
  type WineFileCheck,
  type WineHarvest,
  type Winery,
  type WineStock,
} from '../api/winery';
import { useSession } from '../session/session';

import { Problem, useWineryScope } from './winery-scope';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7D-3a (AGR-04): what leaves the cellar register. The register of a period (at most 366
 * days, a whole campaign included) as CSV or PDF, the stock at a date, the harvest summary of a
 * campaign. Every file keeps its SHA-256 in SinfonIA: «Verifica un file» says whether a file is one
 * of them, unchanged. Nothing is sent to the SIAN.
 */

type Format = 'csv' | 'pdf';
const FORMATS: Array<{ id: Format; label: string }> = [
  { id: 'pdf', label: 'PDF' },
  { id: 'csv', label: 'CSV' },
];

const when = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });

/** The campaigns that can be chosen: the current one and the five before. */
function campaigns(today: string): number[] {
  const current = campaignOf(today);
  return Array.from({ length: 6 }, (_, i) => current - i);
}

const campaignLabel = (y: number) => `${y}/${y + 1}`;

export function ExportsTab({ winery }: { winery: Winery }) {
  const { base, canExport, delegatedFor } = useWineryScope();
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const today = todayInRome();
  const choices = campaigns(today);
  const [from, setFrom] = useState(winery.registerStartOn ?? `${choices[0]}-08-01`);
  const [to, setTo] = useState(today);
  const [registerFormat, setRegisterFormat] = useState<Format>('pdf');
  const [on, setOn] = useState(today);
  const [campaign, setCampaign] = useState(choices[0]);
  const [file, setFile] = useState<File | null>(null);
  const path = `${base}/wineries/${winery.id}`;
  const listKey = ['winery', base, 'exports'];

  const stock = useQuery({
    queryKey: ['winery', base, 'stock', winery.id, on],
    queryFn: () => api<WineStock>(`${path}/stock?on=${on}`),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(on),
    retry: false,
  });
  const harvest = useQuery({
    queryKey: ['winery', base, 'harvest', winery.id, campaign],
    queryFn: () => api<WineHarvest>(`${path}/harvest?campaign=${campaign}`),
    retry: false,
  });
  const list = useQuery({
    queryKey: listKey,
    queryFn: () => api<WineExport[]>(`${base}/exports`),
    retry: false,
  });
  const fetchFile = useMutation({
    mutationFn: (url: string) => download(url),
    onSuccess: async ({ blob, fileName }) => {
      saveBlob(blob, fileName);
      await queryClient.invalidateQueries({ queryKey: listKey });
    },
  });
  const verify = useMutation({
    mutationFn: (chosen: File) => {
      const form = new FormData();
      form.append('file', chosen);
      return api<WineFileCheck>(`${base}/exports/verify`, { method: 'POST', form });
    },
  });
  const get = (url: string) => fetchFile.mutate(url);
  const busy = !canExport || fetchFile.isPending;

  const formatPicker = (value: Format, set: (f: Format) => void, label: string) => (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value as Format)}>
        {FORMATS.map((f) => (
          <option key={f.id} value={f.id}>
            {f.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <section aria-label="Export">
      <h2>Export</h2>
      <p className="muted">
        File che restano in SinfonIA con la loro impronta SHA-256. Preparano i dati da riportare nei
        registri telematici (SIAN): non li inviano e non li sostituiscono. Conformità non
        verificata.
      </p>
      {!canExport && (
        <p className="notice" role="note">
          {delegatedFor
            ? 'La delega permette di leggere, non di scaricare: per i file serve l’operazione «Esportare».'
            : 'Il tuo ruolo permette di leggere, non di esportare: i file li scarica chi ha il permesso «Esportare».'}
        </p>
      )}

      <h3>Registro di cantina</h3>
      <p className="muted">
        Una riga per movimento, con i saldi di inizio e di fine periodo nel PDF. Le operazioni
        annullate restano, con il motivo. Al massimo 366 giorni: una campagna intera ci sta anche
        quando comprende il 29 febbraio.
      </p>
      <div className="actions">
        <label>
          Dal
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          Al
          <input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label>
          Campagna intera
          <select
            value=""
            onChange={(e) => {
              const y = Number(e.target.value);
              if (!y) return;
              setFrom(`${y}-08-01`);
              const end = `${y + 1}-07-31`;
              setTo(end < today ? end : today);
            }}
          >
            <option value="">Scegli…</option>
            {choices.map((y) => (
              <option key={y} value={y}>
                {campaignLabel(y)}
              </option>
            ))}
          </select>
        </label>
        {formatPicker(registerFormat, setRegisterFormat, 'Formato')}
        <button
          type="button"
          disabled={busy || !from || !to}
          onClick={() =>
            get(
              `${path}/register/export?${new URLSearchParams({ from, to, format: registerFormat }).toString()}`,
            )
          }
        >
          Scarica il registro
        </button>
      </div>

      <h3>Fascicolo della cantina</h3>
      <p className="muted">
        Per lo stesso periodo del registro: uno ZIP con un PDF (cantina, vasi, prodotti, giacenza
        iniziale, saldi, registro, riepilogo della vendemmia, lotti HACCP degli imbottigliamenti) e
        i documenti dell’archivio citati nelle operazioni, con l’impronta SHA-256 di ogni file. I
        documenti riservati sono contati ma non inclusi.
        {delegatedFor &&
          ' Con la delega, i documenti ci sono solo se la delega comprende l’archivio.'}
      </p>
      <div className="actions">
        <button
          type="button"
          disabled={busy || !from || !to}
          onClick={() => get(`${path}/dossier?${new URLSearchParams({ from, to }).toString()}`)}
        >
          Scarica il fascicolo (ZIP)
        </button>
      </div>

      <h3>Giacenza a una data</h3>
      <div className="actions">
        <label>
          Al giorno
          <input type="date" value={on} max={today} onChange={(e) => setOn(e.target.value)} />
        </label>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => get(`${path}/stock/export?on=${on}&format=pdf`)}
        >
          Scarica in PDF
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => get(`${path}/stock/export?on=${on}&format=csv`)}
        >
          Scarica in CSV
        </button>
      </div>
      {stock.isError && <Problem error={stock.error} />}
      {stock.data && <StockTable view={stock.data} />}

      <h3>Riepilogo della vendemmia</h3>
      <p className="muted">
        Riepilogo interno: non è la dichiarazione di vendemmia né quella di produzione. Le
        operazioni annullate non contano.
      </p>
      <div className="actions">
        <label>
          Campagna
          <select value={campaign} onChange={(e) => setCampaign(Number(e.target.value))}>
            {choices.map((y) => (
              <option key={y} value={y}>
                {campaignLabel(y)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => get(`${path}/harvest/export?campaign=${campaign}&format=pdf`)}
        >
          Scarica in PDF
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => get(`${path}/harvest/export?campaign=${campaign}&format=csv`)}
        >
          Scarica in CSV
        </button>
      </div>
      {harvest.isError && <Problem error={harvest.error} />}
      {harvest.data && <HarvestTables view={harvest.data} />}

      {fetchFile.isPending && <p role="status">Preparo il file…</p>}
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
              {when(x.createdAt)} · {WINE_EXPORT_KIND_LABELS[x.kind]}
              {x.by ? ` · ${x.by}` : ''} · {x.fileName}
              <br />
              <code className="muted">SHA-256 {x.sha256}</code>
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        <label htmlFor="winery-check-file">Verifica un file</label>
        <input
          id="winery-check-file"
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
            : 'Non è uno dei file della cantina scaricati da SinfonIA, oppure è stato modificato.'}
        </p>
      )}
    </section>
  );
}

function StockTable({ view }: { view: WineStock }) {
  const vessels = view.vessels.filter((v) => !v.retired || Number(v.liters) !== 0);
  return (
    <>
      {view.beforeStart && (
        <p className="muted">
          {view.winery.registerStartOn
            ? `Il registro comincia il ${italianDate(view.winery.registerStartOn)}: a questa data non c’è ancora nulla.`
            : 'La cantina non ha ancora la data di inizio del registro.'}
        </p>
      )}
      <table className="list">
        <caption>Giacenza al {italianDate(view.on)}, a fine giornata</caption>
        <thead>
          <tr>
            <th>Dove</th>
            <th>Prodotto</th>
            <th>Quantità</th>
          </tr>
        </thead>
        <tbody>
          {vessels.map((v) => (
            <tr key={v.vesselId}>
              <td>
                Vaso {v.code} ({litersText(v.capacityLiters)})
              </td>
              <td>{v.productName ?? 'vuoto'}</td>
              <td>{litersText(v.liters)}</td>
            </tr>
          ))}
          {view.packaged.map((p) => (
            <tr key={`pk-${p.productName}`}>
              <td>Confezionato</td>
              <td>{p.productName}</td>
              <td>{litersText(p.liters)}</td>
            </tr>
          ))}
          {view.grapes.map((g) => (
            <tr key={`gr-${g.productName}`}>
              <td>Uve in carico</td>
              <td>{g.productName}</td>
              <td>{kgText(g.kg)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function HarvestTables({ view }: { view: WineHarvest }) {
  if (view.grapes.length === 0 && view.vinifications.length === 0) {
    return (
      <p className="muted">
        Nessuna entrata di uve e nessuna vinificazione dal {italianDate(view.from)} al{' '}
        {italianDate(view.to)}.
      </p>
    );
  }
  return (
    <>
      <p>
        Uve entrate: {kgText(view.grapesKg)} · lavorate: {kgText(view.totals.kg)} · ottenuti:{' '}
        {litersText(view.totals.liters)}
        {view.totals.yieldPerQuintal &&
          ` · resa media ${decimalText(view.totals.yieldPerQuintal)} L/q`}
      </p>
      <table className="list">
        <caption>Uve entrate per provenienza</caption>
        <thead>
          <tr>
            <th>Provenienza</th>
            <th>Uve</th>
            <th>Chili</th>
            <th>Entrate</th>
          </tr>
        </thead>
        <tbody>
          {view.grapes.map((g) => (
            <tr key={`${g.kind}-${g.origin}-${g.productName}`}>
              <td>
                {HARVEST_ORIGIN_LABELS[g.kind]}: {g.origin}
              </td>
              <td>{g.productName}</td>
              <td>{kgText(g.kg)}</td>
              <td>{g.operations}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="list">
        <caption>Vinificazioni per prodotto ottenuto</caption>
        <thead>
          <tr>
            <th>Prodotto</th>
            <th>Chili di uve</th>
            <th>Litri</th>
            <th>Resa</th>
            <th>Oltre la soglia</th>
          </tr>
        </thead>
        <tbody>
          {view.vinifications.map((v) => (
            <tr key={v.productName}>
              <td>{v.productName}</td>
              <td>{kgText(v.kg)}</td>
              <td>{litersText(v.liters)}</td>
              <td>
                {decimalText(v.yieldPerQuintal)} L/q
                {v.threshold && ` (soglia scritta ${decimalText(v.threshold)} L/q)`}
              </td>
              <td>
                {v.overThreshold} su {v.operations}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
