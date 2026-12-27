# SinfonIA Mobile M10d: i moduli dentro la web app

Stato: **approvato il 27/12/2026 con le scelte consigliate (1a-6a)**; M10d-1, M10d-2 e M10d-3 scritte. Origine: richiesta del titolare, 27/12/2026. Viene prima di M11. Punto di partenza: main `959ef9e`. Sostituisce la scelta 1a di M10c (il modulo si apriva nella dashboard) e la parte della scelta 5a del piano iniziale che lasciava i registri a dashboard e Mini App.

## Obiettivo
- **Web app: l'assistente sul lavoro.** Chi è in campo, in cantina, in laboratorio o in viaggio registra ciò che fa: tocca il modulo e resta nella web app, come dal menu della Mini App.
- **Dashboard: il luogo dove completare e avere il quadro.** I responsabili trovano i dati raccolti, correggono, approvano, esportano.

I dati sono gli stessi: una voce scritta dal telefono è subito nella dashboard, senza copie né sincronizzazioni.

## Che cosa c'è già
| Moduli | Mini App | Server |
|---|---|---|
| **Sette registri**: quaderno di campagna, DVR, fascicolo PAC, carburante agricolo, BIO, formazione, patentini | Elenco, nuova voce, rettifica, annullamento, foto e PDF, dettatura | Pronto |
| **HACCP** | Controlli da fare, rilevazione con foto, non conformità, lotti, richiami | Pronto |
| **Rifiuti** | Giacenze, scadenze, carico, quarta copia del formulario | Pronto |
| **Rimborso accise** | Fatture anche da foto, mezzi, km | Pronto |
| **Cantina** | Sola lettura: vasi, giacenze, operazioni, scadenze | Pronto |
| **Terreni, Campagne PAC, Bandi** | Nessuna schermata | Letture pronte; schermate da disegnare |
| **Avvio e variazioni d'impresa** | «In preparazione» | Non esiste ancora |

## Chi vede che cosa, oggi
- **Collaboratore**: nei sette registri scrive, e vede solo le proprie voci. In HACCP registra i controlli affidati a lui. In rifiuti, accise, cantina, terreni, PAC e bandi non può scrivere.
- **Operatore e amministratore**: tutta l'organizzazione. Nella dashboard ogni voce dei registri dice da chi è stata inserita; il quaderno ha anche la revisione (incompleta, da controllare, approvata).
- **Associazione, cooperativa, rete**: ogni azienda associata è un'organizzazione a sé. Chi la rappresenta **non vede le sue voci** solo perché è associata: vede statistiche aggregate (da almeno 5 aziende) e, dove l'azienda ha dato una **delega**, i registri compresi nella delega. È la regola approvata il 05/11/2026 (D3, D4).

## Scelte da approvare
La **a** è quella consigliata.

| # | Domanda | Opzioni |
|---|---|---|
| 1 | Che cosa si fa in un modulo dal telefono? | **a)** Ciò che fa la Mini App, con la grafica della web app. Terreni, Campagne PAC e Bandi in sola lettura. **b)** Solo inserire, senza rettificare né annullare. **c)** Tutto ciò che fa la dashboard: lavoro molto più lungo e schermate fitte |
| 2 | Quale interruttore accende un modulo nella web app? | **a)** Nessuno nuovo: c'è se è acceso nella dashboard o nella Mini App. HACCP, rifiuti, accise, cantina, terreni, PAC e bandi devono essere accesi nella dashboard, come il server chiede già oggi. **b)** Un terzo interruttore «Web app», deciso dall'amministratore: serve una migrazione, e i moduli vanno accesi uno a uno |
| 3 | Resta un collegamento alla dashboard? | **a)** Sì, in fondo al modulo, «Completa nella dashboard», solo per operatori e amministratori. **b)** No, da nessuna parte |
| 4 | Voci non finite dal telefono | **a)** Nel quaderno si può salvare una bozza, che l'ufficio completa nella dashboard: il server lo prevede già. Gli altri registri chiedono i campi obbligatori, come oggi. **b)** Bozze in tutti i registri: serve lavoro sul server, con un piano suo |
| 5 | Il quadro completo per i responsabili | **a)** Un piano subito dopo questo (M10e): una pagina «Dati raccolti» nella dashboard con chi ha inserito che cosa, in quale modulo, che cosa manca. **b)** Dentro questo piano: i moduli nella web app arrivano dopo. **c)** Bastano le pagine di oggi |
| 6 | Dati delle aziende associate | **a)** Resta la delega data dall'azienda; M10e raccoglie in un solo posto ciò che le deleghe permettono di vedere. **b)** L'associato condivide da solo aderendo: cambia D3 e D4 e i rapporti sulla privacy con le aziende, da decidere con il consulente legale prima di scrivere codice |

## Fasi
Ogni fase è una PR, con i suoi via libera per push, unione e installazione.

**M10d-1: il menu e i sette registri**
- Il pannello «Moduli aziendali» porta a `/m/moduli/<modulo>`. «Indietro» torna al pannello, poi alla Home; la barra in basso resta.
- Elenco con ricerca e «carica altre»; nuova voce con i campi del server (scelte, prodotto dal catalogo, appezzamento, operatore, attrezzatura); rettifica e annullamento con il motivo; foto e PDF; dettatura delle note.
- Uscendo con dati non salvati l'app lo chiede. Se la rete cade durante il salvataggio non dice né sì né no, fa controllare l'elenco e non rimanda da sola.
- Il quaderno dettato all'assistente funziona anche dove è acceso solo nella dashboard: oggi chiede che sia acceso nella Mini App.
- La cronologia di una voce dice che è arrivata dalla web app.

**M10d-2: HACCP, rifiuti, accise, cantina**
- Le stesse azioni della Mini App. Chi può solo leggere non vede pulsanti che il server rifiuterebbe.

**M10d-3: terreni, campagne PAC, bandi**
- Terreni: appezzamenti con superficie e coltura. PAC: stato della campagna e che cosa manca. Bandi: aperti, scadenza, stato della domanda.

## Come
- Schermate nuove in `mobile/src/features/moduli`, con la grafica della web app e il colore dell'organizzazione. Le regole dei moduli (campi, conversioni, messaggi d'errore) non si riscrivono: si usano quelle di `web/src/api`, con un controllo automatico che restino uguali.
- Sul server solo due ritocchi: provenienza «web app» nella cronologia dei registri e la regola 2a per il quaderno nell'assistente. Nessuna libreria nuova. Correzione in corso d'opera: serve una piccola migrazione, perché il database accetta solo le provenienze che conosce.
- Bot, Mini App e dashboard si comportano come prima; la demo resta com'è.

## Limiti da sapere
- Serve la rete: l'uso senza connessione resta rinviato (scelta 6a del piano iniziale). In campo senza segnale la voce non si salva.
- La dettatura passa da Mistral: fino all'accordo sui dati, solo dati inventati.
- La destinazione «Usa nel modulo» di «Mostra a SinfonIA» resta non disponibile: foto e file si allegano dentro la voce.
- Lettura automatica di etichette e targhette: arriva con SPE F8b e F8c.

## Finito quando
Un collaboratore senza Telegram apre un modulo dalla Home, registra un trattamento con una foto e lo ritrova nell'elenco senza uscire dalla web app; il responsabile lo vede nella dashboard con il nome di chi l'ha inserito; un altro collaboratore non lo vede; un modulo spento non si apre nemmeno con l'indirizzo diretto; a 320 px nulla si sovrappone; Mini App e dashboard funzionano come prima.

## Che cosa c'è (M10d-1)
- **Server**: percorsi `/mobile/sector/<modulo>/records`, gli stessi della Mini App. Il modulo c'è se è acceso nella dashboard o nella Mini App; permessi e visibilità non cambiano. Provenienza `mobile`, «app per il telefono» nella cronologia. Vale anche per il quaderno nell'assistente.
- **Migrazione** `20270328100000_register_mobile_channel`: aggiunge `mobile` alle provenienze ammesse; nessun dato cambia. Rollback in `prisma/rollback`.
- **Schermate** in `mobile/src/features/moduli`: elenco, voce nuova, voce con file, rettifica e annullamento, dettatura dei campi lunghi. Una voce nuova parte dal giorno di oggi.
- **Regole comuni**: `mobile/src/api/sector.ts` è la copia di `web/src/api/sector.ts`; `tests/mobile-m10d.rules.test.ts` controlla che restino uguali.
- **Esito incerto**: l'app mostra le ultime voci scritte dalla persona, così vede se c'è già.
- I file dei registri in Documenti si aprono anche con il modulo acceso solo nella Mini App.
- Test: `mobile/src/app/m10d.test.tsx`, `tests/sector-records.test.ts`, `tests/chat-field-book-4e.test.ts`. Provato in Chrome a 390, 360 e 320 px; dettatura e telefoni veri restano da provare.

## Che cosa c'è (M10d-2)
- **HACCP**: punti da rilevare, rilevazione (valore, oppure conforme / non conforme; lotto se richiesto), foto collegata, non conformità aperte. Chi vede tutto trova anche ritiri e richiami da avvisare e la ricerca di un lotto. Accanto alle temperature c'è il tasto «−»: la tastiera dei numeri dell'iPhone non ha il segno meno.
- **Rifiuti**: scadenze, deposito, nuovo carico, quarta copia di un FIR con foto o PDF.
- **Accise**: rimborso del trimestre, fatture da rivedere e da validare, fattura nuova da PDF o da foto (fino a 6 pagine), mezzi da confermare, km.
- **Cantina**: sola lettura, come nella Mini App.
- **Chi può scrivere** lo decide il server: un collaboratore rileva i punti affidati a lui, negli altri tre moduli legge soltanto e non vede i pulsanti.
- **Acceso dove**: questi quattro moduli devono essere accesi nella dashboard; accesi solo per la Mini App non si aprono, perché il server li rifiuterebbe.
- **Esito incerto**: rilevazione, carico e fattura mostrano gli ultimi arrivati prima di rimandare; la quarta copia non si registra due volte.
- **Numeri**: un carico «1.200» viene fermato, perché può essere milleduecento o uno e due decimi. I km partono come sono scritti e li interpreta il server. Lo stesso ora nella Mini App, dove «138300.5» diventava dieci volte tanto.
- **Regole comuni**: le copie da `web/src/api` sono nove, controllate da `tests/mobile-m10d.rules.test.ts`.
- **Server**: l'elenco delle scadenze rifiutava le categorie scritte da SinfonIA (rifiuti, HACCP, PAC, bandi, cantina, accise). Corretto: ora le scadenze dei rifiuti si vedono anche nella Mini App. Nessuna migrazione.
- Codice in `mobile/src/features/moduli` (`haccp`, `rifiuti`, `accise`, `cantina`); test in `mobile/src/app/m10d2.test.tsx`. Provato in Chrome a 390, 360 e 320 px; fotocamera, dettatura e telefoni veri restano da provare.

## Che cosa c'è (M10d-3)
- **Terreni**: appezzamenti con superficie e coltura della campagna scelta, ricerca quando sono molti, che cosa controllare. Aprendone uno: colture con semina e raccolta, particelle di oggi. Le colture vengono dall'ultima versione approvata del piano, altrimenti dalla bozza, e la pagina lo dice.
- **Campagne PAC**: stato, che cosa manca, richieste da rispondere, anomalie aperte, adempimenti da fare, interventi.
- **Bandi**: le domande dell'azienda e i bandi per lei; aprendone uno, chiusura, importi, documenti, requisiti e fonte ufficiale.
- **Sola lettura**: nessuna scrittura da queste schermate. Devono essere accesi nella dashboard.
- Se una parte non si legge, le altre si vedono e quella dice l'errore: non sembra vuota. Gli elenchi lunghi mostrano dieci righe per volta.
- **Tutti i moduli costruiti si aprono ora nella web app**: il pannello non rimanda più alla dashboard.
- Nessuna modifica al server, nessuna migrazione. Codice in `mobile/src/features/moduli` (`terreni`, `pac`, `bandi`); test in `mobile/src/app/m10d3.test.tsx`. Le copie da `web/src/api` sono quindici.
