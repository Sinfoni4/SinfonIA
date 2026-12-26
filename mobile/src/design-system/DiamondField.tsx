type DiamondFieldProps = {
  fadeCx?: string;
  fadeCy?: string;
};

/** Trama di quadratini ruotati di 45°, più visibile intorno al microfono. */
export function DiamondField({ fadeCx = '72%', fadeCy = '46%' }: DiamondFieldProps) {
  return (
    <div className="diamond-field" aria-hidden="true">
      <svg className="diamond-field__svg" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <pattern
            id="gg-diamonds"
            width="16"
            height="16"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect x="6.35" y="6.35" width="3.3" height="3.3" rx="0.35" fill="currentColor" />
          </pattern>
          <radialGradient id="gg-diamonds-fade" cx={fadeCx} cy={fadeCy} r="58%">
            <stop offset="0%" stopColor="white" stopOpacity="0.95" />
            <stop offset="45%" stopColor="white" stopOpacity="0.45" />
            <stop offset="100%" stopColor="white" stopOpacity="0" />
          </radialGradient>
          <mask id="gg-diamonds-mask">
            <rect width="100%" height="100%" fill="url(#gg-diamonds-fade)" />
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="url(#gg-diamonds)" mask="url(#gg-diamonds-mask)" />
      </svg>
    </div>
  );
}
