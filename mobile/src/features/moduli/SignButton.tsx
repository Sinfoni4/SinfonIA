/** La tastiera dei numeri dell'iPhone non ha il segno meno: un pulsante mette e toglie il segno. */
export function SignButton({
  value,
  onChange,
  label = 'Sotto zero',
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  const text = value.trim();
  const below = text.startsWith('-');
  return (
    <button
      type="button"
      className="documenti-back"
      aria-label={label}
      aria-pressed={below}
      onClick={() => onChange(below ? text.slice(1) : `-${text}`)}
    >
      −
    </button>
  );
}
