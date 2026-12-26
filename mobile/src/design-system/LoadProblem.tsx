import { describeError } from '@/api/http';

/** Un elenco che non si è potuto leggere: perché, e come riprovare. */
export function LoadProblem({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="load-problem" role="alert">
      <p>{describeError(error)}</p>
      <button type="button" className="documenti-back" onClick={onRetry}>
        Riprova
      </button>
    </div>
  );
}
