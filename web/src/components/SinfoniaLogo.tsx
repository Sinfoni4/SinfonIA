/**
 * The SinfonIA mark (public/sinfonia-logo.svg, the black logo of mysinfonia.it/brand), beside the
 * name in the sidebar and on the login page. Decorative: the name next to it says what it is.
 */
export function SinfoniaLogo({ className }: { className?: string }) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}sinfonia-logo.svg`}
      alt=""
      aria-hidden
      className={['sinfonia-logo', className].filter(Boolean).join(' ')}
    />
  );
}
