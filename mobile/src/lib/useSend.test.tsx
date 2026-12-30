import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useSend } from './useSend';

import type { ReactNode } from 'react';

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

describe('un invio alla volta', () => {
  it('conta una volta sola due tocchi prima che la pagina si ridisegni', async () => {
    const mutationFn = vi.fn((n: number) => Promise.resolve(n));
    const { result } = renderHook(() => useSend({ mutationFn }), { wrapper });
    act(() => {
      result.current.mutate(1);
      result.current.mutate(2);
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mutationFn).toHaveBeenCalledOnce();
    expect(result.current.data).toBe(1);
  });

  it('dopo un errore si può mandare di nuovo', async () => {
    const mutationFn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('no'))
      .mockResolvedValueOnce('fatto');
    const { result } = renderHook(() => useSend({ mutationFn }), { wrapper });
    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.isError).toBe(true));
    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.data).toBe('fatto'));
  });
});
