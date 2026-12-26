# SinfonIA Mobile

La web app per il telefono, per chi non usa Telegram. Piano, scelte e fasi: `docs/mobile/PIANO.md`.

Il server la pubblica sotto `/m/`, sullo stesso indirizzo delle API, solo se `MOBILE_DIST_DIR` è impostata.

**Oggi (M9)**: accesso, organizzazione, uscita, Home, Attività, Documenti e invio dei documenti sono veri. Assistente e Parla arrivano con M10; fino ad allora dicono «In preparazione».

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
