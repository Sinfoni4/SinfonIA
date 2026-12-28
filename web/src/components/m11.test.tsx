/** M11 (docs/mobile/PIANO_M11.md): the page shown when a screen breaks, and the minus sign. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CrashGuard } from './CrashGuard';
import { SignButton } from './SignButton';

afterEach(() => vi.restoreAllMocks());

describe('CrashGuard', () => {
  it('explains and offers to reload instead of a blank page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = () => {
      throw new Error('dettaglio tecnico');
    };
    render(
      <CrashGuard>
        <Broken />
      </CrashGuard>,
    );
    expect(screen.getByRole('alert').textContent).toContain('Qualcosa non ha funzionato');
    expect(screen.getByRole('button', { name: 'Ricarica' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('dettaglio tecnico');
  });

  it('shows the page as it is when nothing breaks', () => {
    render(<CrashGuard>tutto bene</CrashGuard>);
    expect(document.body.textContent).toBe('tutto bene');
  });
});

describe('SignButton', () => {
  it('puts a number below zero and back, also before it is written', async () => {
    const Field = () => {
      const [value, setValue] = useState('');
      return (
        <>
          <input aria-label="Valore" value={value} onChange={(e) => setValue(e.target.value)} />
          <SignButton value={value} onChange={setValue} />
        </>
      );
    };
    render(<Field />);
    const field = screen.getByLabelText<HTMLInputElement>('Valore');
    const button = screen.getByRole('button', { name: 'Sotto zero' });
    await userEvent.click(button);
    await userEvent.type(field, '18,5');
    expect(field.value).toBe('-18,5');
    await userEvent.click(button);
    expect(field.value).toBe('18,5');
  });
});
