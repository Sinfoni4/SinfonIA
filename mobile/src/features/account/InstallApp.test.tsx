/** M11-2: «Installa sul telefono», con il pulsante di Chrome o i passi per questo telefono. */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { listenForInstall } from './install';
import { InstallApp } from './InstallApp';

const agent = (value: string, touch = 5) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(value);
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: touch });
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'maxTouchPoints');
});

describe('Installa sul telefono', () => {
  it.each([
    ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)', 5, /Safari/],
    ['iPad', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5, /Safari/],
    ['Android', 'Mozilla/5.0 (Linux; Android 16; Pixel 9)', 5, /Chrome/],
  ])('dice i passi giusti su %s', (_name, userAgent, touch, browser) => {
    agent(userAgent, touch);
    render(<InstallApp />);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText(browser)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('dentro l’app installata non dice niente', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { container } = render(<InstallApp />);
    expect(container.textContent).toBe('');
  });

  it('usa il pulsante del browser quando c’è, una volta sola', async () => {
    listenForInstall();
    render(<InstallApp />);
    const prompt = vi.fn(() => Promise.resolve());
    const offer = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt,
      userChoice: Promise.resolve({ outcome: 'dismissed' }),
    });
    act(() => void window.dispatchEvent(offer));
    expect(offer.defaultPrevented).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Installa' }));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Installa' })).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });
});
