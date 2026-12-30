import { useQueryClient } from '@tanstack/react-query';
import { Camera, FileText, Folder, Image, Sparkles, SquareStack } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';

import { describeError, featureOn } from '@/api/http';
import { allows, canSend, PRACTICE_STATES, sizeLabel, type Practice } from '@/api/practices';
import { fileProblem, isDuplicate, PHOTO_TYPES, uncertain } from '@/api/send-file';
import { ModalDialog } from '@/design-system/ModalDialog';
import { ListState, useList, useSettled } from '@/features/documenti/lists';
import { documentsViewKey, START_VIEW } from '@/features/documenti/view';
import { PhotoButton } from '@/features/fotocamera/PhotoButton';
import { readyFile } from '@/features/moduli/upright';
import { useSend } from '@/lib/useSend';
import { useMe, useSession } from '@/session/session';

/** Dove va il file: nell'archivio dell'organizzazione o in una pratica. */
type Destination = { practice: Pick<Practice, 'id' | 'name'> | null };

/** «Mostra a SinfonIA»: una foto o un file, e solo dopo la scelta esplicita di dove mandarlo. */
export function ShowSheet({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const { orgId } = me.current;
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);

  const send = useSend({
    mutationFn: (input: { file: File; to: Destination; again: boolean }) => {
      const form = new FormData();
      form.append('file', input.file);
      const path = input.to.practice
        ? `/practices/${input.to.practice.id}/attachments`
        : '/documents';
      return api<unknown>(`${path}${input.again ? '?allowDuplicate=true' : ''}`, {
        method: 'POST',
        form,
      });
    },
    // Anche dopo un esito incerto: il file può essere arrivato.
    onSettled: () => queryClient.invalidateQueries({ queryKey: [orgId] }),
  });
  const to = send.variables?.to;
  const lost = send.isError && uncertain(send.error);

  // A ogni passo il lettore di schermo riparte dal titolo.
  const step = send.isSuccess ? 'done' : !file ? 'choose' : picking ? 'practice' : 'where';
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else title.current?.focus();
  }, [step]);

  const choose = (input: HTMLInputElement) => {
    const chosen = input.files?.[0];
    // Così si può scegliere di nuovo lo stesso file.
    input.value = '';
    if (chosen) take(chosen);
  };
  const take = (chosen: File) => {
    setProblem(null);
    setPreparing(true);
    void readyFile(chosen).then((ready) => {
      setPreparing(false);
      const wrong = fileProblem(ready);
      setProblem(wrong);
      if (!wrong) setFile(ready);
    });
  };
  const restart = () => {
    send.reset();
    setFile(null);
    setProblem(null);
    setPicking(false);
  };
  const submit = (destination: Destination, again = false) =>
    file && send.mutate({ file, to: destination, again });
  const openFiles = () =>
    queryClient.setQueryData(documentsViewKey(orgId), { ...START_VIEW, tab: 'files' });

  const where = to && (
    <Link
      className="documenti-open"
      replace
      to={to.practice ? `/pratiche/${to.practice.id}` : '/documenti'}
      onClick={to.practice ? undefined : openFiles}
    >
      {to.practice ? 'Apri la pratica' : 'Vedi i file'}
    </Link>
  );

  const titles = {
    choose: 'Mostra a SinfonIA',
    where: 'Che cosa ne faccio?',
    practice: 'In quale pratica?',
    done: 'Documento inviato',
  };
  return (
    <ModalDialog
      labelledBy="mostra-titolo"
      variant="sheet"
      locked={send.isPending}
      onClose={onClose}
    >
      <div className="modal__head">
        <h2 id="mostra-titolo" ref={title} tabIndex={-1} className="modal__title">
          {titles[step]}
        </h2>
        <button type="button" className="modal__close" disabled={send.isPending} onClick={onClose}>
          {step === 'done' ? 'Chiudi' : 'Annulla'}
        </button>
      </div>

      {step === 'choose' && (
        <>
          <div className="choices">
            <PhotoButton className="choices__item" onPhoto={take}>
              <Camera size={22} aria-hidden />
              <span className="choices__text">Scatta una foto</span>
            </PhotoButton>
            <Picker icon={<Image size={22} aria-hidden />} label="Scegli una foto">
              <input type="file" accept={PHOTO_TYPES} onChange={(e) => choose(e.target)} />
            </Picker>
            <Picker icon={<FileText size={22} aria-hidden />} label="Carica un file" note="PDF">
              <input type="file" accept="application/pdf" onChange={(e) => choose(e.target)} />
            </Picker>
          </div>
          {preparing && (
            <p className="modal__note" role="status">
              Preparo la foto…
            </p>
          )}
          {problem && (
            <p className="access__error" role="alert">
              {problem}
            </p>
          )}
          <p className="modal__note">Al massimo 10 MB. Prima di inviare scegli dove mandarlo.</p>
        </>
      )}

      {file && step !== 'done' && !lost && (
        <Preview file={file} sent={send.isPending || send.isError} small={picking} />
      )}

      {step === 'where' && !lost && (
        <div className="choices">
          {allows(me, 'document.create') && (
            <Destination
              icon={<FileText size={22} aria-hidden />}
              label="Archivia nei Documenti"
              note="Resta nell’archivio dell’organizzazione, da verificare"
              disabled={send.isPending}
              onClick={() => submit({ practice: null })}
            />
          )}
          {allows(me, 'attachment.create') && (
            <Destination
              icon={<Folder size={22} aria-hidden />}
              label="Manda in una pratica"
              note="Scegli tra le tue pratiche aperte"
              disabled={send.isPending}
              onClick={() => {
                send.reset();
                setPicking(true);
              }}
            />
          )}
          {featureOn(me, 'ai_chat') && (
            <Soon icon={<Sparkles size={22} aria-hidden />} label="Analizza con l’assistente" />
          )}
          <Soon icon={<SquareStack size={22} aria-hidden />} label="Usa in un modulo" />
        </div>
      )}

      {step === 'practice' && !lost && (
        <PracticePicker
          disabled={send.isPending}
          onPick={(practice) => submit({ practice: { id: practice.id, name: practice.name } })}
        />
      )}

      {send.isPending && (
        <p className="modal__note" role="status">
          Invio e lettura in corso: tieni aperta l’app…
        </p>
      )}
      {send.isError && (
        <p className="access__error" role="alert">
          {lost
            ? 'Non so se il documento è arrivato: controlla prima di mandarlo di nuovo.'
            : describeError(send.error)}
        </p>
      )}
      {lost && where}
      {isDuplicate(send.error) && to && (
        <button type="button" className="documenti-open" onClick={() => submit(to, true)}>
          Manda comunque
        </button>
      )}

      {step === 'done' && (
        <>
          <p className="modal__note" role="status">
            {to?.practice
              ? `È nella pratica «${to.practice.name}».`
              : 'È nei Documenti, tra i file da verificare.'}
          </p>
          {where}
        </>
      )}
      {file && !send.isPending && (
        <button
          type="button"
          className="documenti-back"
          onClick={
            step === 'practice' && !lost
              ? () => {
                  send.reset();
                  setPicking(false);
                }
              : restart
          }
        >
          {step === 'practice' && !lost
            ? 'Indietro'
            : step === 'done' || lost
              ? 'Mostra altro'
              : 'Scegli un altro file'}
        </button>
      )}
    </ModalDialog>
  );
}

function Picker(props: { icon: ReactNode; label: string; note?: string; children: ReactNode }) {
  return (
    <label className="choices__item">
      {props.icon}
      <span className="choices__text">
        {props.label}
        {props.note && <small>{props.note}</small>}
      </span>
      {props.children}
    </label>
  );
}

function Destination(props: {
  icon: ReactNode;
  label: string;
  note: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="choices__item"
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.icon}
      <span className="choices__text">
        {props.label}
        <small>{props.note}</small>
      </span>
    </button>
  );
}

/** Dichiarata, non finta: non è un pulsante perché non fa ancora nulla. */
function Soon({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <p className="choices__item choices__item--soon" style={{ margin: 0 }}>
      {icon}
      <span className="choices__text">
        {label}
        <small>Non ancora disponibile</small>
      </span>
    </p>
  );
}

/** La foto scelta, letta dal telefono: finché non si sceglie dove, non è partito nulla. */
function Preview({ file, sent, small }: { file: File; sent: boolean; small: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file.type.startsWith('image/')) return;
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => {
      URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [file]);
  return (
    <>
      {url && !small && <img className="show-preview" src={url} alt="La foto scelta" />}
      <p className="modal__note">
        {file.name} ({sizeLabel(file.size)}){!sent && '. Per ora è solo su questo telefono.'}
      </p>
    </>
  );
}

function PracticePicker({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (practice: Practice) => void;
}) {
  const me = useMe();
  const [text, setText] = useState('');
  const search = useSettled(text);
  const { orgId } = me.current;
  const query = new URLSearchParams({
    limit: '20',
    sortBy: 'updatedAt',
    userId: me.userId,
    ...(search ? { search } : {}),
  });
  const { query: list, items } = useList<Practice>(
    [orgId, 'practices', 'invio', search],
    `/practices?${query.toString()}`,
    true,
  );
  const open = items.filter((p) => canSend(p, me));
  return (
    <>
      <label className="documenti-search">
        <span className="documenti__sr-only">Cerca una pratica</span>
        <input
          type="search"
          value={text}
          maxLength={200}
          autoComplete="off"
          placeholder="Cerca una pratica"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <ul className="choices" aria-label="Pratiche aperte">
        {open.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className="choices__item"
              disabled={disabled}
              onClick={() => onPick(p)}
            >
              <Folder size={20} strokeWidth={1.7} aria-hidden />
              <span className="choices__text">
                {p.name}
                <small>{PRACTICE_STATES[p.status]}</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {items.length > 0 && open.length === 0 && (
        <p className="modal__note" role="status">
          {list.hasNextPage
            ? 'Tra le più recenti nessuna può ricevere documenti da te.'
            : 'Nessuna pratica aperta può ricevere documenti da te.'}
        </p>
      )}
      <ListState
        list={{ query: list, items }}
        empty={search ? 'Nessuna pratica corrisponde.' : 'Non hai pratiche aperte.'}
      />
    </>
  );
}
