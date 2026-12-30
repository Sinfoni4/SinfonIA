import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

import { dashboardSectorFeatures, describeError, SECTOR_PAGES, type Me } from '../api/client';
import { isoToItalian } from '../api/compliance';
import {
  type ArchiveDocument,
  type ArchivePage as ArchiveList,
  type EmailIntakeInfo,
  type SortTarget,
} from '../api/documents';
import { type PracticePage } from '../api/practices';
import { fileSizeLabel, sectorPath, type SectorRegisterPage } from '../api/sector';
import { useSession } from '../session/session';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { useMutation } from '@/hooks/use-mutation';

/**
 * Upload by email: the files sent to the upload address, waiting to be put where they belong (a
 * practice, an entry of a register) or left in the archive; and the emails of the person still
 * waiting for an organization, when they belong to several.
 */
export function ToSort({ me, base, canManage }: { me: Me; base: string; canManage: boolean }) {
  const { api } = useSession();
  const intake = useQuery({
    queryKey: ['email-intake', me.current.orgId],
    queryFn: () => api<EmailIntakeInfo>('/email-intake'),
  });
  const list = useQuery({
    queryKey: ['archive', 'to-sort', me.current.orgId],
    queryFn: () => api<ArchiveList>('/documents?toSort=true&limit=50'),
  });
  const info = intake.data;
  // Kept here, not in the box of the waiting emails: that box closes when its last email is taken.
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-4">
      {info?.enabled && info.address && (
        <p className="m-0 text-muted-foreground">
          Invia i file come allegati a <strong>{info.address}</strong> dall’indirizzo email con cui
          entri in SinfonIA: arrivano qui, da smistare. Fino a 10 file per email; ti rispondiamo con
          quelli ricevuti e quelli scartati.
        </p>
      )}
      {info && !info.enabled && (
        <p className="m-0 text-muted-foreground">
          Il caricamento via email non è attivo su questo server.
        </p>
      )}
      {message && (
        <p className="notice m-0" role="status">
          {message}
        </p>
      )}
      {(info?.pending.length ?? 0) > 0 && (
        <Pending items={info!.pending} me={me} onDone={setMessage} />
      )}
      <section aria-label="Da smistare" className="flex flex-col gap-2">
        <h2 className="m-0 text-base font-semibold">Da smistare</h2>
        {list.isError && (
          <p className="error m-0" role="alert">
            {describeError(list.error)}
          </p>
        )}
        {list.data?.items.length === 0 && (
          <p className="m-0 text-muted-foreground">Nessun file da smistare.</p>
        )}
        {list.data?.items.map((doc) => (
          <article key={doc.id} className="rounded-md border p-3 flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <Link to={`${base}/${doc.id}`}>{doc.title}</Link>
              <span className="text-sm text-muted-foreground">
                {isoToItalian(doc.createdAt.slice(0, 10))}
                {doc.uploadedBy ? ` · da ${doc.uploadedBy.label}` : ''}
                {doc.file ? ` · ${doc.file.fileName}` : ''}
              </span>
            </div>
            {doc.link && (
              <p className="m-0 text-sm">
                Arrivato dal link «{doc.link.label}»
                {doc.link.proposal
                  ? ` · proposta: ${doc.link.proposal.kind === 'practice' ? 'pratica' : 'voce'} «${doc.link.proposal.title}»`
                  : ''}
              </p>
            )}
            {canManage && <SortForm doc={doc} me={me} />}
          </article>
        ))}
      </section>
    </div>
  );
}

function Pending({
  items,
  me,
  onDone,
}: {
  items: EmailIntakeInfo['pending'];
  me: Me;
  onDone: (message: string) => void;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const act = useMutation({
    mutationFn: ({ id, what }: { id: string; what: 'claim' | 'discard' }) =>
      api<{ imported?: number; refused?: Array<{ name: string; reason: string }> }>(
        `/email-intake/${id}/${what}`,
        { method: 'POST' },
      ),
    onSuccess: async (result, { what }) => {
      onDone(
        what === 'discard'
          ? 'Email scartata: i file sono stati cancellati.'
          : `Messi qui ${result.imported ?? 0} file${(result.refused?.length ?? 0) > 0 ? `; non accettati: ${result.refused!.map((r) => `${r.name} (${r.reason})`).join(', ')}` : ''}.`,
      );
      await queryClient.invalidateQueries({ queryKey: ['email-intake'] });
      await queryClient.invalidateQueries({ queryKey: ['archive'] });
    },
  });
  const orgName =
    me.organizations.find((o) => o.orgId === me.current.orgId)?.name ?? 'questa organizzazione';
  return (
    <section aria-label="Email in attesa" className="notice flex flex-col gap-2">
      <h2 className="m-0 text-base font-semibold">Le tue email in attesa</h2>
      <p className="m-0">
        Fai parte di più organizzazioni: scegli dove mettere i file. «Metti qui» li porta
        nell’archivio di <strong>{orgName}</strong>.
      </p>
      {act.isError && (
        <p className="error m-0" role="alert">
          {describeError(act.error)}
        </p>
      )}
      <ul className="m-0 flex flex-col gap-2 pl-4">
        {items.map((e) => (
          <li key={e.id}>
            <strong>{e.subject ?? 'Senza oggetto'}</strong> ·{' '}
            {isoToItalian(e.receivedAt.slice(0, 10))} ·{' '}
            {e.files.map((f) => `${f.name} (${fileSizeLabel(f.size)})`).join(', ')} · da sistemare
            entro il {isoToItalian(e.expiresOn.slice(0, 10))}
            <div className="mt-1 flex gap-2">
              <Button
                type="button"
                size="sm"
                disabled={act.isPending}
                onClick={() => act.mutate({ id: e.id, what: 'claim' })}
              >
                Metti qui
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={act.isPending}
                onClick={() => act.mutate({ id: e.id, what: 'discard' })}
              >
                Scarta
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The registers of the organization that take files: those without a page of their own. */
function registersOf(me: Me) {
  return dashboardSectorFeatures(me).filter((f) => f.ready && !(f.id in SECTOR_PAGES));
}

function SortForm({ doc, me }: { doc: ArchiveDocument; me: Me }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const registers = registersOf(me);
  const [kind, setKind] = useState<'' | SortTarget['kind']>('');
  const [practiceId, setPracticeId] = useState('');
  const [feature, setFeature] = useState('');
  const [recordId, setRecordId] = useState('');
  const practices = useQuery({
    queryKey: ['to-sort', 'practices', me.current.orgId],
    queryFn: () => api<PracticePage>('/practices?page=1&limit=50&sortBy=updatedAt&sortOrder=desc'),
    enabled: kind === 'practice',
  });
  const records = useQuery({
    queryKey: ['to-sort', 'records', feature],
    queryFn: () => api<SectorRegisterPage>(`${sectorPath('dashboard', feature)}?limit=50`),
    enabled: kind === 'record' && Boolean(feature),
  });
  const sort = useMutation({
    mutationFn: (target: SortTarget) =>
      api<ArchiveDocument>(`/documents/${doc.id}/sort`, { method: 'POST', body: target }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['archive'] });
    },
  });
  const proposal = doc.link?.proposal ?? null;
  const proposed: SortTarget | null = proposal
    ? proposal.kind === 'practice'
      ? { kind: 'practice', practiceId: proposal.practiceId }
      : { kind: 'record', feature: proposal.feature, recordId: proposal.recordId }
    : null;
  const target: SortTarget | null =
    kind === 'archive'
      ? { kind: 'archive' }
      : kind === 'practice' && practiceId
        ? { kind: 'practice', practiceId }
        : kind === 'record' && feature && recordId
          ? { kind: 'record', feature, recordId }
          : null;
  const id = (name: string) => `${name}-${doc.id}`;
  return (
    <div className="flex flex-wrap items-end gap-2">
      {proposed && (
        <Button type="button" disabled={sort.isPending} onClick={() => sort.mutate(proposed)}>
          Conferma la proposta
        </Button>
      )}
      <div className="flex flex-col gap-1">
        <Label htmlFor={id('where')}>{proposed ? 'Oppure altrove' : 'Dove va'}</Label>
        <NativeSelect
          id={id('where')}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as typeof kind);
            setPracticeId('');
            setFeature('');
            setRecordId('');
          }}
        >
          <option value="">Scegli…</option>
          <option value="practice">In una pratica</option>
          {registers.length > 0 && <option value="record">In una voce di registro</option>}
          <option value="archive">Resta nell’archivio</option>
        </NativeSelect>
      </div>
      {kind === 'practice' && (
        <div className="flex flex-col gap-1">
          <Label htmlFor={id('practice')}>Pratica</Label>
          <NativeSelect
            id={id('practice')}
            value={practiceId}
            onChange={(e) => setPracticeId(e.target.value)}
          >
            <option value="">{practices.isPending ? 'Caricamento…' : 'Scegli…'}</option>
            {practices.data?.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.typeLabel}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
      {kind === 'record' && (
        <>
          <div className="flex flex-col gap-1">
            <Label htmlFor={id('register')}>Registro</Label>
            <NativeSelect
              id={id('register')}
              value={feature}
              onChange={(e) => {
                setFeature(e.target.value);
                setRecordId('');
              }}
            >
              <option value="">Scegli…</option>
              {registers.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </NativeSelect>
          </div>
          {feature && (
            <div className="flex flex-col gap-1">
              <Label htmlFor={id('record')}>Voce</Label>
              <NativeSelect
                id={id('record')}
                value={recordId}
                onChange={(e) => setRecordId(e.target.value)}
              >
                <option value="">{records.isPending ? 'Caricamento…' : 'Scegli…'}</option>
                {records.data?.items
                  .filter((r) => !r.voided)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                      {r.occurredOn ? ` · ${isoToItalian(r.occurredOn)}` : ''}
                    </option>
                  ))}
              </NativeSelect>
            </div>
          )}
        </>
      )}
      <Button
        type="button"
        disabled={!target || sort.isPending}
        onClick={() => target && sort.mutate(target)}
      >
        Conferma
      </Button>
      {sort.isError && (
        <p className="error m-0 w-full" role="alert">
          {describeError(sort.error)}
        </p>
      )}
    </div>
  );
}
