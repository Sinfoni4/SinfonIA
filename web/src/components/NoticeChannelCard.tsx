import { useQuery, useQueryClient } from '@tanstack/react-query';

import { describeError } from '../api/client';
import { NOTICE_CHANNEL_LABELS, type NoticeChannel } from '../api/organization';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

const CHANNELS = Object.keys(NOTICE_CHANNEL_LABELS) as NoticeChannel[];
const QUERY_KEY = ['me', 'notice-channel'];

/**
 * Fase 2C-2: where one's automatic notices go when both Telegram and WhatsApp are linked. Hidden
 * when the backend does not know it yet.
 */
export function NoticeChannelCard() {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => api<{ channel: NoticeChannel }>('/me/notice-channel'),
    retry: false,
  });
  const save = useMutation({
    mutationFn: (channel: NoticeChannel) =>
      api<{ channel: NoticeChannel }>('/me/notice-channel', { method: 'PUT', body: { channel } }),
    onSuccess: (data) => queryClient.setQueryData(QUERY_KEY, data),
  });

  if (!query.data) return null;
  const current = query.data.channel;

  return (
    <section className="card form" aria-labelledby="notice-channel-title">
      <h2 id="notice-channel-title">Dove ricevere gli avvisi</h2>
      <p className="muted">
        Promemoria, cambi di stato delle pratiche e richieste di documenti. La scelta conta solo se
        hai collegato sia Telegram sia WhatsApp: se il canale scelto non è collegato, gli avvisi
        arrivano sull&apos;altro.
      </p>
      <fieldset className="plain-fieldset" disabled={save.isPending}>
        <legend className="visually-hidden">Canale degli avvisi</legend>
        {CHANNELS.map((channel) => (
          <label key={channel} className="check">
            <input
              type="radio"
              name="notice-channel"
              value={channel}
              checked={current === channel}
              onChange={() => save.mutate(channel)}
            />
            {NOTICE_CHANNEL_LABELS[channel]}
          </label>
        ))}
      </fieldset>
      {save.isError && (
        <p className="error" role="alert">
          {describeError(save.error)}
        </p>
      )}
      {save.isSuccess && <p role="status">Scelta salvata.</p>}
    </section>
  );
}
