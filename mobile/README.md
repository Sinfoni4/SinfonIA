# SinfonIA Mobile

La web app per il telefono, per chi non usa Telegram. Piano, scelte e fasi: `docs/mobile/PIANO.md`.

Il server la pubblica sotto `/m/`, sullo stesso indirizzo delle API, solo se `MOBILE_DIST_DIR` è impostata.

**Oggi (M10b-1)**: tutte le schermate sono vere, con colore e logo scelti dall'amministratore. Restano i moduli (M10b-2, `docs/mobile/PIANO_M10B.md`) e le prove su telefoni (M11).

Dalla cartella principale:

```bash
npm run mobile:install
npm run mobile:dev
npm run mobile:typecheck
npm run mobile:test
npm run mobile:build
```

In sviluppo si apre su `http://localhost:5174/m/` e manda le chiamate al server locale (`SINFONIA_API`, di norma `http://localhost:3000`).

La demo con dati finti sta in `src/demo`, separata dall'app: `npm run dev:demo --prefix mobile` la apre su `http://localhost:5175/`.
`npm run build:netlify --prefix mobile` prepara in `mobile/release/` la demo per Netlify: resta una demo e non va collegata al server.
