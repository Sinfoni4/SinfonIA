/**
 * Fase IMP-2: the activity names the import of companies, and the network or CAA that did it.
 */
import { describe, expect, it } from 'vitest';

import { actorLabel, describeEvent, type AuditEvent } from './organization';
import { describePlatformAction, type PlatformAuditRow } from './platform';

const event = (type: string, details: AuditEvent['details']): AuditEvent => ({
  id: 'e-1',
  at: '2026-12-18T10:00:00Z',
  type,
  actor: null,
  target: null,
  practice: null,
  period: null,
  details,
});

describe('events of the import of companies (IMP-2)', () => {
  it('tells the company who registered it and who asks for a delegation', () => {
    const created = event('ORGANIZATION_CREATED', { organization: 'Rete di prova', by: 'network' });
    expect(describeEvent(created)).toBe(
      "Azienda registrata dall'import della rete «Rete di prova»",
    );
    expect(actorLabel(created)).toBe('Rete di prova');
    const asked = event('CAA_DELEGATION_REQUESTED', { organization: 'CAA di prova', code: 'c-1' });
    expect(describeEvent(asked)).toBe(
      'Il CAA «CAA di prova» chiede la delega: si concede da «Deleghe» con il codice c-1',
    );
    const invited = event('INVITATION_CREATED', { role: 'ADMIN', organization: 'CAA di prova' });
    expect(actorLabel(invited)).toBe('CAA di prova');
    // Created by the console, as before.
    expect(describeEvent(event('ORGANIZATION_CREATED', { byPlatform: true }))).toBe(
      'Organizzazione creata dal gestore della piattaforma',
    );
  });

  it('tells the network what its import did', () => {
    expect(describeEvent(event('MEMBER_IMPORT_RUN', { fileName: 'aderenti.csv', rows: 12 }))).toBe(
      'Import aziende dal file «aderenti.csv»: 12 aziende invitate',
    );
    expect(describeEvent(event('MEMBER_IMPORT_WITHDRAWN', { organization: 'Prova srl' }))).toBe(
      'Invito ritirato a «Prova srl»',
    );
  });

  it('tells a company the network withdrew its invitation, or why it was suspended', () => {
    const withdrawn = event('NETWORK_INVITATION_WITHDRAWN', { organization: 'Rete di prova' });
    expect(describeEvent(withdrawn)).toBe('Invito di adesione ritirato dalla rete «Rete di prova»');
    expect(actorLabel(withdrawn)).toBe('Rete di prova');
    expect(
      describeEvent(event('ORGANIZATION_SUSPENDED', { organization: 'CAA di prova', by: 'caa' })),
    ).toBe(
      "Azienda sospesa: il CAA «CAA di prova» ha ritirato l'invito e nessuno era ancora entrato",
    );
  });

  it('shows the console the companies created by an import', () => {
    const row = {
      id: 'p-1',
      at: '2026-12-18T10:00:00Z',
      action: 'ORGANIZATION_CREATED',
      actorEmail: 'admin@rete.test',
      organization: { id: 'o-1', name: 'Nuova di prova' },
      targetEmail: null,
      details: { type: 'COMPANY', via: 'import', organization: 'Rete di prova' },
    } as PlatformAuditRow;
    expect(describePlatformAction(row)).toContain("dall'import di «Rete di prova»");
  });
});

describe('the list of imported companies as CSV (IMP-3)', () => {
  it('has one row per company, with the state in words', async () => {
    const { importedCompaniesCsv } = await import('./network');
    const text = importedCompaniesCsv({
      kind: 'caa',
      companies: [
        {
          orgId: 'o-1',
          name: 'Prova; srl',
          vatNumber: '01234567897',
          status: 'CONFIRMED',
          importedAt: '2026-12-01T10:00:00Z',
          fileName: 'a.csv',
          canResend: false,
          canWithdraw: false,
        },
      ],
    });
    expect(text.slice(1).split('\r\n')).toEqual([
      'Azienda;Partita IVA;Stato;Importata il;File',
      '"Prova; srl";01234567897;delega attiva;01/12/2026;a.csv',
      '',
    ]);
  });

  it('never holds a name that a spreadsheet would read as a formula', async () => {
    const { importedCompaniesCsv } = await import('./network');
    const text = importedCompaniesCsv({
      kind: 'caa',
      companies: [
        {
          orgId: 'o-1',
          name: '=1+1',
          vatNumber: null,
          status: 'CONFIRMED',
          importedAt: '2026-12-01T10:00:00Z',
          fileName: '@a;b.csv',
          canResend: false,
          canWithdraw: false,
        },
      ],
    });
    expect(text.split('\r\n')[1]).toBe(`'=1+1;;delega attiva;01/12/2026;"'@a;b.csv"`);
  });
});
