import { describeError } from '@/api/http';

/** Un elenco che non si è potuto leggere: perché, e come riprovare. */
export function LoadProblem({
  error,
  onRetry,
  describe = describeError,
}: {
  error: unknown;
  onRetry: () => void;
  /** Un modulo spiega da sé i propri rifiuti. */
  describe?: (error: unknown) => string;
}) {
  return (
    <div className="load-problem" role="alert">
      <p>{describe(error)}</p>
      <button type="button" className="documenti-back" onClick={onRetry}>
        Riprova
      </button>
    </div>
  );
}
