import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import { describeError, type Me, allowsAll } from '../api/client';
import {
  EMPTY_EQUIPMENT,
  EMPTY_OPERATOR,
  EQUIPMENT_KIND_LABELS,
  equipmentBody,
  equipmentForm,
  licenseText,
  operatorBody,
  operatorForm,
  type Equipment,
  type EquipmentForm,
  type EquipmentKind,
  type FieldOperator,
  type OperatorChoices,
  type OperatorForm,
} from '../api/equipment';
import { italianDate } from '../api/land';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

const KINDS = Object.keys(EQUIPMENT_KIND_LABELS) as EquipmentKind[];

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeError(error)}
    </p>
  );
}

/** Fase 4A-2: the equipment and the operators of the field book of a company. */
export function EquipmentPage({ me }: { me: Me }) {
  const canManage = allowsAll(me, 'field_book.manage');
  return (
    <>
      <p>
        <Link to="/settore/field_book">← Quaderno di campagna</Link>
      </p>
      <h1>Attrezzature e operatori</h1>
      <p className="muted">
        Nel trattamento operatore e attrezzatura si scelgono da qui. La scadenza del controllo
        funzionale diventa una scadenza con i promemoria dell&apos;azienda; il patentino
        dell&apos;operatore è una voce del registro «Abilitazioni e patentini».
      </p>
      <EquipmentSection canManage={canManage} />
      <OperatorsSection canManage={canManage} />
    </>
  );
}

function EquipmentSection({ canManage }: { canManage: boolean }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['equipment'], queryFn: () => api<Equipment[]>('/equipment') });
  const [form, setForm] = useState<EquipmentForm>(EMPTY_EQUIPMENT);
  const [editing, setEditing] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<string | null>(null);
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['equipment'] });
    await queryClient.invalidateQueries({ queryKey: ['deadlines'] });
  };
  const save = useMutation({
    mutationFn: () =>
      api(editing ? `/equipment/${editing}` : '/equipment', {
        method: editing ? 'PATCH' : 'POST',
        body: equipmentBody(form),
      }),
    onSuccess: async () => {
      setForm(EMPTY_EQUIPMENT);
      setEditing(null);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (id: string) => api(`/equipment/${id}/archive`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      setArchiving(null);
      await refresh();
    },
  });
  const set = (key: keyof EquipmentForm, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    save.reset();
  };
  const rows = list.data ?? [];
  return (
    <section aria-labelledby="equipment-title">
      <h2 id="equipment-title">Attrezzature</h2>
      {list.isError && <Problem error={list.error} />}
      {list.data && rows.length === 0 && <p className="muted">Nessuna attrezzatura.</p>}
      {rows.length > 0 && (
        <table className="list cards" aria-label="Attrezzature">
          <thead>
            <tr>
              <th>Attrezzatura</th>
              <th>Tipo</th>
              <th>Controllo funzionale</th>
              {canManage && <th>Azioni</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id}>
                <td data-label="Attrezzatura">
                  {e.name}
                  {e.identifier && <span className="muted"> · {e.identifier}</span>}
                </td>
                <td data-label="Tipo">{EQUIPMENT_KIND_LABELS[e.kind]}</td>
                <td data-label="Controllo funzionale">
                  {e.functionalCheckDue
                    ? `${e.checkExpired ? 'scaduto il' : 'valido fino al'} ${italianDate(e.functionalCheckDue)}`
                    : '—'}
                </td>
                {canManage && (
                  <td data-label="Azioni">
                    <div className="actions">
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          setEditing(e.id);
                          setForm(equipmentForm(e));
                        }}
                      >
                        Modifica
                      </button>
                      {archiving === e.id ? (
                        <>
                          <button
                            type="button"
                            className="danger"
                            disabled={archive.isPending}
                            onClick={() => archive.mutate(e.id)}
                          >
                            Sì, archivia
                          </button>
                          <button type="button" className="link" onClick={() => setArchiving(null)}>
                            Annulla
                          </button>
                        </>
                      ) : (
                        <button type="button" className="link" onClick={() => setArchiving(e.id)}>
                          Archivia
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {archive.isError && <Problem error={archive.error} />}
      {canManage && (
        <form
          className="card form"
          aria-labelledby="equipment-form-title"
          onSubmit={(ev: FormEvent) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <h3 id="equipment-form-title">
            {editing ? "Modifica l'attrezzatura" : 'Nuova attrezzatura'}
          </h3>
          <label htmlFor="equipment-name">Nome</label>
          <input
            id="equipment-name"
            maxLength={120}
            value={form.name}
            onChange={(e) => set('name', e.target.value)}
          />
          <label htmlFor="equipment-kind">Tipo</label>
          <select
            id="equipment-kind"
            value={form.kind}
            onChange={(e) => set('kind', e.target.value)}
          >
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {EQUIPMENT_KIND_LABELS[k]}
              </option>
            ))}
          </select>
          <label htmlFor="equipment-identifier">Targa o matricola (facoltativa)</label>
          <input
            id="equipment-identifier"
            maxLength={60}
            value={form.identifier}
            onChange={(e) => set('identifier', e.target.value)}
          />
          <label htmlFor="equipment-due">Scadenza del controllo funzionale (facoltativa)</label>
          <input
            id="equipment-due"
            type="date"
            value={form.functionalCheckDue}
            onChange={(e) => set('functionalCheckDue', e.target.value)}
          />
          <label htmlFor="equipment-notes">Note</label>
          <textarea
            id="equipment-notes"
            rows={2}
            maxLength={1000}
            value={form.notes}
            onChange={(e) => set('notes', e.target.value)}
          />
          <span className="actions">
            <button type="submit" disabled={!form.name.trim() || save.isPending}>
              {editing ? "Salva l'attrezzatura" : "Aggiungi l'attrezzatura"}
            </button>
            {editing && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setEditing(null);
                  setForm(EMPTY_EQUIPMENT);
                }}
              >
                Annulla
              </button>
            )}
          </span>
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
    </section>
  );
}

function OperatorsSection({ canManage }: { canManage: boolean }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ['operators'],
    queryFn: () => api<FieldOperator[]>('/operators'),
  });
  const choices = useQuery({
    queryKey: ['operators', 'choices'],
    queryFn: () => api<OperatorChoices>('/operators/choices'),
    enabled: canManage,
  });
  const [form, setForm] = useState<OperatorForm>(EMPTY_OPERATOR);
  const [editing, setEditing] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['operators'] });
  const save = useMutation({
    mutationFn: () =>
      api(editing ? `/operators/${editing}` : '/operators', {
        method: editing ? 'PATCH' : 'POST',
        body: operatorBody(form),
      }),
    onSuccess: async () => {
      setForm(EMPTY_OPERATOR);
      setEditing(null);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (id: string) => api(`/operators/${id}/archive`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      setArchiving(null);
      await refresh();
    },
  });
  const set = (key: keyof OperatorForm, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    save.reset();
  };
  const rows = list.data ?? [];
  const licenses = choices.data?.licenses ?? [];
  const people = choices.data?.people ?? [];
  return (
    <section aria-labelledby="operators-title">
      <h2 id="operators-title">Operatori</h2>
      {list.isError && <Problem error={list.error} />}
      {list.data && rows.length === 0 && <p className="muted">Nessun operatore.</p>}
      {rows.length > 0 && (
        <table className="list cards" aria-label="Operatori">
          <thead>
            <tr>
              <th>Operatore</th>
              <th>Patentino</th>
              {canManage && <th>Azioni</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.id}>
                <td data-label="Operatore">
                  {o.name}
                  {o.notes && <span className="muted"> · {o.notes}</span>}
                </td>
                <td data-label="Patentino">{licenseText(o)}</td>
                {canManage && (
                  <td data-label="Azioni">
                    <div className="actions">
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          setEditing(o.id);
                          setForm(operatorForm(o));
                        }}
                      >
                        Modifica
                      </button>
                      {archiving === o.id ? (
                        <>
                          <button
                            type="button"
                            className="danger"
                            disabled={archive.isPending}
                            onClick={() => archive.mutate(o.id)}
                          >
                            Sì, archivia
                          </button>
                          <button type="button" className="link" onClick={() => setArchiving(null)}>
                            Annulla
                          </button>
                        </>
                      ) : (
                        <button type="button" className="link" onClick={() => setArchiving(o.id)}>
                          Archivia
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {archive.isError && <Problem error={archive.error} />}
      {canManage && (
        <form
          className="card form"
          aria-labelledby="operator-form-title"
          onSubmit={(ev: FormEvent) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <h3 id="operator-form-title">{editing ? "Modifica l'operatore" : 'Nuovo operatore'}</h3>
          <label htmlFor="operator-name">Nome</label>
          <input
            id="operator-name"
            maxLength={120}
            value={form.name}
            onChange={(e) => set('name', e.target.value)}
          />
          <label htmlFor="operator-person">Persona in SinfonIA (facoltativa)</label>
          <select
            id="operator-person"
            value={form.userId}
            onChange={(e) => set('userId', e.target.value)}
          >
            <option value="">nessuna</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <label htmlFor="operator-license">Patentino prodotti fitosanitari</label>
          <select
            id="operator-license"
            value={form.licenseRecordId}
            onChange={(e) => set('licenseRecordId', e.target.value)}
          >
            <option value="">nessuno</option>
            {licenses.map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}
                {l.expiresOn ? ` · scade il ${italianDate(l.expiresOn)}` : ''}
              </option>
            ))}
          </select>
          {choices.data && licenses.length === 0 && (
            <p className="muted">
              Nessun patentino nel registro «Abilitazioni e patentini»: aggiungilo lì, poi collegalo
              qui.
            </p>
          )}
          <label htmlFor="operator-notes">Note</label>
          <textarea
            id="operator-notes"
            rows={2}
            maxLength={1000}
            value={form.notes}
            onChange={(e) => set('notes', e.target.value)}
          />
          <span className="actions">
            <button type="submit" disabled={!form.name.trim() || save.isPending}>
              {editing ? "Salva l'operatore" : "Aggiungi l'operatore"}
            </button>
            {editing && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setEditing(null);
                  setForm(EMPTY_OPERATOR);
                }}
              >
                Annulla
              </button>
            )}
          </span>
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
    </section>
  );
}
