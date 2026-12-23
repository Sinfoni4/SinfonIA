# SPE — Fase F3c: i layout alla prova delle fatture vere

Stato: **approvato** il 23/12/2026 con le scelte consigliate (1a, 2a, 3a). Base: F3b in main (PR #218) e su staging (deploy101). Nessuna organizzazione legge ancora con SPE.

## Obiettivo
Far leggere bene a SPE le due stampe più comuni delle fatture del gasolio, AssoSoftware (`assosoftware.v1`) e fattura elettronica (`fatturapa_sdi.v1`), misurandolo su fatture vere prima di proporre il passaggio di un'organizzazione.

## Punto di partenza (misura locale del 23/12/2026)
38 fatture vere di un'impresa, da dicembre 2023 a novembre 2026, ognuna in **entrambe** le stampe: 6 PDF con testo. 35 hanno carburante, 3 no. Analisi in locale: niente database, OCR o servizi esterni; solo conteggi e testo mascherato.

| | Stampa fattura elettronica | Stampa AssoSoftware |
|---|---|---|
| Fatture separate | 38/38 | 38/38 |
| Formato nuovo (da giugno 2025, 17 con carburante) | targhe e date complete, 12 senza bloccanti | 0 senza bloccanti: targhe mancanti, 2 fatture senza carburante letto |
| Formato vecchio (fino a maggio 2025, 18 con carburante) | 0 senza bloccanti: mancano targhe, date e circa il 2% dell'imponibile | 0 righe lette |

Il lettore di prima tratta ogni PDF come una sola fattura. Le regole SAVO non cambiano i risultati.

## Cause trovate
| # | Causa | Stampa | Effetto |
|---|---|---|---|
| 1 | Formato vecchio: una riga a importo zero «(sigla) - TARGA Erogazione del gg/mm/aa - Ore - Km» precede il prodotto. La targa c'è solo sul primo rifornimento del gruppo e vale per i successivi | entrambe | targhe e date mancanti |
| 2 | Formato vecchio: «GASOLIO AUTOTRAZIONE» e «ADBLUE (UREA)» senza «del gg.mm.aaaa»; il layout apre la riga solo con «del» | AssoSoftware | nessuna riga |
| 3 | «CONTRIBUTO PER SERVIZI …» non riconosciuto (110 righe) | entrambe | circa il 2% dell'imponibile, `TOTALS` |
| 4 | Intestazione «Erogazioni Scheda / numero-Targa / TARGA» spezzata su tre righe; `joinNext` ne unisce due | AssoSoftware | targa mancante in 16 blocchi su 31 della stampa più recente |
| 5 | Nome del prodotto spezzato su più righe prima di «del» | AssoSoftware | 2 fatture senza carburante |
| 6 | 4 righe di un prodotto non previsto, con data e km come un carburante, in 3 fatture recenti | entrambe | `TOTALS` e, in 2 casi, `FUEL_CONTRIBUTION` |
| 7 | 2 fatture con una targa del tipo AA999A, non automobilistica (probabile macchina agricola) | entrambe | `PLATE_FORMAT`, che una persona può già accettare |
| 8 | 3 fatture senza carburante tra le altre | entrambe | `NO_FUEL_LINES`: corretto, ma restano da sistemare a mano |
| 9 | Il confronto in ombra dà `SPE_WORSE` anche quando il lettore di prima ha fuso più fatture | — | il conteggio della decisione 1a non è affidabile per questi file |

Da chiarire nella fase: qualche riga `LINE_INCOMPLETE` nel formato vecchio e il prodotto della causa 6.

## Cosa si fa
1. **Motore dei layout** (`layout.ts`, `engine.ts`), con opzioni dichiarate nel JSON e nessuna regola di un singolo fornitore nel codice:
   - una riga «Erogazione» che dà targa, data e ora al prodotto che segue; la data vale una volta sola, la targa fino alla successiva o alla fine del gruppo;
   - intestazioni unite su più righe, con un massimo;
   - inizio di riga anche quando il nome del prodotto va a capo.
2. **Layout** `assosoftware.v1` e `fatturapa_sdi.v1`: formato vecchio e nuovo, contributi (carburante o urea secondo il prodotto del gruppo), prodotto della causa 6.
   - **Mai indovinare:** se il gruppo non è chiaro, la targa resta vuota e la fattura va in revisione. Una targa sbagliata è peggio di una mancante.
   - Si modificano i `v1`: nessuna fattura salvata li usa ancora. Dal primo passaggio a SPE, ogni cambio sarà un `v2`.
3. **Confronto in ombra**: se il lettore di prima ha fuso più fatture, l'esito è `DOCUMENTS` e non conta né a favore né contro. Si registra anche quante fatture di SPE hanno bloccanti.
4. **Misura ripetibile**: `scripts/excise/spe-local-check.ts <cartella>`. Legge i PDF in locale, abbina le due stampe per numero e data e confronta testata, righe, litri, importi, targhe e date. Stampa solo conteggi e non scrive nulla.
5. **Test** con fatture inventate («dato di prova») per ogni causa, nelle due stampe. Nessun testo delle fatture vere entra nel repository.

## Verifica a mesi separati
Le regole si scrivono guardando solo una parte dei mesi. Restano da parte 12 fatture con carburante, 6 per formato, lette soltanto alla misura finale. Limite: i loro conteggi complessivi sono già comparsi nella misura iniziale, il contenuto no.

Le due stampe nascono dallo stesso XML: se coincidono, SPE ha letto bene entrambe. Non prova che la fattura sia giusta.

## Decisioni (approvate il 23/12/2026: 1a, 2a, 3a)
1. **Soglia della decisione 1a** (20 fatture vere senza peggioramenti).
   - **a)** valgono anche le fatture misurate in locale, contate una volta sola (non una per stampa), ma servono **almeno 2 fornitori**. Consigliata: niente dati veri su staging, e un solo fornitore non basta.
   - **b)** valgono solo quelle caricate su staging.
2. **Fatture senza carburante in un file con altre.**
   - **a)** si salvano e restano in revisione, come ora, con un messaggio che lo spiega. Consigliata: nessun documento sparisce.
   - **b)** si saltano, dicendo quante.
3. **Targhe AA999A.**
   - **a)** restano bloccanti, da accettare una per una, con un messaggio che cita le macchine agricole. Consigliata: il diritto al rimborso di quei mezzi va valutato da una persona.
   - **b)** si accettano da sole.

## Cosa F3c non fa
- Nessun lettore XML né ripiego con modelli generativi (F4), nessuna nuova dipendenza.
- Nessuna organizzazione passa a SPE e il lettore di prima non cambia.
- Nessuna modifica a calcolo del rimborso, aliquote e dichiarazioni.

## Criteri di completamento (bloccanti)
- Sui mesi tenuti da parte e poi su tutte le 38 fatture: **nessuna targa, data, litri o importo diverso** tra le due stampe.
- Le 35 fatture con carburante danno, in entrambe le stampe, totali che tornano. Ogni bloccante rimasto è spiegato uno per uno.
- Le fixture esistenti (SAVO, AssoSoftware, SdI, generico) danno gli stessi risultati di prima.
- I test delle accise passano con il lettore di prima e con `EXCISE_TEST_READER=SPE`; suite complete verdi, salvo gli errori noti del database locale.
- Nessun dato personale in repository, log, output dello script o descrizione della PR.

## Consegna
Una PR. Una migrazione serve solo per salvare il numero di fatture con bloccanti nel confronto (punto 3). Push, merge e installazione su staging restano approvazioni separate. Dopo l'installazione: rapporto di misura e, se la decisione 1 è soddisfatta, proposta di passare a SPE l'organizzazione dimostrativa.

## Cosa serve da fuori
- Gli originali `.xml` o `.xml.p7m` delle stesse fatture: riferimento esatto per la verifica e base per F4. Non bloccano F3c.
- Fatture di almeno un altro fornitore: non bloccano F3c, ma servono per il passaggio (decisione 1a).

## Fatto (F3c)

### Misura
Regole scritte sui soli mesi di lavoro (26 fatture), poi congelate e provate sui 12 mesi tenuti da parte. Dopo la prova le regole non sono state toccate.

| | Mesi di lavoro | Mesi tenuti da parte | Tutte |
|---|---|---|---|
| Fatture (con carburante) | 26 (23) | 12 (12) | 38 (35) |
| Uguali in tutto nelle due stampe | 26 | 11 | 37 |
| Righe confrontate | 530 | 300 | 830 |
| Targhe, date, litri, prezzi, importi diversi | 0 | 0 | 0 |
| Senza bloccanti, in ognuna delle due stampe | 17 | 10 | 27 |

- L'unica differenza è un **orario vuoto** nella stampa AssoSoftware: i minuti sono finiti nella pagina dopo. Non è un orario sbagliato e non entra nel rimborso, quindi resta così.
- I totali tornano su tutte le 35 fatture con carburante, in entrambe le stampe.
- Le 8 fatture con un bloccante hanno solo `PLATE_FORMAT`: targhe del tipo AA999A, da accettare a mano (decisione 3a). Il punto di partenza ne contava 2, perché nel formato vecchio le targhe non si leggevano ancora.
- Si ripete con `npm run spe:local-check -- <cartella>`.

### Cosa è cambiato
- **Motore**: gruppi di rifornimenti (`refuelHeader`); contributo assegnato secondo il prodotto pagato; articoli letti da un codice al successivo (`article`), anche a cavallo di due pagine; date spezzate riunite; colonne nell'ordine di stampa quando il conto torna (con circa un litro, litri e prezzo si scambiavano).
- **Righe `LINE_INCOMPLETE`**: erogazioni a zero litri e zero importo, cioè pompa avviata e non usata. Si saltano.
- **Causa 6**: benzina. È una riga `OTHER`: conta nei totali e nel contributo carburante, mai nel rimborso.
- **Fatture senza carburante**: la testata si legge anche con operazioni fuori campo IVA e bollo.
- **Controlli**: messaggi delle decisioni 2a e 3a. Valgono anche per le fatture lette dal lettore di prima.
- **Confronto in ombra**: un file con più fatture dà `DOCUMENTS`, non conta per la soglia e tiene solo i codici dei bloccanti di ogni fattura (`spe_check`). Nessuna migrazione.

### Resta aperto
- **Decisione 1a non ancora soddisfatta**: le fatture misurate bastano, ma sono di un solo fornitore. Ne serve almeno un altro. La scheda della piattaforma conta solo i confronti su staging: la misura locale e il numero di fornitori li valuta una persona.
- Due stampe uguali non provano che la fattura sia giusta: per quello servono gli originali `.xml` o `.xml.p7m`.
