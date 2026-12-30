import { useMutation, type UseMutationOptions } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';

/**
 * Un invio al server, uno alla volta. «In corso» arriva alla pagina solo col disegno successivo:
 * su un telefono lento due tocchi veloci passerebbero entrambi, e la voce sarebbe scritta due volte.
 */
export function useSend<TData, TVariables = void>(
  options: UseMutationOptions<TData, Error, TVariables> & {
    mutationFn: (input: TVariables) => Promise<TData>;
  },
) {
  const busy = useRef(false);
  const { mutationFn } = options;
  const mutation = useMutation<TData, Error, TVariables>({
    ...options,
    mutationFn: async (input) => {
      try {
        return await mutationFn(input);
      } finally {
        busy.current = false;
      }
    },
  });
  const { mutate: start } = mutation;
  const mutate = useCallback(
    (input: TVariables) => {
      if (busy.current) return;
      busy.current = true;
      start(input);
    },
    [start],
  );
  return { ...mutation, mutate };
}
