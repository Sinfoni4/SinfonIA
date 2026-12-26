/** Microfono lineare del mockup, tratto scuro sul bagliore bianco. */
export function MicGlyph({ size = 34 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="3.2" width="6" height="10.2" rx="3" />
      <path d="M6.4 11.4a5.6 5.6 0 0 0 11.2 0" />
      <path d="M12 17v3.2" />
      <path d="M8.6 20.2h6.8" />
    </svg>
  );
}
