import {
  useMutation as useLibraryMutation,
  type DefaultError,
  type UseMutationOptions,
  type UseMutationResult,
} from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';

/**
 * `useMutation` of the library, which sends once for two clicks in the same moment (V4). The page
 * learns that a send is going on only when it is drawn again: on a slow PC a second click comes
 * before, finds the button still on, and the same thing is written twice.
 *
 * Closed only until the page shows the send: then it is the button, off while waiting, that
 * decides, so different things can still be sent one after the other.
 */
export function useMutation<
  TData = unknown,
  TError = DefaultError,
  TVariables = void,
  TCtx = unknown,
>(
  options: UseMutationOptions<TData, TError, TVariables, TCtx>,
): UseMutationResult<TData, TError, TVariables, TCtx> {
  const mutation = useLibraryMutation(options);
  const closed = useRef(false);
  const { mutate: start, submittedAt, status } = mutation;
  useEffect(() => {
    closed.current = false;
  }, [submittedAt, status]);
  const mutate = useCallback<typeof start>(
    (...input) => {
      if (closed.current) return;
      closed.current = true;
      start(...input);
    },
    [start],
  );
  return { ...mutation, mutate };
}
