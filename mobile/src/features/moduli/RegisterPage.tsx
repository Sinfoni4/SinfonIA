import { useState } from 'react';
import { Link } from 'react-router';

import { ModuleScreen, registerKey } from './ModuleScreen';

import { dayLabel, allowsAll } from '@/api/practices';
import {
  REVIEW_STATE_LABELS,
  sectorRecordsQuery,
  type SectorRecord,
  type SectorRegisterPage,
} from '@/api/sector';
import { ListState, useList, useSettled } from '@/features/documenti/lists';
import { useMe } from '@/session/session';

/** Quando è successa, o quando scade. */
function whenLabel(r: SectorRecord): string | null {
  if (r.dueDate) {
    if (r.daysLeft !== null && r.daysLeft < 0) return `Scaduta il ${dayLabel(r.dueDate)}`;
    return `Scade il ${dayLabel(r.dueDate)}`;
  }
  return r.occurredOn ? dayLabel(r.occurredOn) : null;
}

/** Le voci di un registro: la persona vede le proprie, i responsabili tutte. */
export function RegisterPage() {
  return (
    <ModuleScreen title={(label) => label} backTo={() => '/'}>
      {(register, feature) => <Entries key={feature} register={register} feature={feature} />}
    </ModuleScreen>
  );
}

function Entries({ register, feature }: { register: SectorRegisterPage; feature: string }) {
  const me = useMe();
  const { orgId } = me.current;
  const seesAll = allowsAll(me, `${feature}.read`);
  const [text, setText] = useState('');
  const search = useSettled(text);
  const list = useList<SectorRecord>(
    [...registerKey(orgId, feature), 'entries', search],
    sectorRecordsQuery('mobile', feature, { limit: 20, search }),
    true,
  );
  return (
    <>
      <p className="documenti__subtitle">{register.feature.description}</p>
      {register.canManage && (
        <Link className="documenti-open module__link" to={`/moduli/${feature}/nuova`}>
          Nuova voce
        </Link>
      )}
      <label className="documenti-search">
        <span className="documenti__sr-only">Cerca una voce</span>
        <input
          type="search"
          value={text}
          maxLength={100}
          autoComplete="off"
          placeholder="Cerca una voce"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {list.items.length > 0 && (
        <ul className="documenti-list" aria-label="Voci">
          {list.items.map((r) => (
            <li key={r.id}>
              <Link className="documenti-card module__entry" to={`/moduli/${feature}/${r.id}`}>
                <span className="documenti-card__title">{r.title}</span>
                <span className="documenti-card__meta">
                  {[
                    r.kindLabel,
                    whenLabel(r),
                    r.review && REVIEW_STATE_LABELS[r.review.state],
                    seesAll && !r.mine && r.author?.email,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <ListState
        list={list}
        empty={
          search
            ? 'Nessuna voce corrisponde.'
            : register.canManage
              ? 'Nessuna voce: aggiungi la prima.'
              : 'Nessuna voce da mostrare.'
        }
      />
    </>
  );
}
