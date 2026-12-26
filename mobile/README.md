# SinfonIA Mobile

La web app per il telefono, per chi non usa Telegram. Piano, scelte e fasi: `docs/mobile/PIANO.md`.

Il server la pubblica sotto `/m/`, sullo stesso indirizzo delle API, solo se `MOBILE_DIST_DIR` è impostata.

**Oggi (M7) mostra solo dati finti**: accesso e dati veri arrivano con le fasi M8–M10.

Dalla cartella principale:

```bash
npm run mobile:install
npm run mobile:dev
npm run mobile:typecheck
npm run mobile:test
npm run mobile:build
```

In sviluppo si apre su `http://localhost:5174/m/`.

`npm run build:netlify --prefix mobile` prepara in `mobile/release/` la demo per Netlify: resta una demo e non va collegata al server.
