type SinfoniaLogoProps = {
  className?: string;
  size?: number;
};

/** Marchio ufficiale bianco. Il file è l'asset originale, senza ridisegno. */
export function SinfoniaLogo({ className, size = 44 }: SinfoniaLogoProps) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}brand/sinfonia-logo-white.svg`}
      alt=""
      width={size}
      height={Math.round((size * 884) / 741)}
      className={className}
      aria-hidden
    />
  );
}
