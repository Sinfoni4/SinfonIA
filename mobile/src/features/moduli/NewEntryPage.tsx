import { Navigate, useNavigate } from 'react-router';

import { EntryForm } from './EntryForm';
import { ModuleScreen } from './ModuleScreen';

export function NewEntryPage() {
  const navigate = useNavigate();
  return (
    <ModuleScreen
      title={(label) => `Nuova voce: ${label}`}
      backTo={(feature) => `/moduli/${feature}`}
    >
      {(register, feature) =>
        register.canManage ? (
          <EntryForm
            feature={feature}
            register={register}
            onSaved={(saved) => {
              // Al posto del modulo: «indietro» torna all'elenco, non a una voce già scritta.
              void navigate(`/moduli/${feature}/${saved.id}`, {
                replace: true,
                state: { saved: true },
              });
            }}
            onCancel={() => void navigate(`/moduli/${feature}`, { replace: true })}
          />
        ) : (
          <Navigate to={`/moduli/${feature}`} replace />
        )
      }
    </ModuleScreen>
  );
}
