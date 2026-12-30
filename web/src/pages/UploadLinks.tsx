import { useQuery, useQueryClient } from '@tanstack/react-query';
import qrcode from 'qrcode-generator';
import { useMemo, useState, type FormEvent } from 'react';

import { describeError } from '../api/client';
import { isoToItalian } from '../api/compliance';
import {
  LINK_DAYS,
  LINK_FILES,
  LINK_STATE_LABELS,
  uploadLinkAddress,
  uploadLinksQuery,
  type LinkTarget,
  type UploadLink,
} from '../api/uploadLinks';
import { useSession } from '../session/session';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { useMutation } from '@/hooks/use-mutation';

/**
 * The QR of an address, drawn as SVG from the matrix of the library: no markup is generated
 * elsewhere and inserted, and the address never leaves the browser.
 */
export function QrCode({
  value,
  size = 180,
  label = 'QR del link di caricamento',
}: {
  value: string;
  size?: number;
  label?: string;
}) {
  const cells = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(value);
    qr.make();
    const count = qr.getModuleCount();
    const dark: Array<[number, number]> = [];
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) if (qr.isDark(row, col)) dark.push([col, row]);
    }
    return { count, dark };
  }, [value]);
  const margin = 2;
  const side = cells.count + margin * 2;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${side} ${side}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      style={{ background: '#fff' }}
    >
      <path
        fill="#000"
        d={cells.dark.map(([x, y]) => `M${x + margin},${y + margin}h1v1h-1z`).join('')}
      />
    </svg>
  );
}

/**
 * Fase b: the links of one practice or entry for external people. The address (with its token)
 * is shown only right after it is made: copy it or show the QR then; later the link can only be
 * followed and revoked.
 */
export function UploadLinksBox({ target, title }: { target: LinkTarget; title: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const key = ['upload-links', target];
  const links = useQuery({
    queryKey: key,
    queryFn: () => api<UploadLink[]>(uploadLinksQuery(target)),
  });
  const [label, setLabel] = useState('');
  const [message, setMessage] = useState('');
  const [days, setDays] = useState(7);
  const [maxFiles, setMaxFiles] = useState(10);
  const [fresh, setFresh] = useState<{ link: UploadLink; address: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const create = useMutation({
    mutationFn: () =>
      api<{ link: UploadLink; token: string }>('/upload-links', {
        method: 'POST',
        body: { target, label: label.trim(), message: message.trim() || null, days, maxFiles },
      }),
    onSuccess: async (created) => {
      setFresh({
        link: created.link,
        address: uploadLinkAddress(window.location.origin, created.token),
      });
      setCopied(false);
      setLabel('');
      setMessage('');
      await queryClient.invalidateQueries({ queryKey: ['upload-links'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api<UploadLink>(`/upload-links/${id}/revoke`, { method: 'POST' }),
    onSuccess: async (link) => {
      if (fresh?.link.id === link.id) setFresh(null);
      await queryClient.invalidateQueries({ queryKey: ['upload-links'] });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (label.trim().length >= 2) create.mutate();
  };
  const copy = async () => {
    if (!fresh) return;
    try {
      await navigator.clipboard.writeText(fresh.address);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const idOf = (name: string) =>
    `${name}-${target.kind === 'practice' ? target.practiceId : target.recordId}`;

  return (
    <section className="card flex flex-col gap-3" aria-labelledby={idOf('links-title')}>
      <h2 id={idOf('links-title')} className="m-0 text-lg font-semibold">
        Link di caricamento
      </h2>
      <p className="m-0 text-muted-foreground">
        Un link (o il suo QR) per chi non ha un account, per esempio il commercialista o un
        fornitore: manda i file per «{title}». Arrivano nell’archivio in «Da smistare», con questa
        destinazione già proposta, e si confermano con un clic.
      </p>

      {fresh && (
        <div className="notice flex flex-col gap-2" role="status">
          <strong>Link per «{fresh.link.label}» pronto.</strong>
          <span>
            Si vede solo ora: copialo o fai inquadrare il QR. Vale fino al{' '}
            {isoToItalian(fresh.link.expiresAt.slice(0, 10))}, per {fresh.link.maxFiles} file.
          </span>
          <div className="flex flex-wrap items-center gap-4">
            <QrCode value={fresh.address} />
            <div className="flex min-w-0 flex-col gap-2">
              <Input readOnly value={fresh.address} aria-label="Indirizzo del link" />
              <div className="flex gap-2">
                <Button type="button" onClick={() => void copy()}>
                  Copia link
                </Button>
                <Button type="button" variant="outline" onClick={() => setFresh(null)}>
                  Chiudi
                </Button>
              </div>
              {copied && <span className="text-sm">Link copiato.</span>}
            </div>
          </div>
        </div>
      )}

      <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
        <div className="flex flex-col gap-1">
          <Label htmlFor={idOf('link-label')}>Per chi è</Label>
          <Input
            id={idOf('link-label')}
            value={label}
            maxLength={80}
            placeholder="Es. Studio Rossi"
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        <div className="flex min-w-60 flex-1 flex-col gap-1">
          <Label htmlFor={idOf('link-message')}>Messaggio (facoltativo)</Label>
          <Input
            id={idOf('link-message')}
            value={message}
            maxLength={500}
            placeholder="Es. Carica le fatture di dicembre"
            onChange={(e) => setMessage(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={idOf('link-days')}>Scade tra</Label>
          <NativeSelect
            id={idOf('link-days')}
            value={String(days)}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {LINK_DAYS.map((d) => (
              <option key={d} value={d}>
                {d === 1 ? '1 giorno' : `${d} giorni`}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={idOf('link-files')}>File al massimo</Label>
          <NativeSelect
            id={idOf('link-files')}
            value={String(maxFiles)}
            onChange={(e) => setMaxFiles(Number(e.target.value))}
          >
            {LINK_FILES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit" disabled={label.trim().length < 2 || create.isPending}>
          Crea link
        </Button>
      </form>
      {create.isError && (
        <p className="error m-0" role="alert">
          {describeError(create.error)}
        </p>
      )}
      {revoke.isError && (
        <p className="error m-0" role="alert">
          {describeError(revoke.error)}
        </p>
      )}
      {links.isError && (
        <p className="error m-0" role="alert">
          {describeError(links.error)}
        </p>
      )}
      {links.data && links.data.length > 0 && (
        <ul className="m-0 flex flex-col gap-2 p-0" aria-label="Link creati">
          {links.data.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
              <strong>{l.label}</strong>
              <Badge variant={l.state === 'active' ? 'secondary' : 'outline'}>
                {LINK_STATE_LABELS[l.state]}
              </Badge>
              <span className="text-sm text-muted-foreground">
                {l.filesReceived} di {l.maxFiles} file · fino al{' '}
                {isoToItalian(l.expiresAt.slice(0, 10))}
                {l.createdBy ? ` · da ${l.createdBy.label}` : ''}
              </span>
              {l.state === 'active' && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(l.id)}
                >
                  Revoca
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
