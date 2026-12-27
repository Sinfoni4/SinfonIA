import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useLocation, useParams } from 'react-router';

import { EntryForm } from './EntryForm';
import { ModuleScreen, registerKey } from './ModuleScreen';

import { describeError } from '@/api/http';
import { dayLabel, momentLabel, sizeLabel } from '@/api/practices';
import {
  fieldValueLabel,
  reasonProblem,
  REVIEW_STATE_LABELS,
  sectorFilePath,
  sectorPath,
  sectorVoidPath,
  type SectorRecord,
  type SectorRegisterPage,
} from '@/api/sector';
import { fileProblem, FILE_TYPES, uncertain } from '@/api/send-file';
import { LoadProblem } from '@/design-system/LoadProblem';
import { FileOpener } from '@/features/documenti/FileOpener';
import { useMe, useSession } from '@/session/session';

/** Una voce di un registro: che cosa dice, i suoi file, la rettifica e l'annullamento. */
export function EntryPage() {
  const { id = '' } = useParams();
  return (
    <ModuleScreen title={(label) => label} backTo={(feature) => `/moduli/${feature}`}>
      {(register, feature) => <Entry key={id} id={id} register={register} feature={feature} />}
    </ModuleScreen>
  );
}

function Entry({
  id,
  register,
  feature,
}: {
  id: string;
  register: SectorRegisterPage;
  feature: string;
}) {
  const me = useMe();
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const location = useLocation();
  const key = registerKey(me.current.orgId, feature);
  const [mode, setMode] = useState<'read' | 'edit' | 'void'>('read');
  const [notice, setNotice] = useState<string | null>(() =>
    (location.state as { saved?: boolean } | null)?.saved
      ? 'Voce salvata. Se serve, aggiungi una foto o un PDF.'
      : null,
  );
  const query = useQuery({
    queryKey: [...key, 'entry', id],
    queryFn: () => api<SectorRecord>(sectorPath('mobile', feature, id)),
  });
  const record = query.data;
  const kind = register.kinds.find((k) => k.kind === record?.kind);

  const updated = (message: string) => {
    setMode('read');
    setNotice(message);
    window.scrollTo(0, 0);
    void queryClient.invalidateQueries({ queryKey: key });
  };

  if (query.isError && !record) {
    return <LoadProblem error={query.error} onRetry={() => void query.refetch()} />;
  }
  if (!record || !kind) return <p className="documenti__status">Caricamento…</p>;

  const draft = record.review?.state === 'DRAFT';
  if (mode === 'edit') {
    return (
      <EntryForm
        feature={feature}
        register={register}
        record={record}
        onSaved={() => updated(draft ? 'Bozza aggiornata.' : 'Rettifica salvata.')}
        onCancel={() => setMode('read')}
      />
    );
  }
  const filled = kind.fields
    .map((f) => ({ key: f.key, label: f.label, value: fieldValueLabel(f, record.data[f.key]) }))
    .filter((f) => f.value);
  return (
    <>
      {notice && (
        <p className="access__notice pratica__notice" role="status">
          {notice}
        </p>
      )}
      <section className="documenti-panel" aria-labelledby="voce">
        <h2 id="voce" className="documenti-panel__title module__wrap">
          {record.title}
        </h2>
        <p className="documenti-panel__meta">{record.kindLabel}</p>
        {record.review && !record.voided && (
          <p className="documenti-panel__meta">
            Stato: {REVIEW_STATE_LABELS[record.review.state]}
            {record.review.reasons.length > 0 && ` (${record.review.reasons.join(' · ')})`}
          </p>
        )}
        {record.review?.note && (
          <p className="documenti-panel__meta">Nota della revisione: {record.review.note}</p>
        )}
        {record.voided && (
          <p className="documenti-panel__meta">
            Annullata il {momentLabel(record.voided.at)}: {record.voided.reason}
          </p>
        )}
        <dl className="entry-fields">
          {filled.map((f) => (
            <div key={f.key}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
          {record.notify && (
            <div>
              <dt>{kind.notify ?? 'Da avvisare'}</dt>
              <dd>{record.notify.label}</dd>
            </div>
          )}
        </dl>
        <p className="documenti-panel__meta module__wrap">
          Scritta il {momentLabel(record.createdAt)}
          {record.mine ? ' da te' : record.author ? ` da ${record.author.email}` : ''}
          {record.dueDate ? ` · scade il ${dayLabel(record.dueDate)}` : ''}
        </p>
      </section>

      <section aria-labelledby="file-voce">
        <h2 id="file-voce" className="pratica__section">
          File allegati
        </h2>
        {record.attachments.length === 0 && <p className="documenti-note">Nessun file.</p>}
        {record.attachments.map((a) => (
          <FileOpener
            key={a.id}
            name={a.fileName}
            load={() => download(`${sectorFilePath('mobile', feature, id, a.id)}/download`)}
          >
            <span className="documenti-check__note">
              {momentLabel(a.createdAt)} · {sizeLabel(a.fileSize)}
            </span>
          </FileOpener>
        ))}
        {register.canManage && !record.voided && (
          <AddFile
            path={sectorFilePath('mobile', feature, id)}
            onAdded={() => updated('File aggiunto.')}
            onUncertain={() => void query.refetch()}
          />
        )}
      </section>

      {!record.voided &&
        (mode === 'void' ? (
          <VoidForm
            feature={feature}
            record={record}
            onDone={() => updated('Voce annullata: resta nel registro, con il suo storico.')}
            onCancel={() => setMode('read')}
          />
        ) : (
          <div className="file-opener__actions module__actions">
            {register.canManage && (
              <button
                type="button"
                className="documenti-back"
                onClick={() => {
                  setNotice(null);
                  setMode('edit');
                  window.scrollTo(0, 0);
                }}
              >
                {draft ? 'Completa la bozza' : 'Rettifica'}
              </button>
            )}
            {(register.canVoid ?? register.canManage) && (
              <button
                type="button"
                className="documenti-back"
                onClick={() => {
                  setNotice(null);
                  setMode('void');
                }}
              >
                Annulla la voce
              </button>
            )}
          </div>
        ))}
    </>
  );
}

/** Una foto o un PDF nella voce: parte appena scelto, come nella Mini App. */
function AddFile({
  path,
  onAdded,
  onUncertain,
}: {
  path: string;
  onAdded: () => void;
  onUncertain: () => void;
}) {
  const { api } = useSession();
  const [problem, setProblem] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return api<SectorRecord>(path, { method: 'POST', form });
    },
    onSuccess: onAdded,
    onError: (err) => {
      setProblem(
        uncertain(err)
          ? 'Non so se il file è arrivato: controlla qui sopra prima di mandarlo di nuovo.'
          : describeError(err),
      );
      if (uncertain(err)) onUncertain();
    },
  });
  const choose = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const wrong = fileProblem(file);
    setProblem(wrong);
    if (!wrong) send.mutate(file);
  };
  return (
    <>
      <div className="send__choices" aria-busy={send.isPending}>
        <label className="send__choice">
          Scatta una foto
          <input
            type="file"
            accept="image/*"
            capture="environment"
            disabled={send.isPending}
            onChange={(e) => choose(e.target)}
          />
        </label>
        <label className="send__choice">
          Scegli una foto o un PDF
          <input
            type="file"
            accept={FILE_TYPES}
            disabled={send.isPending}
            onChange={(e) => choose(e.target)}
          />
        </label>
      </div>
      {send.isPending && (
        <p className="documenti-note" role="status">
          Invio in corso: tieni aperta l’app…
        </p>
      )}
      {problem && (
        <p className="access__error" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

function VoidForm({
  feature,
  record,
  onDone,
  onCancel,
}: {
  feature: string;
  record: SectorRecord;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { api } = useSession();
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const voidIt = useMutation({
    mutationFn: () =>
      api<SectorRecord>(sectorVoidPath('mobile', feature, record.id), {
        method: 'POST',
        body: {
          reason: reason.trim(),
          ...(record.version ? { expectedVersion: record.version } : {}),
        },
      }),
    onSuccess: onDone,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const wrong = reasonProblem(reason, 'annullamento');
    setProblem(wrong);
    if (!wrong) voidIt.mutate();
  };
  return (
    <form className="entry-form documenti-panel" noValidate onSubmit={submit}>
      <h2 className="documenti-panel__title">Annulla la voce</h2>
      <p className="documenti-panel__meta">
        Non si cancella: resta nel registro come annullata, con i suoi file e il suo storico.
      </p>
      <fieldset disabled={voidIt.isPending}>
        <label>
          Motivo dell’annullamento *
          <textarea
            value={reason}
            rows={2}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        {(problem || voidIt.isError) && (
          <p className="access__error" role="alert">
            {problem ?? describeError(voidIt.error)}
          </p>
        )}
        <button type="submit" className="documenti-open">
          {voidIt.isPending ? 'Annullamento…' : 'Conferma l’annullamento'}
        </button>
        <button type="button" className="documenti-back" onClick={onCancel}>
          Lascia la voce com’è
        </button>
      </fieldset>
    </form>
  );
}
