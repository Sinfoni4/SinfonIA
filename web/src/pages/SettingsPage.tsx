import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';

import {
  contrastWithWhite,
  DEFAULT_BACKGROUND,
  isHexColor,
  isReadableBackground,
  miniAppPalette,
  MIN_CONTRAST_WITH_WHITE,
} from '../api/appearance';
import { describeError, type Me, allowsAll } from '../api/client';
import {
  daysLabel,
  DEFAULT_QUIET_HOURS,
  FREQUENCY_LABELS,
  hourLabel,
  ORGANIZATION_TYPE_LABELS,
  OVERDUE_DAY_CHOICES,
  REMINDER_DAY_CHOICES,
  type Frequency,
  type QuietHours,
  type Reminders,
  type Settings,
} from '../api/organization';
import { LogoCard } from '../components/LogoCard';
import { OwnFeaturesCard } from '../components/OwnFeaturesCard';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

const FREQUENCIES = Object.keys(FREQUENCY_LABELS) as Frequency[];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const DEFAULT_REMINDERS: Reminders = { days: [30, 15, 7, 1], overdueDays: [7], operators: false };

/** Adds or removes a day, keeping the farthest first. */
function toggleDay(days: number[], day: number, on: boolean): number[] {
  const next = on ? [...days.filter((d) => d !== day), day] : days.filter((d) => d !== day);
  return next.sort((a, b) => b - a);
}

const sameDays = (a: number[], b: number[]) =>
  a.length === b.length && a.every((d, i) => d === b[i]);

/** P12: name, scheduled export, look and functions of the organization; administrators only. */
export function SettingsPage({ me }: { me: Me }) {
  const { api, refreshMe } = useSession();
  const queryClient = useQueryClient();
  const manages = allowsAll(me, 'organization.manage');
  const [name, setName] = useState('');
  const [municipality, setMunicipality] = useState('');
  const [sector, setSector] = useState('');
  const [taxCode, setTaxCode] = useState('');
  const [vatNumber, setVatNumber] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [frequency, setFrequency] = useState<Frequency>('monthly');
  const [quiet, setQuiet] = useState<QuietHours>(DEFAULT_QUIET_HOURS);
  const [reminders, setReminders] = useState<Reminders>(DEFAULT_REMINDERS);

  const query = useQuery({
    queryKey: ['organization', me.current.orgId],
    queryFn: () => api<Settings>('/organization'),
    enabled: manages,
  });

  // The form starts from what is saved, and again after every save.
  useEffect(() => {
    if (!query.data) return;
    setName(query.data.name);
    setMunicipality(query.data.municipality ?? '');
    setSector(query.data.sector ?? '');
    setTaxCode(query.data.taxCode ?? '');
    setVatNumber(query.data.vatNumber ?? '');
    setEnabled(query.data.scheduledExport.enabled);
    setFrequency(query.data.scheduledExport.frequency);
    setQuiet(query.data.quietHours ?? DEFAULT_QUIET_HOURS);
    setReminders(query.data.reminders ?? DEFAULT_REMINDERS);
  }, [query.data]);

  const save = useMutation({
    mutationFn: () =>
      api<Settings>('/organization', {
        method: 'PATCH',
        body: {
          name: name.trim(),
          municipality: municipality.trim() || null,
          sector: sector.trim() || null,
          taxCode: taxCode.trim() || null,
          vatNumber: vatNumber.trim() || null,
          scheduledExport: { enabled, frequency },
          // Fase 2C: only to a backend that knows them.
          ...(query.data?.quietHours ? { quietHours: quiet } : {}),
          // Fase 2C-2: likewise.
          ...(query.data?.reminders ? { reminders } : {}),
        },
      }),
    onSuccess: async (data) => {
      queryClient.setQueryData(['organization', me.current.orgId], data);
      // The name is also in the header and in the choice of the organization.
      await refreshMe();
    },
  });

  if (!manages) {
    return (
      <>
        <h1>Impostazioni</h1>
        <p className="muted">
          Solo gli amministratori modificano le impostazioni dell&apos;azienda.
        </p>
      </>
    );
  }

  const saved = query.data;
  const changed =
    saved !== undefined &&
    (name.trim() !== saved.name ||
      municipality.trim() !== (saved.municipality ?? '') ||
      sector.trim() !== (saved.sector ?? '') ||
      taxCode.trim() !== (saved.taxCode ?? '') ||
      vatNumber.trim() !== (saved.vatNumber ?? '') ||
      enabled !== saved.scheduledExport.enabled ||
      frequency !== saved.scheduledExport.frequency ||
      (saved.quietHours !== undefined &&
        (quiet.enabled !== saved.quietHours.enabled ||
          quiet.from !== saved.quietHours.from ||
          quiet.to !== saved.quietHours.to)) ||
      (saved.reminders !== undefined &&
        (!sameDays(reminders.days, saved.reminders.days) ||
          !sameDays(reminders.overdueDays, saved.reminders.overdueDays) ||
          reminders.operators !== saved.reminders.operators)));
  const quietInvalid = quiet.enabled && quiet.from === quiet.to;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  return (
    <>
      <h1>Impostazioni</h1>
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      {saved && (
        <form className="card form" onSubmit={submit} aria-labelledby="settings-title">
          <h2 id="settings-title">Organizzazione</h2>
          <label htmlFor="org-name">Nome</label>
          <input
            id="org-name"
            maxLength={120}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              save.reset();
            }}
          />
          <label htmlFor="org-municipality">Comune</label>
          <input
            id="org-municipality"
            maxLength={80}
            value={municipality}
            onChange={(e) => {
              setMunicipality(e.target.value);
              save.reset();
            }}
          />
          <label htmlFor="org-sector">Settore</label>
          <input
            id="org-sector"
            maxLength={80}
            value={sector}
            placeholder="es. viticoltura, ortofrutta, allevamento"
            onChange={(e) => {
              setSector(e.target.value);
              save.reset();
            }}
          />
          <p className="muted">
            Nome, comune e settore sono gli unici dati che vedono le reti a cui l&apos;azienda
            aderisce.
          </p>
          <label htmlFor="org-tax-code">Codice fiscale / CUAA</label>
          <input
            id="org-tax-code"
            maxLength={40}
            value={taxCode}
            autoComplete="off"
            placeholder="16 caratteri (ditta individuale) o 11 cifre (società)"
            onChange={(e) => {
              setTaxCode(e.target.value);
              save.reset();
            }}
          />
          <label htmlFor="org-vat-number">Partita IVA</label>
          <input
            id="org-vat-number"
            maxLength={40}
            inputMode="numeric"
            value={vatNumber}
            autoComplete="off"
            placeholder="11 cifre"
            onChange={(e) => {
              setVatNumber(e.target.value);
              save.reset();
            }}
          />
          <p className="muted">
            Codice fiscale e partita IVA servono a identificare l&apos;azienda nelle pratiche e nei
            collegamenti con altri sistemi: le reti non li vedono.
          </p>
          <p>
            <strong>Tipo:</strong> {ORGANIZATION_TYPE_LABELS[saved.type]}{' '}
            <span className="muted">(lo cambia solo il gestore della piattaforma)</span>
          </p>

          <fieldset className="plain-fieldset">
            <legend>Export pianificato delle pratiche</legend>
            <label className="check">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => {
                  setEnabled(e.target.checked);
                  save.reset();
                }}
              />
              Attivo
            </label>
            <label htmlFor="org-frequency">Frequenza</label>
            <select
              id="org-frequency"
              value={frequency}
              disabled={!enabled}
              onChange={(e) => {
                setFrequency(e.target.value as Frequency);
                save.reset();
              }}
            >
              {FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {FREQUENCY_LABELS[f]}
                </option>
              ))}
            </select>
            <p className="muted">
              Il file arriva in chat solo agli amministratori che lo hanno scelto nella pagina
              Persone. Se cambi la frequenza, il prossimo invio può arrivare prima del solito.
            </p>
          </fieldset>

          {saved.reminders ? (
            <fieldset className="plain-fieldset">
              <legend>Promemoria delle scadenze</legend>
              <p className="muted">
                Arrivano dalle 8:00 alla persona della scadenza e agli amministratori. Il giorno
                della scadenza c&apos;è sempre; le scadenze informative non ne ricevono.
              </p>
              <fieldset className="plain-fieldset" aria-label="Giorni prima della scadenza">
                <legend>Prima della scadenza</legend>
                {REMINDER_DAY_CHOICES.map((day) => (
                  <label key={day} className="check">
                    <input
                      type="checkbox"
                      checked={reminders.days.includes(day)}
                      onChange={(e) => {
                        setReminders((r) => ({
                          ...r,
                          days: toggleDay(r.days, day, e.target.checked),
                        }));
                        save.reset();
                      }}
                    />
                    {daysLabel(day)} prima
                  </label>
                ))}
              </fieldset>
              <fieldset className="plain-fieldset" aria-label="Solleciti dopo la scadenza">
                <legend>Solleciti, se la scadenza resta aperta</legend>
                {OVERDUE_DAY_CHOICES.map((day) => (
                  <label key={day} className="check">
                    <input
                      type="checkbox"
                      checked={reminders.overdueDays.includes(day)}
                      onChange={(e) => {
                        setReminders((r) => ({
                          ...r,
                          overdueDays: toggleDay(r.overdueDays, day, e.target.checked),
                        }));
                        save.reset();
                      }}
                    />
                    {daysLabel(day)} dopo
                  </label>
                ))}
              </fieldset>
              <label className="check">
                <input
                  type="checkbox"
                  checked={reminders.operators}
                  onChange={(e) => {
                    setReminders((r) => ({ ...r, operators: e.target.checked }));
                    save.reset();
                  }}
                />
                Manda i solleciti anche agli operatori
              </label>
              <p className="muted">
                Un sollecito parte una volta sola per ogni giorno scelto, finché qualcuno chiude la
                scadenza.
              </p>
            </fieldset>
          ) : (
            <p>
              <strong>Promemoria delle scadenze:</strong> sempre attivi,{' '}
              {saved.reminderDays.join(', ')} giorni prima e il giorno stesso, dalle 8:00.
            </p>
          )}

          {saved.quietHours && (
            <fieldset className="plain-fieldset">
              <legend>Fascia di silenzio</legend>
              <label className="check">
                <input
                  type="checkbox"
                  checked={quiet.enabled}
                  onChange={(e) => {
                    setQuiet((q) => ({ ...q, enabled: e.target.checked }));
                    save.reset();
                  }}
                />
                Attiva
              </label>
              <label htmlFor="quiet-from">Dalle</label>
              <select
                id="quiet-from"
                value={quiet.from}
                disabled={!quiet.enabled}
                onChange={(e) => {
                  setQuiet((q) => ({ ...q, from: Number(e.target.value) }));
                  save.reset();
                }}
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {hourLabel(h)}
                  </option>
                ))}
              </select>
              <label htmlFor="quiet-to">Alle</label>
              <select
                id="quiet-to"
                value={quiet.to}
                disabled={!quiet.enabled}
                onChange={(e) => {
                  setQuiet((q) => ({ ...q, to: Number(e.target.value) }));
                  save.reset();
                }}
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {hourLabel(h)}
                  </option>
                ))}
              </select>
              <p className="muted">
                Gli avvisi automatici alle persone (promemoria, cambi di stato, richieste) che
                nascono in questa fascia, ora italiana, arrivano alla fine. Le risposte del bot e i
                webhook partono subito.
              </p>
              {quietInvalid && (
                <p className="error" role="alert">
                  L&apos;inizio e la fine devono essere diversi.
                </p>
              )}
            </fieldset>
          )}

          <button
            type="submit"
            disabled={!changed || quietInvalid || name.trim().length < 2 || save.isPending}
          >
            Salva
          </button>
          {save.isError && (
            <p className="error" role="alert">
              {describeError(save.error)}
            </p>
          )}
          {save.isSuccess && <p role="status">Impostazioni salvate.</p>}
        </form>
      )}
      {saved && <MiniAppLook orgId={me.current.orgId} saved={saved.miniAppBackground} />}
      {saved && <OwnFeaturesCard key={me.current.orgId} orgId={me.current.orgId} />}
    </>
  );
}

/**
 * How the Mini App and the web app for the phone look for the organization: the background and the
 * logo next to the name. Saved on their own, so the form above keeps what is being typed.
 */
function MiniAppLook({ orgId, saved }: { orgId: string; saved: string | null }) {
  const { api } = useSession();
  const [current, setCurrent] = useState<string | null>(saved);
  const [color, setColor] = useState(saved ?? DEFAULT_BACKGROUND);
  const save = useMutation({
    mutationFn: (value: string | null) =>
      api<Settings>('/organization', { method: 'PATCH', body: { miniAppBackground: value } }),
    onSuccess: (data) => {
      setCurrent(data.miniAppBackground);
      setColor(data.miniAppBackground ?? DEFAULT_BACKGROUND);
    },
  });
  const valid = isHexColor(color);
  const readable = isReadableBackground(color);
  const clean = color.trim().toLowerCase();
  const unchanged = clean === (current ?? DEFAULT_BACKGROUND);
  const palette = miniAppPalette(readable ? clean : current);
  const pick = (value: string) => {
    setColor(value);
    save.reset();
  };

  return (
    <>
      <section className="card form" aria-labelledby="background-title">
        <h2 id="background-title">Sfondo della Mini App e della web app</h2>
        <p className="muted">
          Lo stesso sfondo per la Mini App di Telegram e per la web app sul telefono, per tutte le
          persone dell&apos;organizzazione. Testi e icone restano bianchi, quindi serve un colore
          scuro: per esempio un marrone terra o un blu istituzionale.
        </p>
        <label htmlFor="background-hex">Colore</label>
        <span className="color-field">
          <input
            type="color"
            aria-label="Scegli il colore"
            value={valid ? clean : DEFAULT_BACKGROUND}
            onChange={(e) => pick(e.target.value)}
          />
          <input
            id="background-hex"
            maxLength={7}
            value={color}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => pick(e.target.value)}
          />
        </span>
        {!valid && (
          <p className="error">Scrivi il colore nel formato #RRGGBB, per esempio #5A3E2B.</p>
        )}
        {valid && !readable && (
          <p className="error" role="alert">
            Troppo chiaro: i testi bianchi non si leggerebbero (contrasto{' '}
            {contrastWithWhite(clean).toFixed(1).replace('.', ',')}:1, ne serve almeno{' '}
            {String(MIN_CONTRAST_WITH_WHITE).replace('.', ',')}:1). Scegli un colore più scuro.
          </p>
        )}
        <div
          className="miniapp-preview"
          style={{ background: palette['--ma-bg'] }}
          aria-hidden="true"
        >
          <strong>Buongiorno</strong>
          <span className="miniapp-preview-card" style={{ background: palette['--ma-card'] }}>
            Pratiche
          </span>
          <span className="miniapp-preview-button" style={{ color: palette['--ma-bg'] }}>
            Manda un documento
          </span>
        </div>
        <span className="actions">
          <button
            type="button"
            disabled={!readable || unchanged || save.isPending}
            onClick={() => save.mutate(clean)}
          >
            Salva il colore
          </button>
          {current && (
            <button
              type="button"
              className="secondary"
              disabled={save.isPending}
              onClick={() => save.mutate(null)}
            >
              Torna al grigio predefinito
            </button>
          )}
        </span>
        {save.isError && (
          <p className="error" role="alert">
            {describeError(save.error)}
          </p>
        )}
        {save.isSuccess && (
          <p className="notice" role="status">
            Colore salvato: le persone lo vedono alla prossima apertura.
          </p>
        )}
      </section>
      <LogoCard
        path="/organization/logo"
        queryKey={['organization', orgId, 'logo']}
        invalidate={['organization', orgId, 'logo']}
        background={current}
      />
    </>
  );
}
