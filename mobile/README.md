# SinfonIA Mobile

La web app per il telefono, per chi non usa Telegram. Piano, scelte e fasi: `docs/mobile/PIANO.md`.

Il server la pubblica sotto `/m/`, sullo stesso indirizzo delle API, solo se `MOBILE_DIST_DIR` è impostata.

**Oggi (M10d-3)**: tutte le schermate sono vere, con colore, logo e parti accese scelti dall'amministratore (`docs/mobile/PIANO_M10B.md`); dalla Home si aprono i moduli e si manda una foto o un file (`docs/mobile/PIANO_M10C.md`); i sette registri, HACCP, rifiuti, accise, cantina, terreni, PAC e bandi si usano qui, senza passare dalla dashboard (`docs/mobile/PIANO_M10D.md`). Ciò che si registra qui si ritrova nella pagina «Dati raccolti» della dashboard (`docs/mobile/PIANO_M10E.md`), anche per chi segue un'azienda con una delega; restano le prove su telefoni (M11).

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
