import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router';

import { ExciseInvoicePage, ExcisePage, ExciseUploadPage } from './accise';
import { CallPage, GrantsPage } from './bandi';
import { WineryPage } from './cantina';
import { EntryPage } from './EntryPage';
import { FoodReadingPage, FoodSafetyPage } from './haccp';
import { moduleHere } from './modules';
import { NewEntryPage } from './NewEntryPage';
import { PacCampaignPage, PacPage } from './pac';
import { RegisterPage } from './RegisterPage';
import { WasteFormPage, WasteLoadPage, WastePage } from './rifiuti';
import { LandPage, PlotPage } from './terreni';

import type { ModulePageProps } from './parts';
import type { ComponentType } from 'react';

import { OrganizationHeader } from '@/features/aspetto/OrganizationHeader';
import { useMe } from '@/session/session';

type Part = 'list' | 'create' | 'item';

/** I moduli con schermate proprie; tutti gli altri sono registri con le schermate comuni. */
const SCREENS: Record<string, Partial<Record<Part, ComponentType<ModulePageProps>>>> = {
  food_safety: { list: FoodSafetyPage, item: FoodReadingPage },
  waste_records: { list: WastePage, create: WasteLoadPage, item: WasteFormPage },
  excise_refund: { list: ExcisePage, create: ExciseUploadPage, item: ExciseInvoicePage },
  winery: { list: WineryPage },
  land: { list: LandPage, item: PlotPage },
  pac_campaign: { list: PacPage, item: PacCampaignPage },
  grants: { list: GrantsPage, item: CallPage },
};
const REGISTER = { list: RegisterPage, create: NewEntryPage, item: EntryPage };

function ModuleGone({ label }: { label: string }) {
  return (
    <main className="documenti">
      <OrganizationHeader />
      <h1 className="documenti__title">{label}</h1>
      <p role="alert">
        Questo modulo è stato spento, oppure non hai più il permesso di usarlo: chiedi a un
        amministratore. Ciò che non era ancora salvato non è stato registrato.
      </p>
      <Link className="documenti-open" to="/">
        Torna alla Home
      </Link>
    </main>
  );
}

export function ModulePage({ part }: { part: Part }) {
  const { feature = '', id = '' } = useParams();
  const me = useMe();
  const module = moduleHere(me, feature);
  // Il modulo che la persona stava usando: se sparisce si dice, invece di riportarla alla Home.
  const [open, setOpen] = useState(module);
  if (module && module.id !== open?.id) setOpen(module);
  if (!module) {
    if (open?.id === feature) return <ModuleGone label={open.label} />;
    return <Navigate to="/" replace />;
  }
  if (!Object.hasOwn(SCREENS, feature)) {
    const Register = REGISTER[part];
    return <Register />;
  }
  const Screen = SCREENS[feature][part];
  if (!Screen) return <Navigate to={`/moduli/${feature}`} replace />;
  return <Screen key={id} module={module} id={id} />;
}
