/**
 * Fase ART-A5 (ART-32): the dates of the excise refund and the texts of its notices, without a
 * database. The ADM window ends on the last working day rule of the specification (3rd quarter
 * 2026: 01/10–02/11/2026); the credit in F24 has its two terms; the notices say what is missing.
 */
import { describe, expect, it, vi } from 'vitest';

import { formatExciseDelegateReminderMessage } from '../src/core/compliance/compliance.messages.js';
import {
  admWindow,
  creditTerms,
  easterSunday,
  isNonWorkingDay,
  previousQuarter,
  windowNoticeFrom,
  workingDayFrom,
} from '../src/core/excise/excise-window.js';
import { formatInvoicesToReview, formatKmRequest } from '../src/core/outbox/excise.handler.js';
import { createTelegramNotifier } from '../src/interface/telegram/telegram.notifier.js';

describe('the ADM window of a quarter', () => {
  it('is the month after it, its end moved to the first working day', () => {
    // As in the specification: 31/10/2026 is a Saturday, 01/11 a Sunday and a holiday.
    expect(admWindow('2026-Q3')).toEqual({ opens: '2026-10-01', closes: '2026-11-02' });
    // 31/01/2027 is a Sunday.
    expect(admWindow('2026-Q4')).toEqual({ opens: '2027-01-01', closes: '2027-02-01' });
    expect(admWindow('2027-Q1')).toEqual({ opens: '2027-04-01', closes: '2027-04-30' });
    // 31/07/2027 is a Saturday.
    expect(admWindow('2027-Q2')).toEqual({ opens: '2027-07-01', closes: '2027-08-02' });
  });

  it('knows Easter Monday and the national holidays', () => {
    expect(easterSunday(2026)).toBe('2026-04-05');
    expect(easterSunday(2027)).toBe('2027-03-28');
    expect(isNonWorkingDay('2027-03-29')).toBe(true);
    expect(isNonWorkingDay('2026-12-08')).toBe(true);
    expect(isNonWorkingDay('2026-12-17')).toBe(false);
    expect(workingDayFrom('2026-12-25')).toBe('2026-12-28');
  });

  it('shows in «Scadenze» from the first day of the last month of the quarter', () => {
    expect(windowNoticeFrom('2026-Q4')).toBe('2026-12-01');
    expect(previousQuarter('2027-Q1')).toBe('2026-Q4');
    expect(previousQuarter('2026-Q3')).toBe('2026-Q2');
  });

  it('gives the credit in F24 its two terms', () => {
    expect(creditTerms('2027-01-20')).toEqual({
      usableFrom: '2027-02-20',
      usableUntil: '2028-12-31',
    });
  });
});

describe('the notices of the excise refund', () => {
  it('says how many invoices are to review, for which company', () => {
    expect(formatInvoicesToReview(3, 'Rossi Srl (dato di prova)', 'https://x.test/app')).toBe(
      [
        '🧾 3 fatture del gasolio da rivedere per Rossi Srl (dato di prova)',
        'Si rivedono accanto al PDF; quelle in ordine si validano anche dal telefono.',
        'https://x.test/app',
      ].join('\n'),
    );
    expect(formatInvoicesToReview(1, 'Rossi Srl')).toMatch(/^🧾 1 fattura del gasolio/);
  });

  it('asks only for what is missing', () => {
    const text = formatKmRequest({
      quarter: '2026-Q4',
      missingKm: ['AA000AA', 'BB000BB'],
      toConfirm: [],
    });
    expect(text).toContain('Rimborso accise del 4° trimestre 2026: servono i tuoi dati');
    expect(text).toContain('• Km di inizio e fine trimestre: AA000AA, BB000BB');
    expect(text).not.toContain('Mezzi da confermare');
  });

  it('tells the delegate when the delegation ends before the deadline', () => {
    const payload = {
      deadlineId: 'd-1',
      category: 'ACCISE' as const,
      title: 'Dichiarazione rimborso accise gasolio del 4° trimestre 2026',
      dueDate: '2027-02-01',
      daysLeft: 15,
      thresholdDays: 15,
      userId: null,
      certainty: 'TO_VERIFY' as const,
    };
    const ending = formatExciseDelegateReminderMessage(
      payload,
      'Rossi Srl',
      new Date('2027-01-20T00:00:00Z'),
    );
    expect(ending).toContain('⏰ Promemoria per Rossi Srl');
    expect(ending).toContain('🔎 Da verificare');
    expect(ending).toContain('❗ La delega di Rossi Srl finisce il 20/01/2027');
    expect(
      formatExciseDelegateReminderMessage(payload, 'Rossi Srl', new Date('2027-06-30T00:00:00Z')),
    ).not.toContain('❗');
  });

  it('carries the Mini App button on Telegram only with an https address', async () => {
    const sendMessage = vi.fn().mockResolvedValue({});
    const notifier = createTelegramNotifier({ sendMessage, sendDocument: vi.fn() });
    await notifier.sendMessage('42', 'testo', {
      miniApp: { label: 'Apri', url: 'https://x.test/app/tg/settore/excise_refund' },
    });
    expect(sendMessage).toHaveBeenLastCalledWith('42', 'testo', {
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Apri', web_app: { url: 'https://x.test/app/tg/settore/excise_refund' } }],
        ],
      },
    });
    await notifier.sendMessage('42', 'testo', { miniApp: { label: 'Apri', url: 'http://x' } });
    expect(sendMessage).toHaveBeenLastCalledWith('42', 'testo', undefined);
  });
});
