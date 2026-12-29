# SinfonIA Mobile M11: prova su telefoni veri e chiusura

Stato: **approvato il 28/12/2026 con le scelte consigliate (1a, 2a, 3a, 4a, 5a, 6a)**. M11-1 unita e installata su staging il 28/12/2026; M11-2 unita e installata su staging il 28/12/2026; M11-3 in corso: vedi in fondo. Origine: `docs/mobile/PIANO.md`, fase M11. Punto di partenza: main `1350ef0`. È l'ultima fase della web app prevista dal piano.

## Obiettivo
Dare la web app a una persona vera, con il suo telefono, e non doverla aiutare: la trova, la installa, ci resta dentro, capisce che cosa succede quando manca la rete, riceve le versioni nuove.

## Che cosa ho trovato
| Punto | Oggi | Come l'ho visto |
|---|---|---|
| **Nessuno arriva alla web app** | Né la dashboard né le email la nominano: bisogna conoscere l'indirizzo `/m/`. Mancano anche le istruzioni per installarla | Cercato in tutto il codice |
| **Pagina bianca senza rete** | Dopo una sola apertura con la rete, riaprendola senza si vede una pagina vuota: è salvato un solo file. Dalla seconda apertura funziona | Provato in Chrome |
| **Accesso senza rete** | Chi non è entrato vede la pagina di accesso normale: non dice che manca la rete finché non prova | Provato in Chrome |
| **Accesso perso dopo una caduta di rete** | L'accesso si rinnova circa ogni 9 minuti e a ogni apertura. Se la risposta del rinnovo si perde, il rinnovo dopo sembra un furto e il server chiude la sessione: bisogna rifare l'accesso | Letto nel codice del server |
| **Nuova versione** | Chi tiene l'app aperta continua con quella vecchia, senza saperlo | Letto nel codice |
| **File vecchi sul telefono** | I file delle versioni passate non si cancellano; icone e logo di SinfonIA non si aggiornano mai | Letto nel codice |
| **Errore imprevisto** | Se una schermata si rompe, tutta l'app diventa bianca | Nessuna protezione nel codice, nemmeno nella dashboard |
| **Prove nel browser** | GitHub prova la dashboard in un browser vero, la web app no: per lei ci sono solo i test sulle singole parti | Letto nella configurazione |
| **Temperature sotto zero** | Su iPhone la tastiera dei numeri con la virgola non ha il segno meno: in HACCP non si scrive «-18» per un congelatore. Vale per la Mini App e la dashboard aperta dal telefono; la web app ha già il pulsante «Sotto zero» | Letto nel codice; da confermare su un iPhone |
| **Microfono della dettatura** | In dashboard e Mini App, se si lascia la pagina mentre il telefono chiede il permesso e poi lo si concede, il microfono può restare acceso. La web app è già protetta | Letto nel codice |

## Scelte da approvare
La **a** è quella consigliata.

| # | Domanda | Opzioni |
|---|---|---|
| 1 | Accesso perso dopo una caduta di rete | **a)** Il server accetta ancora il rinnovo precedente, **solo finché quello nuovo non è mai stato usato** e per 24 ore al massimo. Copre anche chi chiude l'app in ascensore e la riapre la sera. **b)** Lo accetta per 60 secondi: più stretto, ma non copre una galleria o un'app chiusa. **c)** Resta com'è: ogni tanto si rifà l'accesso con il codice |
| 2 | Nuova versione | **a)** Un avviso «C'è una nuova versione» con il pulsante «Aggiorna»: decide la persona, così non perde ciò che sta scrivendo. **b)** L'app si ricarica da sola |
| 3 | Come si arriva alla web app | **a)** Nella dashboard una voce «SinfonIA sul telefono», con il codice QR da inquadrare; la stessa proposta a chi accetta un invito. Nella web app, in Account, «Installa sul telefono» con i passi per iPhone e Android. **b)** Solo le istruzioni nella web app: l'indirizzo lo mandi tu. **c)** Chi apre la dashboard da un telefono viene portato alla web app: comodo, ma dal telefono non si raggiungerebbe più la dashboard |
| 4 | Prove automatiche nel browser | **a)** La web app in Chromium con lo schermo di un telefono, a ogni PR; l'iPhone si prova a mano. **b)** Anche nel motore di Safari (WebKit): trova qualche problema in più, ma non è un iPhone vero, allunga i controlli e scarica un altro browser a ogni giro |
| 5 | Prove su telefoni veri | **a)** Le fai tu su staging, con dati inventati e una guida passo per passo con le caselle da segnare; mi mandi gli esiti e correggo. Servono un iPhone e un Android. **b)** Anche 2 o 3 persone di TerreFVG: più vicino alla realtà, ma prima serve decidere che dati possono inserire |
| 6 | Le due anomalie di dashboard e Mini App (segno meno, microfono) | **a)** Si correggono qui, insieme alla web app. **b)** In un lavoro a parte |

**Sulla scelta 1, il rischio.** Oggi un rinnovo vecchio chiude subito la sessione. Con la **a**, chi rubasse il cookie potrebbe usarlo finché il telefono del proprietario non rinnova, di solito pochi minuti con l'app aperta e al massimo 24 ore. Al primo uso del rinnovo buono il server se ne accorge e chiude la sessione, come oggi. Il cookie non è leggibile dalle pagine e viaggia solo cifrato: per rubarlo serve il telefono o il computer sbloccato, e in quel caso si ruberebbe anche quello nuovo. Vale anche per la dashboard, perché l'accesso è lo stesso.

## Regole che non cambiano
- Sul telefono restano solo i file dell'app e l'ultima organizzazione usata. Mai documenti, risposte del server, token o audio.
- Senza rete l'app si apre e lo dice, ma **non si lavora**: l'uso senza rete e le notifiche push restano rimandati (scelta 6a del piano iniziale).
- Un errore imprevisto si mostra alla persona con «Ricarica»; non parte nessun invio di dati a servizi esterni.
- Nessuna libreria nuova. Per il codice QR si usa quella che la dashboard ha già.
- Se la web app è spenta sul server, nessuna pagina la propone.

## Fasi
Ogni fase è una PR, con i suoi via libera per push, unione e installazione.

**M11-1: tenuta dell'app**
- Senza rete: tutti i file dell'app salvati alla prima apertura, avviso nella pagina di accesso, file vecchi cancellati.
- Avviso di nuova versione, anche tornando nell'app dopo ore.
- Rinnovo dell'accesso (scelta 1). Con a o b serve **una piccola migrazione**: due colonne in più sulla sessione, nessun dato modificato; chi è entrato resta entrato.
- Pagina di errore al posto della pagina bianca, in web app e dashboard.
- Segno meno e microfono (scelta 6).

**M11-2: arrivarci e provarla da soli**
- «SinfonIA sul telefono» nella dashboard, proposta dopo un invito, «Installa sul telefono» in Account.
- Prove complete nel browser: accesso, voce di un registro, documento in una pratica, scadenza confermata, collega senza permesso, senza rete, nuova versione.
- Accessibilità di ogni schermata con gli stessi controlli della dashboard: nomi, contrasto, tastiera, pulsanti da almeno 44 px, 320 px di larghezza, testo ingrandito. Il contrasto si prova anche con i colori scelti dall'amministratore.

**M11-3: telefoni veri**
- La guida `docs/mobile/PROVA_TELEFONI.md`, circa 20 passi per telefono.
- Le tue prove, poi le correzioni in una o più PR.

## Che cosa si prova sui telefoni
| Prova | Perché serve un telefono vero |
|---|---|
| Installazione, icona, apertura a schermo intero | Su iPhone e Android i passi sono diversi |
| Foto dalla fotocamera e dalla galleria, foto HEIC dell'iPhone | La conversione la fa il telefono |
| «Salva» e «Condividi» di un documento | Nell'app installata si comportano in modo diverso |
| Permesso del microfono, registrazione, trascrizione | L'iPhone registra in un altro formato |
| Tastiera sopra la conversazione e i moduli, segno meno | Lo spazio che resta cambia da telefono a telefono |
| Ripresa dopo ore, dopo un riavvio, dopo la modalità aereo | È il telefono che chiude l'app in secondo piano |
| VoiceOver e TalkBack su accesso, Home e un registro | I lettori di schermo leggono in modo diverso |
| Avviso di nuova versione dopo un'installazione su staging | Si vede solo con due versioni vere |

La voce passa da Mistral: **solo frasi inventate**, finché non c'è l'accordo sui dati.

## Limiti da sapere
- Su iPhone l'app si installa solo a mano, da «Condividi» e poi «Aggiungi alla schermata Home»: un pulsante che lo faccia da solo non esiste. Su Android il pulsante c'è solo nei browser che lo permettono.
- Su iPhone l'app installata può chiedere di nuovo l'accesso anche se si era già entrati nel browser.
- Chi ha già la versione di oggi aperta non vede l'avviso alla prima installazione di M11-1: lo vede da quella dopo.
- Un invito si accetta ancora nella dashboard; da lì si passa alla web app.
- Le prove su un iPhone e un Android non coprono tutti i modelli.

## Finito quando
Dopo una sola apertura l'app si apre senza rete e lo dice; una risposta persa durante il rinnovo non fa rifare l'accesso, e un cookie già sostituito e usato chiude ancora la sessione; chi tiene l'app aperta viene avvisato della nuova versione senza perdere ciò che scrive; un errore non lascia una pagina bianca; una persona invitata arriva alla web app e la installa senza chiedere aiuto; le prove nel browser girano a ogni PR; tutti i passi della guida sono riusciti su un iPhone e un Android, oppure ciò che non va è scritto; dashboard, Mini App e bot funzionano come prima.

## M11-1: che cosa c'è
- **Rinnovo dell'accesso** (`src/core/identity/login.service.ts`): la sessione ricorda il cookie sostituito dall'ultimo rinnovo e lo accetta finché quello nuovo non è mai stato usato, per 24 ore dalla prima risposta persa. Usarlo di nuovo non allunga il termine. Usato il nuovo, il vecchio chiude la sessione come prima; anche una risposta creduta persa e poi usata da altri la chiude. Anche l'uscita vale con il cookie precedente. Migrazione `20270329100000_session_previous_refresh`: due colonne vuote, chi è entrato resta entrato.
- **File dell'app** (`mobile/public/sw.js`, `mobile/build/app-files.ts`): alla prima apertura si salvano tutti insieme; ogni versione ha la sua memoria e quella vecchia si cancella solo quando la nuova è completa. Restano fuori le risposte del server e i caratteri di riserva per browser vecchi.
- **Nuova versione** (`mobile/src/app/avvisi`): l'app confronta i propri file con quelli della pagina del server, ogni 30 minuti da aperta e tornando nell'app dopo almeno 5. Decide la persona quando aggiornare; riaprendo l'app si ha comunque l'ultima.
- **Senza rete** la pagina di accesso lo dice subito, e l'avviso sparisce quando la rete torna.
- **Pagina di errore** al posto di quella bianca, nella web app, nella dashboard e nella Mini App. Non si invia niente a nessuno.
- **Sotto zero** in dashboard e Mini App: pulsante «±» accanto al valore delle temperature e ai limiti del piano HACCP.
- **Dettatura**: se il permesso arriva quando la pagina è già chiusa, il microfono si spegne subito.

**Limite.** La memoria senza rete della dashboard resta com'era: alla prima riapertura senza rete può ancora essere vuota.

## M11-2: che cosa c'è
- **«SinfonIA sul telefono»** nella dashboard, tra gli Strumenti (`web/src/pages/PhonePage.tsx`): codice QR, indirizzo da copiare, passi per iPhone e Android. La vede chiunque entri, solo se sul server è impostata `MOBILE_DIST_DIR`: lo dice `mobileApp` in `GET /auth/me`.
- **Dopo un invito** la Home lo propone una volta (`PhoneOffer.tsx`); si può chiudere.
- **«Installa sul telefono»** in Account (`mobile/src/features/account/InstallApp.tsx`): il pulsante dove il browser lo permette, altrimenti i passi per quel telefono. Dentro l'app installata non compare.
- **Corretto:** Account diceva che i moduli non si usano da questa app; da M10d si aprono dalla Home.
- **Prove nel browser** (`web/e2e/mobile`), a ogni PR: voce di un registro, pratica e scadenza dall'assistente solo dopo il «sì», documento in una pratica, collega senza permesso, nuova versione, riapertura senza rete. Dati inventati da `scripts/e2e/mobile-seed.ts`. In locale: `npm run mobile:build`, poi `npm run web:e2e`.
- **Accessibilità** di tutte le schermate, dei moduli e dei pannelli, con un colore scelto dall'amministratore: nomi, contrasto, un titolo, pulsanti da almeno 44 px, fuoco della tastiera, 320 px, testo al 200%. Ingranditi i pulsanti di Documenti e dell'Assistente, che erano da 42 px.

**Limite.** Se nel Chromium di GitHub il service worker non si registra, come già succede per la dashboard, la prova senza rete lì si salta: resta in locale e sui telefoni veri.

## M11-3: a che punto è
- **La guida** `docs/mobile/PROVA_TELEFONI.md`: 22 passi per Android, da cui si comincia, e una parte con ciò che cambia su iPhone.
- **Corretto preparandola:** nei registri non c'era il pulsante per i numeri sotto zero (temperatura di «Osservazione in campo»). Ora c'è nella web app, nella dashboard e nella Mini App, solo dove il valore può essere negativo.
- **Trovato sul telefono Android:** in Documenti, nelle pratiche e nei moduli il dito non faceva scorrere la pagina. Le versioni recenti di Chrome fermano lo scorrimento su un riquadro con `overscroll-behavior: contain` anche se non ha niente da scorrere. Corretto in `documenti.css`; ora una prova trascina il dito su ogni schermata. Vale nei browser recenti: il Chrome 124 di un PC non mostra il difetto.
- **Foto dalla fotocamera:** oltre i 10 MB, o in formato HEIC, venivano rifiutate. Ora si alleggeriscono sul telefono (`readyFile` in `features/moduli/upright.ts`) ovunque si può scattare una foto; quelle già accettate dal server partono com'erano.
- **Fotocamera dentro SinfonIA:** con quella del telefono Android può chiudere la pagina per liberare memoria, e la foto si perde senza un errore. «Scatta una foto» ora resta nell'app (`features/fotocamera`), ovunque; quella del telefono resta come alternativa e dove il browser non dà la fotocamera.
- **Android, 29/12/2026:** la foto scattata dentro SinfonIA arriva nei Documenti. Restano da confermare la leggibilità del testo piccolo e l'avviso di nuova versione (passo 22).
- **Da fare:** la prova su iPhone, con la parte dedicata della guida.
