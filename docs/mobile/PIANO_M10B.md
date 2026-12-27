# SinfonIA Mobile M10b: aspetto e moduli scelti dall'amministratore

Stato: **approvato** il 27/12/2026 con le scelte consigliate (1a, 2a, 3a, 4a, 5a, 6a, 7a). M10b-1: su staging dal 27/12/2026; M10b-2: scritta. Vedi in fondo. Viene prima di M11, così le prove sui telefoni si fanno sull'aspetto definitivo. Punto di partenza: main `efd933d`.

## Obiettivo
L'amministratore di un'associazione, cooperativa, rete d'impresa o azienda sceglie il colore di fondo e il logo della web app, e attiva i moduli della propria organizzazione senza chiedere alla piattaforma.

## Che cosa c'è già
| | Oggi | Manca |
|---|---|---|
| Logo | L'amministratore lo carica dalle Impostazioni; la web app lo mostra nella Home | Le altre schermate |
| Colore | L'amministratore lo sceglie dalle Impostazioni, con controllo di leggibilità; vale solo per la Mini App | Applicarlo alla web app, sempre grigio scuro |
| Moduli di settore (quaderno, terreni, rifiuti, ...) | Spenti in partenza. Li accende la piattaforma, oppure la rete o il CAA per le aziende che seguono | L'amministratore vede il catalogo ma non può accenderli |
| Funzioni comuni (assistente, documenti, scadenze, ...) | Accese in partenza. Le spegne solo la piattaforma | L'amministratore non può spegnerle |

## Scelte (approvata sempre la a)
La **a** è quella consigliata.

| # | Domanda | Opzioni |
|---|---|---|
| 1 | Un colore o due? | **a)** Lo stesso per Mini App e web app: si sceglie una volta, e chi l'ha già scelto lo ritrova. **b)** Uno per ciascuna |
| 2 | Dove si vede il logo? | **a)** In tutte le schermate dopo l'accesso. Pagina di accesso e icona sul telefono restano SinfonIA: prima dell'accesso non si sa di quale organizzazione è la persona. **b)** Anche accesso e icona, con un indirizzo diverso per ogni organizzazione: lavoro in più, e il logo diventa pubblico |
| 3 | Un'azienda che non ha scelto prende l'aspetto della sua rete? | **a)** No: ogni organizzazione ha il suo, e senza scelta resta quello di SinfonIA. **b)** Sì: va deciso quale vale se le reti sono più di una |
| 4 | Che cosa può attivare l'amministratore? | **a)** Solo ciò che la piattaforma rende disponibile alla sua organizzazione: resta spazio per moduli a pagamento, e l'assistente resta spento dove manca l'accordo sui dati. **b)** Tutti i moduli pronti del suo settore |
| 5 | Che cosa è disponibile all'inizio? | **a)** Per chi c'è già, ciò che è acceso oggi; il resto lo aggiunge la piattaforma dalla console. **b)** Tutti i moduli pronti del settore |
| 6 | Se la rete o il CAA e l'azienda scelgono diversamente? | **a)** Vale l'ultima modifica; tutti e due vedono chi l'ha fatta e quando. La rete e il CAA fanno ciò che fanno oggi, e un modulo che accendono diventa disponibile anche all'azienda. **b)** Decide sempre l'azienda. **c)** Decide sempre la rete o il CAA |
| 7 | Da dove si attivano? | **a)** Dalle Impostazioni della dashboard, accanto a logo e colore; la web app si adegua. **b)** Anche dal telefono |

## Fasi
Ogni fase è una PR, con i suoi via libera per push, unione e installazione.

**M10b-1: colore e logo.** Nessuna migrazione.
- La web app usa il colore scelto per fondo, riquadri, barra in basso e barra del telefono, con le stesse regole della Mini App. I grigi oggi scritti nelle singole schermate diventano derivati dal colore.
- Testi secondari, errori e stati restano leggibili (almeno 4,5:1) su ogni colore ammesso: se serve, si schiariscono da soli.
- Logo in testa alle schermate; senza logo, il nome. Cambiando organizzazione cambia subito l'aspetto.
- Colore e logo non si conservano sul telefono: all'apertura si vede per un attimo il grigio SinfonIA.
- Nelle Impostazioni i testi dicono «Mini App e web app».

**M10b-2: moduli.** Una migrazione che aggiunge due elenchi all'organizzazione.
- Moduli di settore **resi disponibili** dalla piattaforma, e funzioni comuni **bloccate** dalla piattaforma. La migrazione li riempie con la situazione di oggi (scelta 5a): nessuno perde o guadagna nulla.
- I due elenchi dicono solo chi può cambiare che cosa. Che cosa è acceso resta scritto dove è oggi, quindi i controlli sui permessi già esistenti non cambiano.
- Impostazioni, nuova parte «Moduli»: accendere e spegnere, per la dashboard e per telefono e Mini App; i moduli non disponibili si vedono con la nota «chiedi alla piattaforma».
- Console della piattaforma: rendere disponibile o bloccare, separato da accendere e spegnere.
- Solo l'amministratore. Ogni modifica resta nel registro attività; un'accensione conta come attivazione, come oggi.
- **Spegnere non cancella nulla**: i dati restano e tornano riaccendendo. Prima di spegnere, la pagina lo dice.
- Web app: spariscono le parti spente (Documenti, scadenze, assistente), non solo i pulsanti. Nella pagina Account, l'elenco dei moduli attivi.

## Limite da sapere
I moduli di settore attivati **non diventano schermate della web app**: per la scelta 5a del piano approvato registri e quaderno si usano da dashboard e Mini App. Nella web app si vedono nell'elenco dei moduli attivi e, dove è previsto, nell'assistente. Portare i registri sul telefono è un piano a parte.

## Regole
- Decide il server: nascondere una voce non è mai la sola protezione.
- Rendere disponibile l'assistente a un'organizzazione resta della piattaforma: le frasi vanno a Mistral.
- Nessuna libreria nuova. Bot, Mini App e dashboard, a parte le Impostazioni, funzionano come prima.

## Finito quando
Un amministratore sceglie colore e logo e un collega li vede nella web app alla riapertura; accende un modulo disponibile e non riesce ad accenderne uno non disponibile, nemmeno chiamando il server direttamente; un operatore non può cambiare nulla; due organizzazioni della stessa persona hanno ciascuna il proprio aspetto; dopo la migrazione ogni organizzazione ha accese le stesse cose di prima.

## M10b-1: che cosa c'è
- **Colore** (`mobile/src/design-system/palette.ts`, `mobile/src/features/aspetto`): fondo, riquadri, campi, testi tenui, stati, barra in basso e barra del telefono derivano dal colore di `GET /organization/appearance`, lo stesso della Mini App. Senza scelta resta il grigio SinfonIA, senza differenze.
- **Leggibilità**: su ogni colore ammesso i testi stanno almeno a 4,5:1 su tutti i riquadri. Se il fondo è già al limite, i riquadri diventano più scuri invece che più chiari.
- **Logo** in testa a tutte le schermate dopo l'accesso, con il nome sotto; senza logo, il nome come prima. Accesso e icona restano SinfonIA.
- Cambiando organizzazione o uscendo l'aspetto si toglie subito. Sul telefono non resta: all'apertura si vede per un attimo il grigio.
- Chi ha l'app aperta vede una modifica tornandoci dopo 10 minuti, o riaprendola.
- **Impostazioni**: i testi dicono che sfondo e logo valgono per Mini App e web app. Nessuna modifica al database.
- Test: `mobile/src/app/m10b.test.tsx`, `mobile/src/design-system/palette.test.ts`, `tests/mobile-m10b.look.test.ts`.

## M10b-2: che cosa c'è
- **Database** (migrazione `20270327100000_organization_own_modules`): `available_features` (moduli di settore disponibili) e `locked_features` (funzioni comuni riservate alla piattaforma), riempiti con la situazione del momento. Che cosa è acceso non cambia.
- **Server**: `GET` e `POST /organization/features` per l'amministratore, `PATCH /platform/organizations/:id/features/:feature/access` per la piattaforma. Una funzione comune spenta dalla piattaforma le resta riservata; un modulo acceso dalla piattaforma, dalla rete o dal CAA diventa disponibile. Un modulo non più disponibile resta acceso finché qualcuno lo spegne, poi non si riaccende.
- **Impostazioni, «Moduli»**: conferma prima di ogni modifica, chi l'ha fatta e quando; i moduli non disponibili sono raccolti in «Altri moduli del settore».
- **Console, «Funzioni»**: la casella «Admin» dice se decide anche l'amministratore.
- **Rete e CAA** vedono l'ultima modifica come fatta da loro, dall'azienda, dalla piattaforma o da altri, mai il nome di una persona o di un'altra rete.
- **Riepiloghi della Home**: con scadenze o documenti spenti la dashboard, la Mini App e la web app mostrano il resto. Prima, senza scadenze, il riepilogo era rifiutato per intero.
- **Web app**: senza assistente spariscono Parla e Assistente; senza documenti la sezione diventa «Pratiche»; senza scadenze non se ne parla. L'Account elenca i moduli attivi. Un'app già aperta si adegua al primo rifiuto del server o tornandoci dopo 10 minuti.
- Test: `tests/mobile-m10b.modules.test.ts`, `web/src/pages/own-features.test.tsx`, `mobile/src/app/m10b2.test.tsx`.
