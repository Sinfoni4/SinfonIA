import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { ApiError, describeError, type Me } from '../api/client';
import { isoToItalian } from '../api/compliance';
import { romeDay } from '../api/delegations';
import {
  archivePath,
  archiveQuery,
  confirmedFields,
  distanceLabel,
  expiryText,
  FIELD_LABELS,
  OCR_LABELS,
  PHOTO_FLAG_LABELS,
  SOURCE_LABELS,
  VERIFICATION_LABELS,
  type ArchiveDocument,
  type ArchiveDocumentDetail,
  type ArchiveFilter,
  type ArchivePage as ArchiveList,
  type DocumentCategory,
  type DocumentPhoto,
  type OverviewPage,
  takenLabel,
} from '../api/documents';
import { fileSizeLabel, saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import { ToSort } from './ArchiveToSort';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { useMutation } from '@/hooks/use-mutation';

/** What the person may do here: from their role, or from the delegation they work through. */
type Abilities = {
  upload: boolean;
  manage: boolean;
  validate: boolean;
  confidential: boolean;
  export: boolean;
};

/** Fase 2A: the archive of the company's documents, for its people. */
export function ArchivePage({ me }: { me: Me }) {
  return <Archive key={me.current.orgId} base="/archivio" me={me} />;
}

/** The archive of the company that gave a delegation covering it. */
export function DelegatedArchivePage() {
  const { grantId = '' } = useParams();
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0">
        <Link to="/deleghe">← Deleghe</Link>
      </p>
      <Archive key={grantId} grantId={grantId} base={`/deleghe/${grantId}/archivio`} />
    </div>
  );
}

function abilitiesOf(page: ArchiveList | undefined): Abilities {
  if (!page)
    return { upload: false, manage: false, validate: false, confidential: false, export: false };
  if (page.delegation) {
    const ops = page.delegation.operations;
    return {
      upload: ops.includes('CREATE'),
      manage: ops.includes('UPDATE'),
      validate: ops.includes('APPROVE'),
      confidential: false,
      export: ops.includes('EXPORT'),
    };
  }
  return { ...page.can, export: page.can.export !== false };
}

function Archive({ grantId, base, me }: { grantId?: string; base: string; me?: Me }) {
  const { documentId } = useParams();
  const { api } = useSession();
  const [filter, setFilter] = useState<ArchiveFilter>({
    state: 'active',
    category: '',
    verification: '',
    search: '',
    expiring: false,
  });
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState<'archive' | 'all' | 'to-sort'>('archive');
  const path = archivePath(grantId);
  const list = useQuery({
    queryKey: ['archive', grantId ?? 'own', filter, page],
    queryFn: () => api<ArchiveList>(`${path}${archiveQuery(filter, page)}`),
    placeholderData: keepPreviousData,
  });
  const abilities = abilitiesOf(list.data);
  const delegation = list.data?.delegation;
  const set = (patch: Partial<ArchiveFilter>) => {
    setFilter((f) => ({ ...f, ...patch }));
    setPage(1);
  };

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      {delegation && (
        <p className="notice banner m-0" role="note">
          Stai consultando l’archivio di <strong>{delegation.grantorName}</strong> per delega, fino
          al {isoToItalian(romeDay(delegation.validUntil))}.
        </p>
      )}
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-semibold tracking-tight">
          Archivio documenti{delegation ? ` di ${delegation.grantorName}` : ''}
        </h1>
        <p className="m-0 text-muted-foreground">
          I documenti dell’azienda, anche fuori dalle pratiche. La lettura automatica propone
          categoria, date e dati: valgono solo dopo la verifica di una persona.
        </p>
      </div>

      {documentId ? (
        <DocumentDetail
          path={path}
          id={documentId}
          back={base}
          abilities={abilities}
          categories={list.data?.categories ?? []}
          delegated={Boolean(grantId)}
        />
      ) : (
        <>
          {!grantId && (
            <div className="flex gap-2" role="tablist" aria-label="Vista">
              <Button
                type="button"
                role="tab"
                aria-selected={tab === 'archive'}
                variant={tab === 'archive' ? 'default' : 'outline'}
                onClick={() => setTab('archive')}
              >
                Archivio
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={tab === 'all'}
                variant={tab === 'all' ? 'default' : 'outline'}
                onClick={() => setTab('all')}
              >
                Tutti i file
              </Button>
              {me && (
                <Button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'to-sort'}
                  variant={tab === 'to-sort' ? 'default' : 'outline'}
                  onClick={() => setTab('to-sort')}
                >
                  Da smistare
                </Button>
              )}
            </div>
          )}
          {tab === 'to-sort' && me && !grantId ? (
            <ToSort me={me} base={base} canManage={abilities.manage} />
          ) : tab === 'all' && !grantId ? (
            <Overview />
          ) : (
            <>
              {abilities.upload && <UploadForm path={path} base={base} />}
              <Filters
                filter={filter}
                categories={list.data?.categories ?? []}
                onChange={set}
                exportPath={abilities.export ? `${path}/export${archiveQuery(filter)}` : null}
              />
              {list.isPending && <p className="m-0 text-muted-foreground">Caricamento…</p>}
              {list.isError && (
                <p className="error m-0" role="alert">
                  {describeError(list.error)}
                </p>
              )}
              {list.data && (
                <DocumentList
                  items={list.data.items}
                  base={base}
                  page={list.data.page}
                  totalPages={list.data.totalPages}
                  total={list.data.total}
                  onPage={setPage}
                />
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function UploadForm({ path, base }: { path: string; base: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [inputKey, setInputKey] = useState(0);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: (allowDuplicate: boolean) => {
      const form = new FormData();
      if (title.trim()) form.append('hint', title.trim());
      form.append('file', file!);
      return api<ArchiveDocumentDetail>(`${path}${allowDuplicate ? '?allowDuplicate=true' : ''}`, {
        method: 'POST',
        form,
      });
    },
    onSuccess: async (doc) => {
      setFile(null);
      setTitle('');
      setDuplicate(null);
      setInputKey((k) => k + 1);
      await queryClient.invalidateQueries({ queryKey: ['archive'] });
      await navigate(`${base}/${doc.id}`);
    },
    onError: (err) => {
      setDuplicate(
        err instanceof ApiError && err.code === 'DUPLICATE_DOCUMENT' ? err.message : null,
      );
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (file) upload.mutate(false);
  };
  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-2 rounded-lg border p-4"
      aria-label="Carica un documento"
    >
      <h2 className="m-0 text-base font-semibold">Carica un documento</h2>
      <Label htmlFor="archive-file">File (PDF, foto o testo)</Label>
      <Input
        key={inputKey}
        id="archive-file"
        type="file"
        accept="application/pdf,image/jpeg,image/png,image/webp,text/plain"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
      />
      <Label htmlFor="archive-title">Titolo (facoltativo)</Label>
      <Input
        id="archive-title"
        value={title}
        maxLength={200}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Se vuoto lo propone la lettura del documento"
      />
      <div>
        <Button type="submit" disabled={!file || upload.isPending}>
          {upload.isPending ? 'Caricamento…' : 'Carica'}
        </Button>
      </div>
      {duplicate ? (
        <div className="notice" role="alert">
          <p className="m-0">{duplicate}</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => upload.mutate(true)}
            disabled={upload.isPending}
          >
            Caricalo comunque
          </Button>
        </div>
      ) : (
        upload.isError && (
          <p className="error m-0" role="alert">
            {describeError(upload.error)}
          </p>
        )
      )}
    </form>
  );
}

function Filters({
  filter,
  categories,
  onChange,
  exportPath,
}: {
  filter: ArchiveFilter;
  categories: DocumentCategory[];
  onChange: (patch: Partial<ArchiveFilter>) => void;
  exportPath: string | null;
}) {
  const { download } = useSession();
  const [error, setError] = useState<string | null>(null);
  const exportCsv = async () => {
    if (!exportPath) return;
    setError(null);
    try {
      const { blob, fileName } = await download(exportPath);
      saveBlob(blob, fileName);
    } catch (err: unknown) {
      setError(describeError(err));
    }
  };
  return (
    <div className="flex flex-col gap-2" role="search" aria-label="Filtri dell'archivio">
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="archive-state">Mostra</Label>
          <NativeSelect
            id="archive-state"
            value={filter.state}
            onChange={(e) => onChange({ state: e.target.value as ArchiveFilter['state'] })}
          >
            <option value="active">In uso</option>
            <option value="archived">Archiviati</option>
            <option value="all">Tutti</option>
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="archive-category">Categoria</Label>
          <NativeSelect
            id="archive-category"
            value={filter.category}
            onChange={(e) => onChange({ category: e.target.value })}
          >
            <option value="">Tutte</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="archive-verification">Stato</Label>
          <NativeSelect
            id="archive-verification"
            value={filter.verification}
            onChange={(e) =>
              onChange({ verification: e.target.value as ArchiveFilter['verification'] })
            }
          >
            <option value="">Tutti</option>
            <option value="TO_REVIEW">Da verificare</option>
            <option value="VERIFIED">Verificati</option>
            <option value="REJECTED">Rifiutati</option>
          </NativeSelect>
        </div>
      </div>
      <Label htmlFor="archive-search">Cerca</Label>
      <Input
        id="archive-search"
        type="search"
        value={filter.search}
        maxLength={100}
        placeholder="Titolo, nome del file, note o dati verificati"
        onChange={(e) => onChange({ search: e.target.value })}
      />
      <div className="flex flex-wrap items-center gap-3">
        <label className="check">
          <input
            type="checkbox"
            checked={filter.expiring}
            onChange={() => onChange({ expiring: !filter.expiring })}
          />
          Solo in scadenza nei prossimi 60 giorni (o già scaduti)
        </label>
        {exportPath && (
          <Button type="button" variant="outline" onClick={() => void exportCsv()}>
            Esporta elenco (CSV)
          </Button>
        )}
      </div>
      {error && (
        <p className="error m-0" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function StatusBadges({ doc }: { doc: ArchiveDocument }) {
  return (
    <span className="flex flex-wrap gap-2">
      <Badge variant={doc.verification === 'VERIFIED' ? 'secondary' : 'warning'}>
        {VERIFICATION_LABELS[doc.verification]}
      </Badge>
      <Badge variant="outline">{doc.categoryLabel}</Badge>
      {doc.visibility === 'ADMINS' && <Badge variant="outline">solo amministratori</Badge>}
      {doc.archived && <Badge variant="outline">archiviato</Badge>}
      {doc.toSort && <Badge variant="warning">da smistare</Badge>}
      {doc.file && doc.file.ocrStatus !== 'COMPLETED' && (
        <Badge variant="outline">{OCR_LABELS[doc.file.ocrStatus]}</Badge>
      )}
      {doc.file?.photo?.flags.map((flag) => (
        <Badge key={flag} variant="warning">
          {PHOTO_FLAG_LABELS[flag]}
        </Badge>
      ))}
    </span>
  );
}

function DocumentList({
  items,
  base,
  page,
  totalPages,
  total,
  onPage,
}: {
  items: ArchiveDocument[];
  base: string;
  page: number;
  totalPages: number;
  total: number;
  onPage: (page: number) => void;
}) {
  if (items.length === 0) {
    return <p className="m-0 text-muted-foreground">Nessun documento da mostrare.</p>;
  }
  return (
    <>
      <p className="m-0 text-sm text-muted-foreground">
        {total} {total === 1 ? 'documento' : 'documenti'}
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {items.map((d) => (
          <li key={d.id} className="flex flex-col gap-1 rounded-lg border p-3">
            <Link to={`${base}/${d.id}`} className="font-semibold">
              {d.title}
            </Link>
            <StatusBadges doc={d} />
            <span className="text-sm text-muted-foreground">
              {[
                d.documentDate ? `del ${isoToItalian(d.documentDate)}` : null,
                d.expiresOn
                  ? `scadenza ${isoToItalian(d.expiresOn)} (${expiryText(d.daysLeft)})`
                  : null,
                d.file ? `${d.file.fileName}, versione ${d.file.version}` : null,
                d.practice ? `pratica «${d.practice.name}»` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </li>
        ))}
      </ul>
      {totalPages > 1 && (
        <nav className="flex items-center gap-2" aria-label="Pagine">
          <Button
            type="button"
            variant="outline"
            disabled={page <= 1}
            onClick={() => onPage(page - 1)}
          >
            Precedente
          </Button>
          <span className="text-sm">
            Pagina {page} di {totalPages}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={page >= totalPages}
            onClick={() => onPage(page + 1)}
          >
            Successiva
          </Button>
        </nav>
      )}
    </>
  );
}

function DocumentDetail({
  path,
  id,
  back,
  abilities,
  categories,
  delegated,
}: {
  path: string;
  id: string;
  back: string;
  abilities: Abilities;
  categories: DocumentCategory[];
  delegated: boolean;
}) {
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: ['archive-document', path, id],
    queryFn: () => api<ArchiveDocumentDetail>(`${path}/${encodeURIComponent(id)}`),
  });
  const [error, setError] = useState<string | null>(null);
  const refresh = async (doc: ArchiveDocumentDetail) => {
    queryClient.setQueryData(['archive-document', path, id], doc);
    await queryClient.invalidateQueries({ queryKey: ['archive'] });
  };
  const save = async (version: number) => {
    setError(null);
    try {
      const { blob, fileName } = await download(
        `${path}/${encodeURIComponent(id)}/versions/${version}/download`,
      );
      saveBlob(blob, fileName);
    } catch (err: unknown) {
      setError(describeError(err));
    }
  };

  if (detail.isPending) return <p className="m-0 text-muted-foreground">Caricamento…</p>;
  if (detail.isError) {
    return (
      <p className="error m-0" role="alert">
        {describeError(detail.error)}
      </p>
    );
  }
  const doc = detail.data;
  const open = !doc.archived;
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0">
        <Link to={back}>← Tutti i documenti</Link>
      </p>
      <section className="flex flex-col gap-2 rounded-lg border p-4" aria-labelledby="doc-title">
        <h2 id="doc-title" className="m-0 text-xl font-semibold">
          {doc.title}
        </h2>
        <StatusBadges doc={doc} />
        <dl className="m-0 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
          <dt className="font-medium">Data del documento</dt>
          <dd className="m-0">{doc.documentDate ? isoToItalian(doc.documentDate) : '—'}</dd>
          <dt className="font-medium">Scadenza</dt>
          <dd className="m-0">
            {doc.expiresOn ? `${isoToItalian(doc.expiresOn)} (${expiryText(doc.daysLeft)})` : '—'}
          </dd>
          <dt className="font-medium">Caricato</dt>
          <dd className="m-0">
            {isoToItalian(doc.createdAt.slice(0, 10))} da {SOURCE_LABELS[doc.source] ?? doc.source}
            {doc.uploadedBy ? `, ${doc.uploadedBy.label}` : ''}
          </dd>
          {doc.verification === 'REJECTED' && doc.rejectionReason && (
            <>
              <dt className="font-medium">Motivo del rifiuto</dt>
              <dd className="m-0">{doc.rejectionReason}</dd>
            </>
          )}
          <dt className="font-medium">Conservare fino al</dt>
          <dd className="m-0">{doc.retainUntil ? isoToItalian(doc.retainUntil) : '—'}</dd>
          {doc.practice && (
            <>
              <dt className="font-medium">Pratica</dt>
              <dd className="m-0">
                {delegated ? (
                  doc.practice.name
                ) : (
                  <Link to={`/pratiche/${doc.practice.id}`}>{doc.practice.name}</Link>
                )}
              </dd>
            </>
          )}
          {doc.notes && (
            <>
              <dt className="font-medium">Note</dt>
              <dd className="m-0 whitespace-pre-wrap">{doc.notes}</dd>
            </>
          )}
          {doc.archived && (
            <>
              <dt className="font-medium">Archiviato</dt>
              <dd className="m-0">
                il {isoToItalian(doc.archived.at.slice(0, 10))}
                {doc.archived.reason ? `: ${doc.archived.reason}` : ''}
              </dd>
            </>
          )}
        </dl>
        <p className="m-0 text-xs text-muted-foreground">
          «Conservare fino al» è un’indicazione: nessun documento viene cancellato in automatico.
        </p>
      </section>

      {doc.file?.photo && <PhotoMetadata photo={doc.file.photo} />}
      <Versions doc={doc} onSave={save} />
      {error && (
        <p className="error m-0" role="alert">
          {error}
        </p>
      )}

      {open && abilities.validate && <Verification doc={doc} path={path} onDone={refresh} />}
      {open && abilities.manage && (
        <EditForm
          doc={doc}
          path={path}
          categories={categories}
          confidential={abilities.confidential}
          onDone={refresh}
        />
      )}
      {open && abilities.manage && <NewVersion doc={doc} path={path} onDone={refresh} />}
      {open && abilities.manage && !delegated && (
        <ArchiveForm doc={doc} path={path} onDone={refresh} />
      )}
    </div>
  );
}

/** Fase 5F-1: what the metadata of the photo tell, read when it arrived; the file stays as it was. */
function PhotoMetadata({ photo }: { photo: DocumentPhoto }) {
  return (
    <section className="flex flex-col gap-2" aria-labelledby="doc-photo">
      <h3 id="doc-photo" className="m-0 text-base font-semibold">
        Dati della foto
      </h3>
      {photo.flags.length > 0 && (
        <span className="flex flex-wrap gap-2">
          {photo.flags.map((flag) => (
            <Badge key={flag} variant="warning">
              {PHOTO_FLAG_LABELS[flag]}
            </Badge>
          ))}
        </span>
      )}
      {photo.flags.includes('NO_METADATA') ? (
        <p className="m-0 text-sm">
          La foto non ha i dati dello scatto (data, posizione, dispositivo): può essere stata
          inviata compressa da una chat o salvata da un programma.
        </p>
      ) : (
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="font-medium">Scattata il</dt>
          <dd className="m-0">{photo.takenAt ? takenLabel(photo.takenAt) : 'non indicato'}</dd>
          <dt className="font-medium">Posizione</dt>
          <dd className="m-0">
            {photo.hasPosition
              ? `presente${photo.accuracy !== null ? ` (precisione circa ${Math.round(photo.accuracy)} m)` : ''}`
              : 'assente'}
          </dd>
          {photo.hasPosition && (
            <>
              <dt className="font-medium">Appezzamento più vicino</dt>
              <dd className="m-0">
                {photo.nearestPlot
                  ? `${photo.nearestPlot.name}, a circa ${distanceLabel(photo.nearestPlot.distance)}`
                  : 'nessun appezzamento ha un punto di riferimento'}
              </dd>
            </>
          )}
          <dt className="font-medium">Dispositivo</dt>
          <dd className="m-0">{photo.device ?? 'non indicato'}</dd>
          {photo.software && (
            <>
              <dt className="font-medium">Programma</dt>
              <dd className="m-0">{photo.software}</dd>
            </>
          )}
        </dl>
      )}
      <p className="m-0 text-xs text-muted-foreground">
        I dati sono letti dal file all’arrivo, senza modificarlo. Le coordinate si vedono solo
        quando la foto è usata come prova.
      </p>
    </section>
  );
}

function Versions({
  doc,
  onSave,
}: {
  doc: ArchiveDocumentDetail;
  onSave: (version: number) => Promise<void>;
}) {
  return (
    <section className="flex flex-col gap-2" aria-labelledby="doc-versions">
      <h3 id="doc-versions" className="m-0 text-base font-semibold">
        File e versioni
      </h3>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
        {doc.versions.map((v) => (
          <li key={v.version} className="flex flex-wrap items-center gap-2">
            <span>
              Versione {v.version}
              {v.version === doc.file?.version ? ' (attuale)' : ''}: {v.fileName},{' '}
              {fileSizeLabel(v.fileSize)}, {OCR_LABELS[v.ocrStatus]}
              {v.confidence !== null
                ? `, affidabilità della lettura ${Math.round(v.confidence)}%`
                : ''}
            </span>
            <Button type="button" variant="outline" onClick={() => void onSave(v.version)}>
              Scarica
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Verification({
  doc,
  path,
  onDone,
}: {
  doc: ArchiveDocumentDetail;
  path: string;
  onDone: (doc: ArchiveDocumentDetail) => Promise<void>;
}) {
  const { api } = useSession();
  const read = doc.read;
  const start = doc.validated?.fields ?? read?.fields ?? {};
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const verify = useMutation({
    mutationFn: (outcome: 'VERIFIED' | 'REJECTED') =>
      api<ArchiveDocumentDetail>(`${path}/${encodeURIComponent(doc.id)}/verification`, {
        method: 'POST',
        body:
          outcome === 'REJECTED'
            ? { outcome, reason }
            : {
                outcome,
                ...(read?.documentType
                  ? {
                      data: {
                        documentType: read.documentType,
                        fields: confirmedFields(start, typed),
                      },
                    }
                  : {}),
              },
      }),
    onSuccess: async (updated) => {
      setTyped({});
      setReason('');
      await onDone(updated);
    },
  });
  return (
    <section
      className="flex flex-col gap-2 rounded-lg border p-4"
      aria-labelledby="doc-verification"
    >
      <h3 id="doc-verification" className="m-0 text-base font-semibold">
        Verifica
      </h3>
      {read ? (
        <>
          <p className="m-0 text-sm">
            Dati letti dal file attuale
            {read.reviewRequired ? ', da controllare con attenzione' : ''}: correggili se serve, poi
            conferma.
          </p>
          {read.warnings.length > 0 && (
            <ul className="m-0 pl-5 text-sm">
              {read.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          {Object.keys(start).map((key) => (
            <div key={key} className="flex flex-col gap-1">
              <Label htmlFor={`field-${key}`}>{FIELD_LABELS[key] ?? key}</Label>
              <Input
                id={`field-${key}`}
                value={typed[key] ?? (start[key] === null ? '' : String(start[key]))}
                onChange={(e) => setTyped((t) => ({ ...t, [key]: e.target.value }))}
              />
            </div>
          ))}
        </>
      ) : (
        <p className="m-0 text-sm">
          Il file non è stato letto in automatico: controlla il documento e i suoi dati sopra.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => verify.mutate('VERIFIED')} disabled={verify.isPending}>
          {doc.verification === 'VERIFIED' ? 'Conferma di nuovo' : 'Segna come verificato'}
        </Button>
      </div>
      <Label htmlFor="doc-reject-reason">Oppure rifiutalo, con il motivo</Label>
      <Input
        id="doc-reject-reason"
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Per esempio: illeggibile, documento sbagliato"
      />
      <div>
        <Button
          type="button"
          variant="outline"
          onClick={() => verify.mutate('REJECTED')}
          disabled={verify.isPending || reason.trim().length < 3}
        >
          Rifiuta
        </Button>
      </div>
      {verify.isError && (
        <p className="error m-0" role="alert">
          {describeError(verify.error)}
        </p>
      )}
    </section>
  );
}

function EditForm({
  doc,
  path,
  categories,
  confidential,
  onDone,
}: {
  doc: ArchiveDocumentDetail;
  path: string;
  categories: DocumentCategory[];
  confidential: boolean;
  onDone: (doc: ArchiveDocumentDetail) => Promise<void>;
}) {
  const { api } = useSession();
  const [form, setForm] = useState({
    title: doc.title,
    category: doc.category,
    documentDate: doc.documentDate ?? '',
    expiresOn: doc.expiresOn ?? '',
    retainUntil: doc.retainUntil ?? '',
    notes: doc.notes ?? '',
    visibility: doc.visibility,
  });
  const [saved, setSaved] = useState(false);
  const update = useMutation({
    mutationFn: () =>
      api<ArchiveDocumentDetail>(`${path}/${encodeURIComponent(doc.id)}`, {
        method: 'PATCH',
        body: {
          title: form.title,
          category: form.category,
          documentDate: form.documentDate || null,
          expiresOn: form.expiresOn || null,
          retainUntil: form.retainUntil || null,
          notes: form.notes || null,
          ...(confidential ? { visibility: form.visibility } : {}),
        },
      }),
    onSuccess: async (updated) => {
      setSaved(true);
      await onDone(updated);
    },
  });
  const field = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => {
      setSaved(false);
      setForm((f) => ({ ...f, [key]: e.target.value }));
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    update.mutate();
  };
  // A category no longer offered stays selectable for the document that has it.
  const options = categories.some((c) => c.id === doc.category)
    ? categories
    : [...categories, { id: doc.category, label: doc.categoryLabel }];
  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-2 rounded-lg border p-4"
      aria-labelledby="doc-edit"
    >
      <h3 id="doc-edit" className="m-0 text-base font-semibold">
        Dati del documento
      </h3>
      <Label htmlFor="doc-edit-title">Titolo</Label>
      <Input id="doc-edit-title" maxLength={200} required {...field('title')} />
      <Label htmlFor="doc-edit-category">Categoria</Label>
      <NativeSelect id="doc-edit-category" {...field('category')}>
        {options.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </NativeSelect>
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="doc-edit-date">Data del documento</Label>
          <Input id="doc-edit-date" type="date" {...field('documentDate')} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="doc-edit-expiry">Scadenza</Label>
          <Input id="doc-edit-expiry" type="date" {...field('expiresOn')} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="doc-edit-retain">Conservare fino al</Label>
          <Input id="doc-edit-retain" type="date" {...field('retainUntil')} />
        </div>
      </div>
      {confidential && (
        <>
          <Label htmlFor="doc-edit-visibility">Chi lo vede</Label>
          <NativeSelect id="doc-edit-visibility" {...field('visibility')}>
            <option value="ORGANIZATION">Chi gestisce l’archivio (e chi l’ha caricato)</option>
            <option value="ADMINS">Solo gli amministratori</option>
          </NativeSelect>
        </>
      )}
      <Label htmlFor="doc-edit-notes">Note</Label>
      <textarea id="doc-edit-notes" rows={3} maxLength={2000} {...field('notes')} />
      <div>
        <Button type="submit" disabled={update.isPending}>
          Salva
        </Button>
      </div>
      {saved && (
        <p className="notice m-0" role="status">
          Salvato.
        </p>
      )}
      {update.isError && (
        <p className="error m-0" role="alert">
          {describeError(update.error)}
        </p>
      )}
    </form>
  );
}

function NewVersion({
  doc,
  path,
  onDone,
}: {
  doc: ArchiveDocumentDetail;
  path: string;
  onDone: (doc: ArchiveDocumentDetail) => Promise<void>;
}) {
  const { api } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: (allowDuplicate: boolean) => {
      const form = new FormData();
      form.append('file', file!);
      return api<ArchiveDocumentDetail>(
        `${path}/${encodeURIComponent(doc.id)}/versions${allowDuplicate ? '?allowDuplicate=true' : ''}`,
        { method: 'POST', form },
      );
    },
    onSuccess: async (updated) => {
      setFile(null);
      setDuplicate(null);
      setInputKey((k) => k + 1);
      await onDone(updated);
    },
    onError: (err) => {
      setDuplicate(
        err instanceof ApiError && err.code === 'DUPLICATE_DOCUMENT' ? err.message : null,
      );
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (file) upload.mutate(false);
  };
  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-2 rounded-lg border p-4"
      aria-labelledby="doc-new-version"
    >
      <h3 id="doc-new-version" className="m-0 text-base font-semibold">
        Nuova versione
      </h3>
      <p className="m-0 text-sm text-muted-foreground">
        Il file attuale resta scaricabile; il documento torna da verificare.
      </p>
      <Label htmlFor="doc-version-file">File</Label>
      <Input
        key={inputKey}
        id="doc-version-file"
        type="file"
        accept="application/pdf,image/jpeg,image/png,image/webp,text/plain"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
      />
      <div>
        <Button type="submit" variant="outline" disabled={!file || upload.isPending}>
          Carica la nuova versione
        </Button>
      </div>
      {duplicate ? (
        <div className="notice" role="alert">
          <p className="m-0">{duplicate}</p>
          <Button type="button" variant="outline" onClick={() => upload.mutate(true)}>
            Caricalo comunque
          </Button>
        </div>
      ) : (
        upload.isError && (
          <p className="error m-0" role="alert">
            {describeError(upload.error)}
          </p>
        )
      )}
    </form>
  );
}

function ArchiveForm({
  doc,
  path,
  onDone,
}: {
  doc: ArchiveDocumentDetail;
  path: string;
  onDone: (doc: ArchiveDocumentDetail) => Promise<void>;
}) {
  const { api } = useSession();
  const [reason, setReason] = useState('');
  const archive = useMutation({
    mutationFn: () =>
      api<ArchiveDocumentDetail>(`${path}/${encodeURIComponent(doc.id)}/archive`, {
        method: 'POST',
        body: { reason },
      }),
    onSuccess: onDone,
  });
  return (
    <section className="flex flex-col gap-2 rounded-lg border p-4" aria-labelledby="doc-archive">
      <h3 id="doc-archive" className="m-0 text-base font-semibold">
        Archivia
      </h3>
      <p className="m-0 text-sm text-muted-foreground">
        Il documento esce dall’elenco ma non viene cancellato: resta tra gli archiviati, con i suoi
        file.
      </p>
      <Label htmlFor="doc-archive-reason">Motivo</Label>
      <Input
        id="doc-archive-reason"
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Per esempio: sostituito da una versione nuova"
      />
      <div>
        <Button
          type="button"
          variant="outline"
          onClick={() => archive.mutate()}
          disabled={archive.isPending || reason.trim().length < 3}
        >
          Archivia
        </Button>
      </div>
      {archive.isError && (
        <p className="error m-0" role="alert">
          {describeError(archive.error)}
        </p>
      )}
    </section>
  );
}

const PLACE_LABELS = { archive: 'Archivio', practice: 'Pratica', register: 'Registro' } as const;

/** Every file the person may see, wherever it is kept. Nothing is moved. */
function Overview() {
  const { api } = useSession();
  const [search, setSearch] = useState('');
  const [source, setSource] = useState<'' | 'archive' | 'practice' | 'register'>('');
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ['archive-overview', search, source, page],
    queryFn: () => {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (source) params.set('source', source);
      if (page > 1) params.set('page', String(page));
      const text = params.toString();
      return api<OverviewPage>(`/documents/overview${text ? `?${text}` : ''}`);
    },
    placeholderData: keepPreviousData,
  });
  const linkOf = (item: OverviewPage['items'][number]) => {
    if (item.link.documentId) return `/archivio/${item.link.documentId}`;
    if (item.link.practiceId) return `/pratiche/${item.link.practiceId}`;
    if (item.link.feature) return `/settore/${item.link.feature}`;
    return null;
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-sm text-muted-foreground">
        I file dell’archivio, delle pratiche e dei registri che puoi vedere, in un solo elenco.
        Restano dove sono: ognuno si apre dal suo posto.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-search">Cerca per nome</Label>
          <Input
            id="overview-search"
            type="search"
            value={search}
            maxLength={100}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-source">Dove</Label>
          <NativeSelect
            id="overview-source"
            value={source}
            onChange={(e) => {
              setSource(e.target.value as typeof source);
              setPage(1);
            }}
          >
            <option value="">Ovunque</option>
            <option value="archive">Archivio</option>
            <option value="practice">Pratiche</option>
            <option value="register">Registri</option>
          </NativeSelect>
        </div>
      </div>
      {query.isError && (
        <p className="error m-0" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.data && query.data.items.length === 0 && (
        <p className="m-0 text-muted-foreground">Nessun file da mostrare.</p>
      )}
      {query.data && query.data.items.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {query.data.items.map((item) => {
            const to = linkOf(item);
            return (
              <li
                key={`${item.source}-${item.id}`}
                className="flex flex-col gap-1 rounded-lg border p-3"
              >
                {to ? (
                  <Link to={to} className="font-semibold">
                    {item.title}
                  </Link>
                ) : (
                  <span className="font-semibold">{item.title}</span>
                )}
                <span className="text-sm text-muted-foreground">
                  {PLACE_LABELS[item.source]} · {item.place} ·{' '}
                  {isoToItalian(item.createdAt.slice(0, 10))}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {query.data?.truncated && (
        <p className="m-0 text-xs text-muted-foreground">
          Sono mostrati i file più recenti di ogni posto: usa la ricerca per trovare quelli più
          vecchi.
        </p>
      )}
      {query.data && query.data.totalPages > 1 && (
        <nav className="flex items-center gap-2" aria-label="Pagine">
          <Button
            type="button"
            variant="outline"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            Precedente
          </Button>
          <span className="text-sm">
            Pagina {query.data.page} di {query.data.totalPages}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={page >= query.data.totalPages}
            onClick={() => setPage(page + 1)}
          >
            Successiva
          </Button>
        </nav>
      )}
    </div>
  );
}
