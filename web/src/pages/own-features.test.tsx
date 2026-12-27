/**
 * M10b-2: the administrator turns the functions of the organization on and off, against a
 * simulated API. Data in this file are «dato di prova».
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { memberChangeText } from '../api/member-modules';
import { describeEvent, type AuditEvent } from '../api/organization';
import { lastChangeText, type OwnFeatures } from '../api/own-features';
import { App } from '../App';
import { SessionProvider } from '../session/session';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const AT = '2026-12-27T09:30:00Z';
const SETTINGS = {
  id: ORG,
  name: 'Azienda di prova',
  type: 'COMPANY',
  scheduledExport: { enabled: false, frequency: 'monthly' },
  reminderDays: [30, 15, 7, 1],
  miniAppBackground: null,
};

let data: OwnFeatures;
let calls: Array<{ method: string; path: string; body?: unknown }>;
let refuse: boolean;

const answer = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const ok = (value: unknown) => answer({ success: true, data: value });

beforeEach(() => {
  vi.unstubAllGlobals();
  calls = [];
  refuse = false;
  const sector = { description: 'Descrizione.', ready: true, dashboard: false, miniApp: false };
  data = {
    sector: { module: 'agri', label: 'Agricoltura' },
    common: [
      { id: 'documents', label: 'Documenti', on: true, locked: false, lastChange: null },
      {
        id: 'ai_chat',
        label: 'Assistente IA nella chat',
        on: false,
        locked: true,
        lastChange: { at: AT, by: 'platform', name: null },
      },
    ],
    features: [
      { ...sector, id: 'land', label: 'Terreni', available: true, lastChange: null },
      {
        ...sector,
        id: 'winery',
        label: 'Cantina',
        available: false,
        dashboard: true,
        lastChange: { at: AT, by: 'network', name: 'Rete di prova' },
      },
      { ...sector, id: 'grants', label: 'Bandi', available: true, ready: false, lastChange: null },
    ],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const path = new URL(input, 'http://localhost').pathname;
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ method, path, body });
      switch (`${method} ${path}`) {
        case 'POST /auth/token':
          return ok({ accessToken: 'tok', expiresIn: 600 });
        case 'GET /auth/me':
          return ok({
            userId: 'u-1',
            email: 'admin@prova.test',
            organizations: [{ orgId: ORG, name: 'Azienda di prova', role: 'ADMIN' }],
            current: {
              orgId: ORG,
              role: 'ADMIN',
              disabledFeatures: data.common.filter((f) => !f.on).map((f) => f.id),
            },
          });
        case 'GET /organization':
          return ok(SETTINGS);
        case 'GET /organization/features':
          return ok(data);
        case 'POST /organization/features': {
          if (refuse) {
            data = {
              ...data,
              features: data.features.map((f) => ({ ...f, available: false })),
            };
            return answer(
              {
                success: false,
                error: { code: 'FEATURE_NOT_AVAILABLE', message: 'Non disponibile' },
              },
              403,
            );
          }
          const c = body as { feature: string; enabled: boolean; channel?: string };
          data = {
            ...data,
            common: data.common.map((f) => (f.id === c.feature ? { ...f, on: c.enabled } : f)),
            features: data.features.map((f) =>
              f.id === c.feature
                ? { ...f, [c.channel === 'miniapp' ? 'miniApp' : 'dashboard']: c.enabled }
                : f,
            ),
          };
          return ok(data);
        }
        default:
          return answer({ success: false, error: { code: 'NOT_FOUND', message: 'x' } }, 404);
      }
    }),
  );
  localStorage.clear();
  localStorage.setItem('sinfonia.lastOrganization', ORG);
  window.history.pushState({}, '', '/app/impostazioni');
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <BrowserRouter basename="/app">
        <SessionProvider>
          <App />
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
});

const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
const saved = () => calls.filter((c) => c.method === 'POST' && c.path === '/organization/features');

describe('modules of one’s own organization (M10b-2)', () => {
  it('turns a module on after a confirmation, apart for the phone', async () => {
    const phone = await screen.findByRole('checkbox', { name: 'Terreni: Mini App' });
    await userEvent.click(phone);
    const question = screen.getByRole('alertdialog');
    expect(document.activeElement).toBe(question);
    expect(question.textContent).toContain('Accendere Terreni (Mini App)?');
    expect(saved()).toHaveLength(0);
    await userEvent.click(within(question).getByRole('button', { name: 'Accendi' }));
    await waitFor(() => expect(box('Terreni: Mini App').checked).toBe(true));
    expect(saved()[0].body).toEqual({ feature: 'land', enabled: true, channel: 'miniapp' });
    expect(box('Terreni: Dashboard').checked).toBe(false);
    expect(await screen.findByText(/«Terreni» \(Mini App\): acceso/)).toBeTruthy();
  });

  it('shows what is not available, and lets it only be turned off', async () => {
    expect(
      (await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Cantina: Dashboard' }))
        .disabled,
    ).toBe(false);
    expect(box('Cantina: Mini App').disabled).toBe(true);
    expect(screen.getByText('Non disponibile: chiedi alla piattaforma.')).toBeTruthy();
    // What cannot be used is gathered apart, below what can.
    expect(screen.getByText('Altri moduli del settore (1)')).toBeTruthy();
    expect(box('Bandi: Dashboard').closest('details')).toBeTruthy();
    expect(box('Cantina: Dashboard').closest('details')).toBeNull();
    expect(box('Bandi: Dashboard').disabled).toBe(true);
    expect(box('Assistente IA nella chat').disabled).toBe(true);
    expect(screen.getByText(/Ultima modifica: rete «Rete di prova»/)).toBeTruthy();
  });

  it('says that turning off deletes nothing, and the menu follows without losing the form', async () => {
    const name = await screen.findByLabelText('Nome');
    await userEvent.type(name, ' nuova');
    expect(await screen.findByRole('link', { name: 'Archivio' })).toBeTruthy();
    await userEvent.click(box('Documenti'));
    const question = screen.getByRole('alertdialog');
    expect(question.textContent).toContain('I dati restano e tornano riaccendendo');
    await userEvent.click(within(question).getByRole('button', { name: 'Spegni' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Archivio' })).toBeNull());
    expect(saved()[0].body).toEqual({ feature: 'documents', enabled: false });
    expect(screen.getByLabelText<HTMLInputElement>('Nome').value).toBe('Azienda di prova nuova');
  });

  it('shows the refusal of the server and how it is now', async () => {
    refuse = true;
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Terreni: Dashboard' }));
    await userEvent.click(screen.getByRole('button', { name: 'Accendi' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Non disponibile');
    await userEvent.click(screen.getByRole('button', { name: 'Annulla' }));
    await waitFor(() => expect(box('Terreni: Dashboard').disabled).toBe(true));
    expect(box('Terreni: Dashboard').checked).toBe(false);
  });

  it('names who changed it, and never a person to the network', () => {
    expect(lastChangeText({ at: AT, by: 'platform', name: null })).toContain(
      'gestore della piattaforma',
    );
    expect(lastChangeText({ at: AT, by: 'caa', name: 'CAA di prova' })).toContain(
      'CAA «CAA di prova»',
    );
    expect(memberChangeText({ at: AT, by: 'company' })).toContain('l’azienda');
    expect(memberChangeText({ at: AT, by: 'other' })).toContain('un altro ente');
    const event = (type: string, details: AuditEvent['details']): AuditEvent => ({
      id: 'e-1',
      at: AT,
      type,
      actor: null,
      target: null,
      practice: null,
      period: null,
      details,
    });
    expect(
      describeEvent(
        event('OWN_FEATURE_CHANGED', { name: 'Terreni', channel: 'dashboard', action: 'enabled' }),
      ),
    ).toBe('«Terreni» attivata (dashboard)');
    expect(
      describeEvent(
        event('ORGANIZATION_FEATURE_ACCESS_CHANGED', { name: 'Terreni', action: 'disabled' }),
      ),
    ).toBe('«Terreni»: ora la gestisce solo la piattaforma');
    // Changes of before M10b-2 do not say which function.
    expect(describeEvent(event('ORGANIZATION_FEATURE_CHANGED', { byPlatform: true }))).toBe(
      'Funzioni cambiate dal gestore della piattaforma',
    );
  });
});
