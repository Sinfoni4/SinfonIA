# SinfonIA Mobile M10c: moduli aziendali e «Mostra a SinfonIA» nella Home

Stato: **approvato** il 27/12/2026 con le scelte consigliate (1a, 2a, 3a, 4a). Scritta: vedi in fondo. Origine: specifiche «Evoluzione Home» del titolare, 27/12/2026. Viene prima di M11, così le prove sui telefoni si fanno sulla Home definitiva. Punto di partenza: main `a1ef911`.

## Obiettivo
Due accessi nuovi nella Home, senza toccare la navigazione: un menu dei moduli dell'organizzazione e un comando rapido per foto e file, accanto a «Parla con SinfonIA».

## Che cosa c'è già
| Richiesta | Oggi | Manca |
|---|---|---|
| Moduli dell'organizzazione | Il server li dà già alla web app, che li elenca in Account | La riga nella Home e il pannello |
| Usare un modulo | Dashboard e Mini App di Telegram; nessuna schermata nella web app | Un modo per arrivarci |
| Archiviare nei Documenti | `POST /documents`, anche senza pratica: vero, usato dalla dashboard | Usarlo dal telefono |
| Mandare in una pratica | `POST /practices/:id/attachments`, già nella web app dalla pagina della pratica | La scelta della pratica |
| Analizzare con l'assistente | L'assistente riceve solo testo | Tutto: nessun punto del server accetta un file |
| Usare nel modulo attivo | La web app non ha moduli aperti | Tutto |

Le categorie dell'esempio (Mercato/Lavoro, Cooperative, Adempimenti) e TerritoryOS non esistono come moduli: non compaiono.

## Scelte (approvata sempre la a)
La **a** è quella consigliata.

| # | Domanda | Opzioni |
|---|---|---|
| 1 | Che cosa succede toccando un modulo? | **a)** Si apre la sua pagina nella dashboard, sulla stessa organizzazione. Se il modulo è acceso solo nella Mini App, il pannello lo dice. Su iPhone, con l'app installata, può essere chiesto di nuovo l'accesso. **b)** Nulla: il pannello dice solo dove si usa |
| 2 | Quali moduli si vedono? | **a)** Quelli accesi; l'amministratore vede a parte anche quelli che può accendere, con l'indicazione di farlo dalle Impostazioni della dashboard. **b)** Solo quelli accesi. **c)** Tutti quelli del settore |
| 3 | Destinazioni di un file | **a)** Due vere, «Archivia nei Documenti» e «Manda in una pratica» (in più rispetto alle specifiche), e due dichiarate «Non ancora disponibile»: assistente e modulo attivo. **b)** Solo le due vere, senza nominare le altre. **c)** Si rimanda tutto finché l'assistente non legge i file |
| 4 | Se l'amministratore ha spento qualcosa? | **a)** Come in M10b: senza assistente resta solo «Mostra», senza documenti solo «Parla», e la barra in basso perde le voci spente. **b)** Pulsanti e voci sempre visibili, con un avviso al tocco |

## Che cosa si fa
**Menu «Moduli aziendali»**
- Riga a tutta larghezza sotto «Organizzazione attiva»: icona griglia, testo, freccia.
- Pannello a tutto schermo con nome dell'organizzazione, griglia dei moduli e «Chiudi». Si chiude anche con Esc e con il tasto indietro del telefono; il fuoco resta nel pannello e poi torna alla riga.
- Nessun modulo acceso: il pannello lo dice.
- Cambiando organizzazione l'elenco cambia. L'indirizzo verso la dashboard porta l'organizzazione; se la persona non ne fa parte il server rifiuta, come oggi.

**Pulsante «Mostra a SinfonIA»**
- I due pulsanti affiancati e uguali, con etichetta sotto. L'alone si riduce sugli schermi stretti: nessuna sovrapposizione a 320 px. «Parla» passa da destra al centro e fa ciò che fa oggi.
- Pannello dal basso: «Scatta una foto», «Scegli una foto», «Carica un file».
- Prima di inviare: formato (PDF, JPEG, PNG, WEBP) e dimensione (10 MB), con un messaggio chiaro. Il server ricontrolla comunque.
- Dopo la scelta: anteprima della foto, oppure nome e dimensione del file, poi la destinazione. **Finché la persona non conferma, il file resta sul telefono**; annullando si perde.
- «Archivia nei Documenti» compare solo a chi può farlo. Il documento va in «da verificare» e si ritrova in Documenti → File.
- «Manda in una pratica» elenca le pratiche aperte in cui la persona può mandare documenti.
- Doppioni, connessione caduta ed esito incerto: gli stessi messaggi dell'invio di oggi.

**Non cambiano** logo, selettore, promemoria, barra in basso (nessuna sesta voce), colore scelto dall'amministratore. La demo resta com'è.

## File coinvolti
- `mobile/src/features/home`: `HomeView.tsx`, `HomePage.tsx`; nuovi `ModulesPanel.tsx`, `ShowSheet.tsx`.
- `mobile/src/design-system/home.css`; un pannello accessibile comune, con l'elemento `dialog` del browser.
- `mobile/src/features/pratica/SendDocument.tsx`: regole e messaggi dell'invio messi in comune.
- `web/src/session/session.tsx`: la dashboard si apre sull'organizzazione indicata (solo con la scelta 1a).
- Test in `mobile/src/app`, `web/src` e `web/e2e`.

Nessuna migrazione, nessuna libreria nuova, nessun nuovo punto del server.

## Limiti da sapere
- La differenza tra fotocamera, galleria e file la decide il telefono: su alcuni modelli «Scegli una foto» propone anche di scattarla. Si verifica in M11 su telefoni veri.
- Archiviando o mandando un file, SinfonIA ne legge i dati come fa oggi con ogni documento: fino all'accordo sui dati, solo documenti inventati.
- Far leggere una foto all'assistente è un piano a parte: serve un punto nuovo del server, e si collega alle bozze di SPE (F8b, F8c).

## Finito quando
I criteri di accettazione delle specifiche sono verificati: 320 px senza sovrapposizioni; menu usabile da tastiera e lettore di schermo; tre azioni distinte e annullabili; nessun file inviato senza conferma; funzioni mancanti dichiarate; nessuna regressione su Parla, Documenti, Attività e barra in basso.

## Che cosa c'è
- **Pannelli** (`mobile/src/design-system/ModalDialog.tsx`): elemento `dialog` del browser. Aperti, sono un passo della cronologia: «indietro» li chiude e resta nella Home.
- **Moduli** (`ModulesPanel.tsx`): solo quelli accesi che la persona può leggere. I collegamenti vanno a `/app/settore/<modulo>#org=<organizzazione>`; la dashboard porta alla pagina giusta e toglie l'organizzazione dall'indirizzo. Se il server la rifiuta, si apre l'ultima usata; se serve l'accesso, dopo il codice si apre quella chiesta.
- **Mostra** (`ShowSheet.tsx`): «Carica un file» accetta PDF, le foto hanno le loro due voci. Regole dell'invio comuni in `mobile/src/api/send-file.ts`.
- Con un solo pulsante (assistente o documenti spenti) la posizione resta quella di prima, come nella demo.
- Corretto: toccando Home l'indirizzo diventava `/m`, fuori dall'area dell'app installata (`/m/`).
- Test: `mobile/src/app/m10c.test.tsx`, `web/src/App.test.tsx`.
