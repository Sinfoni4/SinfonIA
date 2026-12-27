# SinfonIA Mobile: piano per collegare la web app

Stato: **approvato** il 26/12/2026 con le scelte consigliate (1a, 2a, 3a, 4a, 5a, 6a). M7, M8, M9 e M10: in main, accese su staging dal 26/12/2026. Prima di M11 c'è M10b, aspetto e moduli scelti dall'amministratore (`docs/mobile/PIANO_M10B.md`); M11 da fare. Punto di partenza: la demo M6 (cartella `sinfonia-mobile-pwa`, fuori da questo repository) e SinfonIA in main `b093c2f`.

## Obiettivo
Dalla demo con dati finti a un'app vera per il telefono: la persona entra con email e codice, vede le sue pratiche, scadenze e documenti, manda un documento, parla e scrive con l'assistente. Senza Telegram.

## Che cosa c'è già
| Schermata | Oggi nella demo | Sul server |
|---|---|---|
| Home | nome e promemoria finti | `GET /auth/me`, `GET /miniapp/summary` |
| Attività | settimana e pratiche finte | `GET /miniapp/summary`: aperte, scadenze entro 30 giorni, al massimo 20 voci per elenco; niente «completate» |
| Documenti | elenco, ricerca e filtri su dati finti | pratiche, checklist, allegati, caricamento e download già pronti |
| Assistente | risposte predefinite | `POST /miniapp/chat`, con i pulsanti di conferma |
| Parla | nessun microfono, bozza precompilata | `POST /voice/transcriptions` (2 minuti, audio non conservato) |
| Accesso | assente | email e codice, scelta dell'organizzazione, già usati dalla dashboard |

Mancano sul server solo la pubblicazione sotto `/m/` e ciò che emergerà collegando Attività e Documenti.

## Tre problemi trovati leggendo il codice
1. **Le due app si cancellano i file a vicenda.** Il service worker della dashboard (`web/public/sw.js`), quando si aggiorna, elimina tutte le cache dello stesso indirizzo, anche quella di `/m/`. Va corretto prima di pubblicare.
2. **Due finestre insieme possono chiudere la sessione.** Dashboard e web app userebbero lo stesso cookie. Se rinnovano l'accesso nello stesso istante, il server può crederlo un furto e chiudere la sessione (`login.service.ts`, `checkSession`). Può succedere già oggi con due schede della dashboard. Si risolve facendo rinnovare una finestra alla volta, in tutte e due le app.
3. **La cartella della web app non ha nessun commit**, quindi nessuna cronologia.

## Scelte da approvare
La **a** è quella consigliata.

| # | Domanda | Opzioni |
|---|---|---|
| 1 | A che cosa serve, accanto a dashboard e Mini App? | **a)** È l'app per chi non usa Telegram. La Mini App resta com'è, la dashboard resta per l'ufficio. **b)** Prende col tempo il posto della Mini App. **c)** Nessuna app nuova: si porta questa grafica nella dashboard da telefono |
| 2 | Dove sta il codice e chi lo scrive? | **a)** Nella cartella `mobile/` di questo repository: stessi controlli, stessa installazione, contratti sempre allineati. La sviluppo io; Cursor non lavora sugli stessi file. **b)** Repository separato e privato, con installazione a parte |
| 3 | Come si entra? | **a)** Email e codice, con la stessa sessione della dashboard. **b)** Anche con impronta o volto: lavoro in più su server e sicurezza |
| 4 | Che cosa fa «Parla»? | **a)** Registra, mostra il testo da controllare, lo manda all'assistente, che chiede conferma prima di scrivere. **b)** Compila un modulo a campi come nella demo: serve una parte nuova sul server |
| 5 | Che cosa c'è nella prima versione? | **a)** Le cinque schermate, con invio di documenti. Registri di settore e quaderno restano in dashboard e Mini App. **b)** Anche il quaderno di campagna |
| 6 | Notifiche sul telefono e uso senza rete? | **a)** Dopo, con un piano loro: conservano dati sul telefono o passano da servizi esterni. **b)** Subito |

## Fasi
Ogni fase è una PR, con i suoi via libera per push, unione e installazione.

**M7: casa e pubblicazione**
- Codice in `mobile/`, senza `node_modules`, build, zip e immagini doppie; la cartella di partenza non si tocca.
- Il server pubblica `/m/` solo se configurato: installata, resta spenta.
- Corretto il problema 1. Controlli automatici anche per `mobile/`.

**M8: accesso e Home**
- Email e codice, scelta e cambio dell'organizzazione, uscita. Token solo in memoria.
- Corretto il problema 2 in entrambe le app.
- Home con nome, promemoria veri e, se c'è, logo dell'organizzazione.
- La modalità demo resta per le presentazioni, separata: la versione pubblicata sotto `/m/` non contiene dati finti.

**M9: Attività e Documenti**
- Scadenze e pratiche vere; dettaglio della pratica con documenti presenti, mancanti e da verificare.
- Invio di un documento dalla fotocamera o dai file, apertura e download.
- Lo stato «completata» si mostra solo dove il server lo fornisce; non si inventa nell'app.

**M10: Assistente e Parla**
- Conversazione vera con i pulsanti di conferma; microfono vero, testo sempre modificabile prima dell'invio.
- Se l'assistente AI è spento per l'organizzazione, «Parla» lo dice e propone di scrivere.

**M11: prova e accensione**
- Prove complete nel browser, accessibilità, avviso di nuova versione.
- Senza rete alla prima riapertura la pagina resta bianca, perché i file non sono ancora tutti salvati: deve dire che manca la connessione.
- Prova su un iPhone e un Android: installazione, microfono, fotocamera, ripresa dopo ore, senza rete.
- Accensione su staging, con via libera a parte.

## Regole
- Ogni permesso lo decide il server; l'app nasconde solo ciò che non serve mostrare.
- Sul telefono restano i file dell'app e l'ultima organizzazione usata. Mai documenti, risposte del server, token o audio.
- Nessuna libreria nuova oltre a quelle che la demo usa già, senza chiederlo.
- Voce e domande libere passano da Mistral, come nella Mini App: finché non c'è l'accordo sui dati, solo dati inventati.
- La demo su Netlify resta una demo: non va collegata al server.

## Fuori da questo piano
Notifiche push, uso senza rete, pubblicazione sugli store, lavoro per delega, registri di settore, foto di etichette (arrivano con SPE F8b in Mini App e dashboard; qui si valutano dopo).

## Finito quando
Una persona senza Telegram installa l'app, entra, vede le sue pratiche, manda un documento mancante e crea una scadenza a voce confermandola, su iPhone e Android; un collega senza permesso non vede quelle pratiche; dashboard e Mini App funzionano come prima.

## M7: che cosa c'è
- Il codice della demo M6 in `mobile/`, con le stesse regole di stile del resto; le schermate non cambiano. Immagini di progetto e demo già compilata restano nella cartella di partenza, che non si è toccata e non si aggiorna più.
- `MOBILE_DIST_DIR`: cartella delle pagine pubblicate sotto `/m/`. Senza, `/m/` non esiste. **Non va impostata prima di M8**: le schermate mostrano ancora dati finti.
- La dashboard, aggiornandosi, elimina solo le proprie cache (`web/public/sw.js`).
- I controlli su GitHub verificano anche `mobile/`: tipi, stile, test, build, dipendenze.
- Comandi in `mobile/README.md`; test in `tests/mobile-m7.pages.test.ts`.

## M8: che cosa c'è
- **Accesso** con email e codice, scelta e cambio dell'organizzazione, uscita (`mobile/src/session/session.tsx`, `mobile/src/features/accesso`, `account`). Token solo in memoria; sul telefono resta solo l'identificativo dell'ultima organizzazione, con un nome diverso da quello della dashboard. Gli inviti si accettano ancora dalla dashboard.
- **Senza rete non si esce**: l'app lo dice e riprende quando la rete torna. Se l'uscita non arriva al server, lo dice.
- **Problema 2 corretto** in entrambe le app: chi tocca il cookie di accesso aspetta gli altri, con un blocco del browser comune a tutte le finestre (`cookie-lock.ts`, uguale in `web/` e `mobile/`; lo controlla `tests/mobile-m8.session.test.ts`).
- **Se nel browser entra un'altra persona**, l'app aperta torna all'accesso invece di lavorare a suo nome.
- **Home** con nome e logo dell'organizzazione e fino a quattro promemoria contati da `GET /miniapp/summary`; oltre 20 voci scrive «almeno».
- **Demo separata** in `mobile/src/demo` (`npm run dev:demo --prefix mobile`, `build:netlify`). L'app sotto `/m/` non contiene dati finti (`tests/mobile-m8.live.test.ts`): le schermate non ancora collegate dicono «In preparazione».

**Da decidere prima di accendere (M11).** Se la rete cade mentre arriva la risposta di un rinnovo, il telefono resta con il cookie vecchio e al rinnovo dopo il server chiude la sessione, come per un furto: bisogna rifare l'accesso. Sul telefono può capitare più spesso che in ufficio. Si risolverebbe accettando il cookie precedente per pochi secondi, ma è una scelta di sicurezza sul server.

## M9: che cosa c'è
- **Attività** (`mobile/src/features/attivita`): scadenze dei prossimi 30 giorni e passate, documenti richiesti e da verificare, in ordine di data; toccando un giorno si vede solo quello. Sotto, le pratiche aperte. I dati sono quelli di `GET /miniapp/summary`: solo cose ancora aperte, al massimo 20 per tipo, e l'app lo dice.
- **Documenti** (`mobile/src/features/documenti`): tutte le pratiche, anche chiuse, con ricerca e filtri fatti dal server («Completata» è lo stato del server), e tutti i file visibili alla persona (archivio, pratiche, registri).
- **Pagina di una pratica** (`mobile/src/features/pratica`): documenti previsti (presenti, da verificare, mancanti, da rifare con il motivo), richieste aperte, file inviati.
- **Invio** dalla fotocamera o dai file, collegato alla richiesta o al documento previsto. Un file già mandato riparte solo se la persona conferma. Se la rete cade durante l'invio l'app non dice né sì né no: fa controllare i file inviati. Il pulsante c'è solo per chi il server accetta: chi ha aperto la pratica o la persona per cui è aperta, a pratica non chiusa.
- **Apertura**: le foto si vedono nella pagina, gli altri file si salvano o si condividono. Restano in memoria finché sono aperti; sul telefono si salvano solo con «Salva».
- **Sul server** cambia solo un'etichetta: nel registro delle attività un documento mandato da qui risulta dall'«app per il telefono» e non dalla dashboard.
- Le schermate finte di Attività e Documenti sono in `mobile/src/demo`.

**Da provare su telefoni veri (M11):** fotocamera, foto HEIC dell'iPhone scelte dalla galleria (l'app chiede il JPEG, la conversione la fa il telefono), «Salva» e «Condividi» nell'app installata.

## M10: che cosa c'è
- **Assistente** (`mobile/src/features/assistente`): la stessa conversazione del bot, con i pulsanti dell'ultima risposta. Sta solo in memoria: resta passando da una sezione all'altra e sparisce chiudendo l'app, uscendo o cambiando organizzazione. Un messaggio alla volta; se la risposta non arriva l'app non dice né sì né no e non rimanda da sola.
- **Parla** (`mobile/src/features/parla`): microfono vero, al massimo 2 minuti, testo da controllare e correggere, poi «Manda all'assistente». Il microfono si spegne finendo, annullando, lasciando la pagina o mettendo l'app in secondo piano. L'audio non si conserva, né sul telefono né sul server. Se la voce è spenta o il telefono non dà il microfono, lo dice e propone di scrivere.
- **Conferma prima di scrivere (scelta 4a), sul server**: nel bot e nella Mini App «crea pratica», «nuova scadenza» e «chiudi scadenza» si eseguono subito. Per i messaggi che arrivano da questa app il server mostra che cosa scriverebbe e lo fa solo dopo «sì», entro 5 minuti; vale anche per una pratica proposta dall'intelligenza artificiale. Bot e Mini App restano come prima.
- **Scadenze con parole normali**, sempre solo da questa app: «crea una scadenza per il DURC il 31 dicembre» (`src/interface/conversation/deadline.sentence.ts`). Le capiscono regole locali, non l'intelligenza artificiale; senza anno vale la prossima volta che quel giorno arriva; senza giorno lo chiede.
- L'assistente c'è anche dove la Mini App di Telegram è spenta, se è impostata `MOBILE_DIST_DIR`.
- Le schermate finte di Assistente e Parla sono in `mobile/src/demo`.

**Limiti.** Alcune risposte del quaderno di campagna rimandano alla Mini App per foto e note: da qui si completano nella dashboard (scelta 5a). I file si mandano dalla pagina della pratica, non nella conversazione.

**Da provare su telefoni veri (M11):** permesso del microfono nell'app installata, registrazione su iPhone (formato `audio/mp4`), tastiera sopra la conversazione, trascrizione vera con frasi inventate.
