import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import { describeError, type Me, allowsAll } from '../api/client';
import { fileToBase64, italianDate } from '../api/land';
import {
  authorizationText,
  EMPTY_PRODUCT,
  PRODUCT_IMPORT_STATUS,
  PRODUCT_KIND_LABELS,
  productBody,
  productForm,
  verificationText,
  type OfficialImportPreview,
  type Product,
  type ProductDetail,
  type ProductForm,
  type ProductImportPreview,
  type ProductKind,
  type ProductPage,
} from '../api/products';
import { saveBlob } from '../api/sector';
import { LabelInUse } from '../components/LabelInUse';
import { LabelReader } from '../components/LabelReader';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

const KINDS = Object.keys(PRODUCT_KIND_LABELS) as ProductKind[];

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeError(error)}
    </p>
  );
}

const NO_INFERENCE =
  'SinfonIA non indica colture autorizzate, dosi o intervalli di sicurezza: mostra i dati del prodotto e le versioni della sua etichetta, con la fonte. Fa fede l’etichetta in vigore.';

// --- shared parts --------------------------------------------------------------------------------

function ProductFields({
  form,
  setForm,
  idPrefix,
}: {
  form: ProductForm;
  setForm: (f: ProductForm) => void;
  idPrefix: string;
}) {
  const set = (key: keyof ProductForm, value: string) => setForm({ ...form, [key]: value });
  const field = (key: keyof ProductForm, label: string, max: number) => (
    <>
      <label htmlFor={`${idPrefix}-${key}`}>{label}</label>
      <input
        id={`${idPrefix}-${key}`}
        maxLength={max}
        value={form[key]}
        onChange={(e) => set(key, e.target.value)}
      />
    </>
  );
  return (
    <>
      {field('name', 'Nome commerciale', 160)}
      <label htmlFor={`${idPrefix}-kind`}>Tipo</label>
      <select
        id={`${idPrefix}-kind`}
        value={form.kind}
        onChange={(e) => set('kind', e.target.value)}
      >
        {KINDS.map((k) => (
          <option key={k} value={k}>
            {PRODUCT_KIND_LABELS[k]}
          </option>
        ))}
      </select>
      {field('registrationNumber', 'Numero di registrazione (facoltativo)', 40)}
      {field('holder', 'Titolare (facoltativo)', 160)}
      {field('formulation', 'Formulazione (facoltativa)', 80)}
      {field('activeSubstances', 'Sostanze attive (facoltative)', 500)}
      {field('source', 'Fonte dei dati (facoltativa)', 300)}
    </>
  );
}

function ProductTable({
  label,
  rows,
  onOpen,
  selectable,
  selected,
  onSelect,
}: {
  label: string;
  rows: Product[];
  onOpen: (id: string) => void;
  selectable?: boolean;
  selected?: Set<string>;
  onSelect?: (id: string, on: boolean) => void;
}) {
  return (
    <table className="list cards" aria-label={label}>
      <thead>
        <tr>
          {selectable && <th>Scegli</th>}
          <th>Prodotto</th>
          <th>Tipo</th>
          <th>Sostanze attive</th>
          <th>Etichetta</th>
          <th>Stato</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.id}>
            {selectable && (
              <td data-label="Scegli">
                <input
                  type="checkbox"
                  aria-label={`Scegli ${p.name}`}
                  disabled={p.verification === 'VERIFIED'}
                  checked={selected?.has(p.id) ?? false}
                  onChange={(e) => onSelect?.(p.id, e.target.checked)}
                />
              </td>
            )}
            <td data-label="Prodotto">
              <button type="button" className="link" onClick={() => onOpen(p.id)}>
                {p.name}
              </button>
              {p.registrationNumber && (
                <span className="muted"> · reg. {p.registrationNumber}</span>
              )}
            </td>
            <td data-label="Tipo">{PRODUCT_KIND_LABELS[p.kind]}</td>
            <td data-label="Sostanze attive">{p.activeSubstances ?? '—'}</td>
            <td data-label="Etichetta">
              {p.label
                ? `versione ${p.label.version}${p.label.validFrom ? ` dal ${italianDate(p.label.validFrom)}` : ''}`
                : 'nessuna'}
            </td>
            <td data-label="Stato">
              {verificationText(p)}
              {p.authorization?.problem && (
                <span className="error"> · {p.authorization.problem}</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A product with all its label versions; who may changes it and adds a label. */
function ProductCard({
  path,
  editable,
  onClose,
  onChanged,
}: {
  path: string;
  editable: boolean;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const { api } = useSession();
  const detail = useQuery({ queryKey: ['product', path], queryFn: () => api<ProductDetail>(path) });
  const [editing, setEditing] = useState<ProductForm | null>(null);
  const [label, setLabel] = useState({ validFrom: '', source: '', notes: '' });
  const [archiving, setArchiving] = useState(false);
  const refresh = async () => {
    await detail.refetch();
    await onChanged();
  };
  const save = useMutation({
    mutationFn: () => api(path, { method: 'PATCH', body: productBody(editing!) }),
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
  });
  const addLabel = useMutation({
    mutationFn: () =>
      api(`${path}/labels`, {
        method: 'POST',
        body: {
          validFrom: label.validFrom || null,
          source: label.source,
          notes: label.notes.trim() || null,
        },
      }),
    onSuccess: async () => {
      setLabel({ validFrom: '', source: '', notes: '' });
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: () => api(`${path}/archive`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      await onChanged();
      onClose();
    },
  });
  const p = detail.data;
  return (
    <section className="card" aria-labelledby="product-card-title">
      {detail.isError && <Problem error={detail.error} />}
      {p && (
        <>
          <h2 id="product-card-title">{p.name}</h2>
          <ul className="plain" aria-label={`Dati di ${p.name}`}>
            <li>Tipo: {PRODUCT_KIND_LABELS[p.kind]}</li>
            <li>Numero di registrazione: {p.registrationNumber ?? '—'}</li>
            <li>Titolare: {p.holder ?? '—'}</li>
            <li>Formulazione: {p.formulation ?? '—'}</li>
            <li>Sostanze attive: {p.activeSubstances ?? '—'}</li>
            <li>Fonte dei dati: {p.source ?? '—'}</li>
            <li>Stato: {verificationText(p)}</li>
            {p.authorization && (
              <li>Autorizzazione del Ministero: {authorizationText(p.authorization)}</li>
            )}
          </ul>
          <h3>Versioni dell&apos;etichetta</h3>
          {p.labels.length === 0 ? (
            <p className="muted">Nessuna versione registrata.</p>
          ) : (
            <ul className="plain" aria-label={`Etichette di ${p.name}`}>
              {p.labels.map((l) => (
                <li key={l.version}>
                  <strong>Versione {l.version}</strong>
                  {l.validFrom ? ` · valida dal ${italianDate(l.validFrom)}` : ''} · {l.source}
                  {l.notes && <span className="muted"> · {l.notes}</span>}
                </li>
              ))}
            </ul>
          )}
          <p className="muted">{NO_INFERENCE}</p>
          {editable && !p.archivedAt && (
            <>
              <form
                className="form"
                aria-labelledby="label-form-title"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  addLabel.mutate();
                }}
              >
                <h3 id="label-form-title">Nuova versione dell&apos;etichetta</h3>
                <label htmlFor="label-from">Valida dal (facoltativo)</label>
                <input
                  id="label-from"
                  type="date"
                  value={label.validFrom}
                  onChange={(e) => setLabel({ ...label, validFrom: e.target.value })}
                />
                <label htmlFor="label-source">Fonte (link o riferimento)</label>
                <input
                  id="label-source"
                  maxLength={300}
                  value={label.source}
                  onChange={(e) => setLabel({ ...label, source: e.target.value })}
                />
                <label htmlFor="label-notes">Note</label>
                <textarea
                  id="label-notes"
                  rows={2}
                  maxLength={1000}
                  value={label.notes}
                  onChange={(e) => setLabel({ ...label, notes: e.target.value })}
                />
                <span className="actions">
                  <button type="submit" disabled={!label.source.trim() || addLabel.isPending}>
                    Aggiungi la versione
                  </button>
                </span>
                {addLabel.isError && <Problem error={addLabel.error} />}
              </form>
              {editing ? (
                <form
                  className="form"
                  aria-labelledby="product-edit-title"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    save.mutate();
                  }}
                >
                  <h3 id="product-edit-title">Modifica il prodotto</h3>
                  <ProductFields form={editing} setForm={setEditing} idPrefix="edit" />
                  <span className="actions">
                    <button type="submit" disabled={!editing.name.trim() || save.isPending}>
                      Salva il prodotto
                    </button>
                    <button type="button" className="link" onClick={() => setEditing(null)}>
                      Annulla
                    </button>
                  </span>
                  {save.isError && <Problem error={save.error} />}
                </form>
              ) : (
                <span className="actions">
                  <button type="button" className="link" onClick={() => setEditing(productForm(p))}>
                    Modifica
                  </button>
                  {archiving ? (
                    <>
                      <button
                        type="button"
                        className="danger"
                        disabled={archive.isPending}
                        onClick={() => archive.mutate()}
                      >
                        Sì, archivia
                      </button>
                      <button type="button" className="link" onClick={() => setArchiving(false)}>
                        Annulla
                      </button>
                    </>
                  ) : (
                    <button type="button" className="link" onClick={() => setArchiving(true)}>
                      Archivia
                    </button>
                  )}
                </span>
              )}
              {archive.isError && <Problem error={archive.error} />}
            </>
          )}
        </>
      )}
      <p>
        <button type="button" className="link" onClick={onClose}>
          Chiudi
        </button>
      </p>
    </section>
  );
}

function NewProduct({
  path,
  title,
  onDone,
  onKnown,
}: {
  path: string;
  title: string;
  onDone: () => Promise<unknown>;
  /** SPE F8b: from a label too; a product already in the list is opened, not written again. */
  onKnown?: (id: string) => void;
}) {
  const { api } = useSession();
  const [form, setForm] = useState<ProductForm>(EMPTY_PRODUCT);
  const [readingId, setReadingId] = useState<string | null>(null);
  const [known, setKnown] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      api(path, {
        method: 'POST',
        body: { ...productBody(form), ...(readingId ? { perceptionDraftId: readingId } : {}) },
      }),
    onSuccess: async () => {
      setForm(EMPTY_PRODUCT);
      setReadingId(null);
      await onDone();
    },
  });
  return (
    <form
      className="card form"
      aria-labelledby="new-product-title"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <h2 id="new-product-title">{title}</h2>
      {known && (
        <p className="notice" role="status">
          «{known}» è già tra i prodotti: non serve aggiungerlo. Lo trovi aperto qui sopra.
        </p>
      )}
      {onKnown &&
        (readingId ? (
          <LabelInUse onRemove={() => setReadingId(null)} attached={false} />
        ) : (
          <LabelReader
            title="Aggiungi da etichetta"
            channel="web"
            doneLabel="Continua"
            onUse={(draft) => {
              const { product, registrationNumber, holder, activeSubstances } = draft.data;
              const id = product?.resolution?.ref;
              if (id) {
                setKnown(product?.value ?? '');
                onKnown(id);
                void api(`/v1/perception/drafts/${draft.id}/reject`, {
                  method: 'POST',
                  body: { reason: 'Il prodotto è già nel catalogo' },
                }).catch(() => undefined);
                return;
              }
              setKnown(null);
              setForm({
                ...EMPTY_PRODUCT,
                name: product?.value ?? '',
                registrationNumber: registrationNumber?.value ?? '',
                holder: holder?.value ?? '',
                activeSubstances: activeSubstances?.value ?? '',
                source: 'Etichetta del prodotto',
              });
              setReadingId(draft.id);
            }}
          />
        ))}
      <ProductFields form={form} setForm={setForm} idPrefix="new" />
      <span className="actions">
        <button type="submit" disabled={!form.name.trim() || create.isPending}>
          Aggiungi il prodotto
        </button>
      </span>
      {create.isError && <Problem error={create.error} />}
    </form>
  );
}

// --- a company -----------------------------------------------------------------------------------

/** Fase 4A-1: the products of the field book of a company. */
export function ProductsPage({ me }: { me: Me }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const canManage = allowsAll(me, 'field_book.manage');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<'' | ProductKind>('');
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const qs = new URLSearchParams({
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(kind ? { kind } : {}),
    ...(all ? { all: 'true' } : {}),
  });
  const list = useQuery({
    queryKey: ['products', qs.toString()],
    queryFn: () => api<ProductPage>(`/products${qs.toString() ? `?${qs}` : ''}`),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['products'] });
  const openRow = list.data?.items.find((p) => p.id === open);
  return (
    <>
      <p>
        <Link to="/settore/field_book">← Quaderno di campagna</Link>
      </p>
      <h1>Prodotti</h1>
      <p className="muted">
        I prodotti verificati del catalogo di SinfonIA e quelli aggiunti dall&apos;azienda, che
        restano «non verificati». Nel quaderno si sceglie da qui; un prodotto scritto a mano viene
        segnalato da verificare.
      </p>
      <div className="actions" role="group" aria-label="Filtri dei prodotti">
        <label htmlFor="products-search">Cerca</label>
        <input
          id="products-search"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <label htmlFor="products-kind">Tipo</label>
        <select
          id="products-kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as '' | ProductKind)}
        >
          <option value="">Tutti</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {PRODUCT_KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <label>
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Anche
          revocati e scaduti
        </label>
      </div>
      {list.isError && <Problem error={list.error} />}
      {list.data && list.data.items.length === 0 && <p className="muted">Nessun prodotto.</p>}
      {list.data && list.data.items.length > 0 && (
        <ProductTable label="Prodotti" rows={list.data.items} onOpen={setOpen} />
      )}
      {list.data && list.data.total > list.data.items.length && (
        <p className="muted">{list.data.total} prodotti: affina la ricerca per vedere gli altri.</p>
      )}
      {open && (
        <ProductCard
          key={open}
          path={`/products/${open}`}
          editable={canManage && openRow?.scope === 'company'}
          onClose={() => setOpen(null)}
          onChanged={refresh}
        />
      )}
      {canManage && (
        <NewProduct
          path="/products"
          title="Nuovo prodotto dell'azienda"
          onDone={refresh}
          onKnown={setOpen}
        />
      )}
    </>
  );
}

// --- the platform --------------------------------------------------------------------------------

/** Fase 4A-1: the catalog of the platform: products, import and verification. */
export function PlatformProductsPage() {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [state, setState] = useState<'' | 'VERIFIED' | 'UNVERIFIED'>('');
  const [open, setOpen] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const qs = new URLSearchParams({
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(state ? { verification: state } : {}),
  });
  const list = useQuery({
    queryKey: ['platform-products', qs.toString()],
    queryFn: () => api<ProductPage>(`/platform/products${qs.toString() ? `?${qs}` : ''}`),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['platform-products'] });
  const verify = useMutation({
    mutationFn: () =>
      api<{ verified: number }>('/platform/products/verify', {
        method: 'POST',
        body: { ids: [...selected] },
      }),
    onSuccess: async () => {
      setSelected(new Set());
      setConfirming(false);
      await refresh();
    },
  });
  return (
    <>
      <h1>Catalogo prodotti</h1>
      <p className="muted">
        Prodotti fitosanitari, concimi e altri prodotti che le aziende scelgono nel quaderno di
        campagna. Le aziende vedono solo quelli verificati. Ogni modifica dei dati o nuova etichetta
        riporta il prodotto a «non verificato».
      </p>
      <div className="actions" role="group" aria-label="Filtri del catalogo">
        <label htmlFor="catalog-search">Cerca</label>
        <input
          id="catalog-search"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <label htmlFor="catalog-state">Stato</label>
        <select
          id="catalog-state"
          value={state}
          onChange={(e) => setState(e.target.value as '' | 'VERIFIED' | 'UNVERIFIED')}
        >
          <option value="">Tutti</option>
          <option value="UNVERIFIED">Non verificati</option>
          <option value="VERIFIED">Verificati</option>
        </select>
      </div>
      {list.isError && <Problem error={list.error} />}
      {list.data && list.data.items.length === 0 && <p className="muted">Nessun prodotto.</p>}
      {list.data && list.data.items.length > 0 && (
        <ProductTable
          label="Catalogo"
          rows={list.data.items}
          onOpen={setOpen}
          selectable
          selected={selected}
          onSelect={(id, on) =>
            setSelected((s) => {
              const next = new Set(s);
              if (on) next.add(id);
              else next.delete(id);
              return next;
            })
          }
        />
      )}
      {selected.size > 0 && (
        <div className="actions">
          {confirming ? (
            <>
              <span>
                Confermi di aver controllato {selected.size}{' '}
                {selected.size === 1 ? 'prodotto' : 'prodotti'} su una fonte autorevole?
              </span>
              <button type="button" disabled={verify.isPending} onClick={() => verify.mutate()}>
                Sì, segna verificati
              </button>
              <button type="button" className="link" onClick={() => setConfirming(false)}>
                Annulla
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirming(true)}>
              Segna verificati ({selected.size})
            </button>
          )}
        </div>
      )}
      {verify.isError && <Problem error={verify.error} />}
      {open && (
        <ProductCard
          key={open}
          path={`/platform/products/${open}`}
          editable
          onClose={() => setOpen(null)}
          onChanged={refresh}
        />
      )}
      <NewProduct path="/platform/products" title="Nuovo prodotto del catalogo" onDone={refresh} />
      <OfficialImport onDone={refresh} />
      <CatalogImport onDone={refresh} />
    </>
  );
}

const thousands = (n: number) => n.toLocaleString('it-IT');

/** SPE F6b: the open data of the Ministry of Health, first what would change and then the import. */
function OfficialImport({ onDone }: { onDone: () => Promise<unknown> }) {
  const { api } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<OfficialImportPreview | null>(null);
  const [done, setDone] = useState<OfficialImportPreview | null>(null);
  const send = useMutation({
    mutationFn: async (confirm: boolean) =>
      api<OfficialImportPreview>('/platform/products/import-official', {
        method: 'POST',
        body: { fileName: file!.name, contentBase64: await fileToBase64(file!), confirm },
      }),
    onSuccess: async (result, confirm) => {
      setPreview(confirm ? null : result);
      setDone(confirm ? result : null);
      if (confirm) await onDone();
    },
  });
  const changes = preview ? preview.counts.NEW + preview.counts.UPDATE : 0;
  return (
    <section className="card form" aria-labelledby="official-import-title">
      <h2 id="official-import-title">Catalogo del Ministero della Salute</h2>
      <p className="muted">
        Scarica il file CSV dei prodotti fitosanitari dagli{' '}
        <a
          href="https://www.dati.salute.gov.it/it/dataset/fitosanitari/"
          target="_blank"
          rel="noreferrer"
        >
          open data del Ministero
        </a>{' '}
        (licenza IODL 2.0) e caricalo senza cambiarne il nome. Prima vedi che cosa cambia; quando
        confermi, i prodotti entrano come «verificati» e le aziende li vedono subito.
      </p>
      <label htmlFor="official-file">File del Ministero (.csv)</label>
      <input
        id="official-file"
        type="file"
        accept=".csv"
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null);
          setPreview(null);
          setDone(null);
        }}
      />
      <span className="actions">
        <button type="button" disabled={!file || send.isPending} onClick={() => send.mutate(false)}>
          Controlla il file del Ministero
        </button>
        {changes > 0 && (
          <button type="button" disabled={send.isPending} onClick={() => send.mutate(true)}>
            Conferma e importa {thousands(changes)} prodotti
          </button>
        )}
      </span>
      {send.isPending && <p role="status">Attendi: il file ha migliaia di prodotti.</p>}
      {send.isError && <Problem error={send.error} />}
      {done && (
        <p role="status">
          Importati {thousands(done.counts.NEW)} prodotti nuovi e aggiornati{' '}
          {thousands(done.counts.UPDATE)}.
        </p>
      )}
      {preview && (
        <>
          <ul className="plain" aria-label="Che cosa cambia nel catalogo">
            <li>File del {italianDate(preview.fileDate)}</li>
            <li>Nuovi: {thousands(preview.counts.NEW)}</li>
            <li>Da aggiornare: {thousands(preview.counts.UPDATE)}</li>
            <li>Già uguali: {thousands(preview.counts.UNCHANGED)}</li>
            <li>Righe da correggere, che non entrano: {thousands(preview.counts.ERROR)}</li>
            <li>
              Nel file: {thousands(preview.authorizations.AUTHORIZED)} autorizzati,{' '}
              {thousands(preview.authorizations.REVOKED)} revocati,{' '}
              {thousands(preview.authorizations.EXPIRED)} scaduti,{' '}
              {thousands(preview.authorizations.SUSPENDED)} sospesi
            </li>
            {preview.missing !== null && preview.missing > 0 && (
              <li>
                Importati prima e non più nel file: {thousands(preview.missing)} (restano come sono)
              </li>
            )}
          </ul>
          {preview.newerImported && (
            <p className="error" role="alert">
              Attenzione: è già stato importato un file più recente, del{' '}
              {italianDate(preview.newerImported)}. Confermando torni a dati più vecchi.
            </p>
          )}
          {preview.sample.length > 0 && (
            <table className="list cards" aria-label="Esempi dal file del Ministero">
              <thead>
                <tr>
                  <th>Riga</th>
                  <th>Prodotto</th>
                  <th>Esito</th>
                </tr>
              </thead>
              <tbody>
                {preview.sample.map((r) => (
                  <tr key={r.line}>
                    <td data-label="Riga">{r.line}</td>
                    <td data-label="Prodotto">
                      {r.name ?? '—'}
                      {r.registrationNumber && (
                        <span className="muted"> · reg. {r.registrationNumber}</span>
                      )}
                    </td>
                    <td data-label="Esito">
                      {PRODUCT_IMPORT_STATUS[r.status]}
                      {r.note && (
                        <span className={r.status === 'ERROR' ? 'error' : 'muted'}>
                          {' '}
                          · {r.note}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}

function CatalogImport({ onDone }: { onDone: () => Promise<unknown> }) {
  const { api } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ProductImportPreview | null>(null);
  const send = useMutation({
    mutationFn: async (confirm: boolean) =>
      api<ProductImportPreview>('/platform/products/import', {
        method: 'POST',
        body: { fileName: file!.name, contentBase64: await fileToBase64(file!), confirm },
      }),
    onSuccess: async (result, confirm) => {
      setPreview(confirm ? null : result);
      if (confirm) {
        setFile(null);
        await onDone();
      }
    },
  });
  const template = useMutation({
    mutationFn: () => api<{ fileName: string; csv: string }>('/platform/products/template'),
    onSuccess: (t) => saveBlob(new Blob([t.csv], { type: 'text/csv' }), t.fileName),
  });
  return (
    <section className="card form" aria-labelledby="catalog-import-title">
      <h2 id="catalog-import-title">Importa da file</h2>
      <p className="muted">
        Modello CSV (si apre con Excel) o file Excel con le stesse colonne. Prima vedi cosa entra;
        lo stesso numero di registrazione aggiorna il prodotto e lo riporta a «non verificato».
      </p>
      <span className="actions">
        <button type="button" className="secondary" onClick={() => template.mutate()}>
          Scarica il modello
        </button>
      </span>
      <label htmlFor="catalog-file">File (.csv o .xlsx)</label>
      <input
        id="catalog-file"
        type="file"
        accept=".csv,.xlsx"
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null);
          setPreview(null);
        }}
      />
      <span className="actions">
        <button type="button" disabled={!file || send.isPending} onClick={() => send.mutate(false)}>
          Controlla il file
        </button>
        {preview && preview.counts.NEW + preview.counts.UPDATE > 0 && (
          <button type="button" disabled={send.isPending} onClick={() => send.mutate(true)}>
            Importa {preview.counts.NEW + preview.counts.UPDATE} prodotti
          </button>
        )}
      </span>
      {send.isError && <Problem error={send.error} />}
      {preview && (
        <table className="list cards" aria-label="Anteprima dell'import del catalogo">
          <thead>
            <tr>
              <th>Riga</th>
              <th>Prodotto</th>
              <th>Esito</th>
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((r) => (
              <tr key={r.line}>
                <td data-label="Riga">{r.line}</td>
                <td data-label="Prodotto">
                  {r.name ?? '—'}
                  {r.registrationNumber && (
                    <span className="muted"> · reg. {r.registrationNumber}</span>
                  )}
                </td>
                <td data-label="Esito">
                  {PRODUCT_IMPORT_STATUS[r.status]}
                  {r.label && ' · nuova etichetta'}
                  {r.errors.length > 0 && <span className="error"> · {r.errors.join('; ')}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
