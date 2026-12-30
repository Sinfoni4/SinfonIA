import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { useMutation } from './use-mutation';

import type { ReactNode } from 'react';

const wrapper = ({ children }: { children: ReactNode }) => {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};

describe('two clicks in the same moment (V4)', () => {
  it('sends once, also when the click changes something else on the page', async () => {
    const mutationFn = vi.fn((n: number) => Promise.resolve(n));
    const { result, rerender } = renderHook(() => useMutation({ mutationFn }), { wrapper });
    act(() => {
      result.current.mutate(1);
      // Drawn again for another reason, before the page knows of the send.
      rerender();
      result.current.mutate(2);
    });
    await waitFor(() => expect(result.current.data).toBe(1));
    expect(mutationFn).toHaveBeenCalledOnce();
  });

  it('lets different things go one after the other', async () => {
    let end: () => void = () => {};
    const mutationFn = vi.fn<(what: string) => Promise<void>>(
      () => new Promise((resolve) => (end = resolve)),
    );
    const { result } = renderHook(() => useMutation({ mutationFn }), { wrapper });
    act(() => result.current.mutate('a'));
    await waitFor(() => expect(result.current.isPending).toBe(true));
    act(() => result.current.mutate('b'));
    await waitFor(() => expect(mutationFn).toHaveBeenCalledTimes(2));
    act(() => end());
  });

  it('sends again after a refusal', async () => {
    const mutationFn = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce('ok');
    const { result } = renderHook(() => useMutation({ mutationFn }), { wrapper });
    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.isError).toBe(true));
    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.data).toBe('ok'));
  });
});
