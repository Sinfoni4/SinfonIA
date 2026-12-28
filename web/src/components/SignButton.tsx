/**
 * The keyboard of numbers of an iPhone has no minus sign, and a freezer is at −18 °C (M11): beside
 * a temperature, one button puts the number below zero and back, as in SinfonIA Mobile.
 */
export function SignButton({
  value,
  onChange,
  label = 'Sotto zero',
  className = 'secondary',
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  className?: string;
}) {
  const text = value.trim();
  const below = /^[-−]/.test(text);
  return (
    <button
      type="button"
      className={`sign-button ${className}`.trim()}
      aria-label={label}
      aria-pressed={below}
      onClick={() => onChange(below ? text.slice(1) : `-${text}`)}
    >
      ±
    </button>
  );
}
