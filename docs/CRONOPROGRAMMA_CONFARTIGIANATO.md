# Cronoprogramma Confartigianato (artigianato) — proposta

Versione 1 — 16/12/2026. Proposta da approvare. Lo sviluppo agricolo (specifica AGR) è sospeso: le voci AGR rimaste (AGR-05, 14, 15, completamento di 02/03/08, 06, 12, 13) restano nell'elenco e riprendono quando si decide.

Riferimenti: `SPEC-modulo-accise.md`, `rates_2026.json` e `fattura_esempio_0001419.json` (forniti dal proprietario il 16/12/2026), elenco generale dei moduli ART-01…ART-45.

## 1. Punto di partenza: cosa c'è già per gli artigiani

- **Pratiche artigiane** (modulo `artisan`): avvio o variazione d'impresa, abilitazioni, formazione, bandi, rifiuti, altro; documenti attesi titolare, visura, DURC con scadenza.
- **Funzioni di settore pronte per gli artigiani** (6 su 7, quasi tutte nate con l'agricoltura): DVR, Formazione e sicurezza, Abilitazioni e patentini (anche F-gas), Bandi e contributi, Rifiuti e RENTRI, HACCP e autocontrollo. Manca «Avvio e variazioni d'impresa». La tabella in `ELENCO_STEP_MANCANTI.md` («3 su 6») è da aggiornare.
- **Parte comune**: organizzazioni e reti, tipo di organizzazione **associazione di categoria** (`TRADE_ASSOCIATION`), deleghe con operazioni (lettura, creazione, modifica, approvazione, export) e scadenza, lavoro per delega come il CAA, archivio documenti con OCR (Mistral, UE), scadenzario con promemoria, comunicazioni della rete con risposta, «parla con un operatore», richieste di documenti, caricamento via email e link/QR, vocali e dettatura, Mini App, assistente IA, export Excel e PDF, registro delle attività, console della piattaforma con regole versionate (PAC).

## 2. Fase A — Modulo ACCISE (PRIORITARIO)

Specifica: `SPEC-modulo-accise.md` (rimborso accise sul gasolio commerciale, art. 24-ter D.Lgs. 504/95, Confartigianato Portogruaro, circa 15 imprese di autotrasporto). Regola d'oro: **l'IA non calcola mai importi**; il motore è codice puro con decimali esatti; **un umano approva e invia**.

### A0 — Piano e integrazione (questo documento, da approvare)

Come la specifica si aggancia a SinfonIA:

| Specifica | In SinfonIA |
|---|---|
| Tenant = associazione | Organizzazione di tipo `TRADE_ASSOCIATION` (Confartigianato Portogruaro) |
| Associato / esercente | Organizzazione `COMPANY` dell'impresa di autotrasporto, con i suoi dati separati |
| Lavoro dell'ufficio per l'associato | **Delega** dell'impresa all'associazione su una nuova funzione «Rimborso accise» (operazioni lettura, creazione, modifica, approvazione, export), come fa oggi il CAA |
| Registro deleghe con scadenza e documento | Delega esistente (con scadenza) + riferimento alla procura/delega ADM nell'archivio; **approvazione bloccata senza delega valida** |
| Ruoli operatore / approvatore / amministratore / sola lettura | Ruoli e permessi personalizzati esistenti + nuovi permessi `excise.*`; la tabella aliquote è della console della piattaforma |
| Tabella aliquote versionata | Come le regole PAC: versioni caricate dalla console, con fonte, «verificata sì/no» e controlli di coerenza (rimborso = accisa − 403,22; nessun buco o sovrapposizione) |
| «Fiscal Engine» | **Non esiste in SinfonIA**: il motore nasce come funzione pura nuova (`src/core/excise/`), con test «golden», senza I/O né orario corrente |
| Importi `Decimal` | Prisma `Decimal` già in uso (bandi, HACCP) e libreria decimale già presente tramite Prisma |
| XML FatturaPA | **Nessun lettore XML oggi**: serve una libreria (proposta `fast-xml-parser`, **nuova dipendenza da approvare**) |
| Archivio con hash | Archivio documenti esistente (SHA-256, deduplica); cifratura a riposo dei file da verificare |
| Estrazione da PDF immagine | OCR Mistral esistente (UE), disattivabile per organizzazione; da segnalare nella consulenza G1 |
| Excel e PDF | `exceljs` e `pdf-lib` già in uso |
| Audit append-only | Registro delle attività esistente |
| Bot, Mini App, promemoria | Chat Telegram (caricamento fatture, notifiche, richieste di km), Mini App (revisione e riepilogo), scadenzario (finestra ADM) |

### Cosa dice l'informativa ADM 353642/RU del 24/06/2026 (letta il 16/12/2026)

- **Aliquote del 2° trimestre confermate**: gasolio e HVO non conforme A-1 69,68 (1/4–22/5), A-2 169,68 (23/5–6/6), A-3 219,68 (7/6–30/6); aliquota agevolata 403,22 invariata.
- **Tre classi di prodotto, non due.** Oltre a gasolio/HVO non conforme e HVO conforme (A-4 214,18; A-5 69,68; A-6 214,18; A-7 169,68; A-8 214,18), c'è l'**HVO senza informazioni dal fornitore**, che va con l'aliquota minore del periodo: A-1 e A-2 come il gasolio, ma dal 7/6 al 30/6 **A-8 a 214,18** (non A-3). Il motore deve avere la classe «HVO senza informazioni» con la sua tabella, anche se l'HVO resta fuori dal pilota.
- **Distributori privati (e-DAS): l'aliquota segue la data dell'e-DAS anche se è nel trimestre precedente**, mentre i litri si dichiarano nel trimestre di consumo. Esempio del 2° trimestre: carburante arrivato all'impianto dall'1/1 al 18/3 (672,90) → **quadro A-9** a 269,68; dal 19/3 al 31/3 (472,90) → **quadro A-1**. Quindi la tabella di un trimestre ha anche righe con date **prima** del trimestre, solo per gli impianti privati. Questo corregge la specifica (sezione 6), dove il trimestre veniva dalla data e-DAS.
- **Km per quadro**: se servono, si ripartiscono i km totali (lettura a fine meno inizio trimestre) con stime o **in proporzione ai litri**. Il sistema propone la ripartizione proporzionale e l'operatore la conferma; non decide da solo.
- **Esclusi**: veicoli Euro 4 o inferiore; sotto 7,5 t per le merci; categoria M1 per il trasporto persone. Il beneficio vale anche per alcune imprese di **trasporto persone** (fuori dal pilota, ma il modello lo ammette).
- **Date di possesso** predefinite: primo e ultimo giorno del trimestre. **Mezzi speciali** (rimorchi con motore e serbatoio propri): ore di funzionamento al posto dei km.
- **Invio**: dal 1/10/2026 la compensazione si chiede **solo per via telematica E.D.I.** (silenzio-assenso a 30 giorni); il rimborso in denaro anche per PEC con il file `.dic`. Finestra del 2° trimestre: 1–31 luglio.
- **Termini del credito**: quello del 1° trimestre 2026 si compensa entro il 31/12/2027, poi la richiesta in denaro entro il 30/6/2028. Utile per i promemoria (A5).
- **Arrotondamento**: l'informativa non ne parla; resta un parametro (domanda aperta 6). La **direttiva 74668/RU** sulle regole di compilazione resta da leggere.
- **3° trimestre**: l'informativa conferma che l'aliquota di 622,90 vale fino al **3 luglio**, quindi la riga A-1 del Q3 (1–3 luglio, 219,68) è coerente; il resto del Q3 resta da verificare sull'informativa 642547.

### Due canali di lettura delle fatture, sempre

Su richiesta del proprietario (16/12/2026), indipendentemente da quello che esporta Argo, il modulo legge **sia le fatture XML sia i PDF esportati da Argo**:

- **XML FatturaPA**: lettura diretta, nessun invio a terzi.
- **PDF di Argo**: se il PDF ha il testo, si legge il testo sul server; se è un'immagine, passa dall'**OCR Mistral già in uso** (UE). In entrambi i casi il testo va allo **stesso lettore a regole del formato SAVO** usato per l'XML: i numeri non li «interpreta» un modello, li legge il codice. I 9 controlli (litri × prezzo = importo, somme dei blocchi contro le righe «Contributo», totali della fattura) scoprono gli errori di lettura; ogni riga dubbia va in revisione, mai scartata in silenzio.
- Un modello linguistico entra solo come ripiego per i layout che il lettore a regole non conosce, con uscita in schema JSON rigido, gli stessi controlli e la revisione obbligatoria; disattivabile per organizzazione.

### Fasi del modulo (dalle milestone M1–M6 della specifica, riordinate)

Sigle: le fasi del modulo accise (dentro ART-32) si chiamano **ART-A1 … ART-A6**, per distinguerle dalle fasi agricole (AGR). Una fase grande si divide in PR numerate (ART-A1-1, ART-A1-2).

Stato (16/12/2026): **ART-A1 approvata.** ART-A1-1 (motore puro e controllo della tabella aliquote, senza database) fatta in locale: 38 test verdi, la fattura di esempio dà 899,95 €. ART-A1-1 unita in main (PR #194). ART-A1-2 approvata il 16/12/2026 e divisa in due PR: **ART-A1-2a** (tabelle aliquote e fornitori nella console) unita in main (PR #195); **ART-A1-2b** (mezzi e km dell'impresa) fatta in locale, con i test verdi.

La fattura reale di esempio (PDF immagine) conferma la lettura dei quadri del 3° trimestre: l'operatore evidenziava in verde i litri dell'A-1 (1–3 luglio), in arancione quelli dell'A-2 (4–27 luglio), in azzurro quelli dell'A-3 (dal 28 luglio), esattamente come li divide il motore. Il PDF contiene dati personali reali: resta fuori dal repository; nei test c'è solo la versione anonimizzata.

| Fase | Contenuto | Criterio di accettazione | Stima |
|---|---|---|---|
| **ART-A1 — Dominio e motore** (M1) | Mezzi con possesso dal/al, classe Euro, massa, mezzo speciale, ammissibilità; letture km (o ore); fornitori con tipo d'impianto (stradale o privato) e regola della data (erogazione o e-DAS); tabella aliquote versionata nella console con **tre classi di prodotto** e righe e-DAS anteriori al trimestre; controlli di coerenza; motore puro (quadro dalla tabella del trimestre di consumo per classe e data di riferimento, aggregazione per mezzo e quadro, arrotondamento come parametro, default 2 decimali per mezzo e quadro); proposta di ripartizione dei km in proporzione ai litri; anomalie bloccanti (tabella incompleta, km mancanti, litri > km senza troncare, mezzo non ammesso, HVO fuori pilota) | Fixture → **146,07 / 436,46 / 266,98 / 50,44, totale 899,95 €** con la tabella Q3; tabella Q2 caricata **verificata** dall'informativa (compresi A-4…A-9); test 1, 2, 4, 5, 6 della specifica e casi e-DAS (A-9, A-1) verdi | 3–4 gg |
| **ART-A2 — Fatture XML e controlli** (M2) | Lettore FatturaPA; lettore a regole del formato SAVO, configurabile per fornitore (blocchi «Erogazioni Scheda… Targa…», gasolio, AdBlue e contributi esclusi ma usati nei controlli, campo «Km» ignorato); i 9 controlli; deduplica; note di credito; coda delle anomalie; mezzi nuovi «da confermare»; caricamento da app web, Mini App, chat ed email | Una fattura XML di prova passa senza interventi se i controlli sono verdi; test 3 e 7 (isolamento tra organizzazioni) verdi | 3–4 gg |
| **ART-A3 — PDF di Argo** (M4, anticipata) | Testo dei PDF letto sul server; OCR Mistral per i PDF immagine; stesso lettore SAVO e stessi controlli; riferimento alla pagina di ogni riga; ripiego con modello e schema rigido per layout sconosciuti; disattivabile per organizzazione | La fattura di esempio, in PDF con testo e in PDF immagine, dà le stesse righe dell'XML e supera i controlli | 3 gg |
| **ART-A4 — Revisione, riepilogo, approvazione** (M3) | Elenco fatture con stato e anomalie; revisione con il documento accanto alle righe; riepilogo per associato e trimestre per quadro e targa; inserimento km e conferma della ripartizione; approvazione (dichiarazione immutabile, le modifiche fanno una nuova versione); export Excel e PDF nel formato dei quadri A-n | Un operatore chiude un trimestre di prova dall'inizio alla fine | 4 gg |
| **ART-A5 — Operatività** (M6) | Blocco senza delega valida; promemoria della finestra ADM e dei termini del credito; notifiche in chat («3 fatture da rivedere per Rossi Srl»); richiesta dei km e conferma targhe all'associato; scelta compensazione F24 (6740, solo E.D.I. dal 1/10/2026) o restituzione in denaro | Pilota pronto | 2–3 gg |
| **ART-A6 — File ADM** (M5) | `ADMExporter` | Solo con il **tracciato record ufficiale** e dopo il **golden test reale**: file accettato dal software ADM | 2 gg, bloccata |

### Piano di ART-A1-2 (approvato il 16/12/2026)

Divisa in due PR, ognuna con i suoi test.

**ART-A1-2a — Tabelle aliquote e fornitori nella console della piattaforma**
- Tabelle aliquote versionate per trimestre: bozza → in revisione → pubblicata → superata, come le regole PAC, con lo storico dei passaggi. Si caricano da un file JSON (quelli del 2° trimestre, verificato, e del 3°, non verificato, sono pronti) e si vedono come tabella. Il controllo di coerenza di ART-A1-1 blocca la revisione se qualcosa non torna; il segno «verificata» resta visibile.
- **Quattro occhi**: chi carica una versione non la pubblica (come le regole PAC).
- Catalogo dei **fornitori di carburante**, unico per tutta la piattaforma: denominazione, partita IVA, impianto stradale o privato, giorno che conta (rifornimento o e-DAS), note. Serve a tutte le imprese (SAVO si inserisce una volta) e in ART-A2 terrà anche le regole di lettura delle fatture del fornitore.
- Migrazione: `excise_rate_table`, `excise_rate_table_event`, `excise_supplier`.
- Fatto: pagine «Aliquote accise» e «Fornitori carburante» nella console. Il numero di versione lo dà il server (il successivo del trimestre); una versione inviata in revisione non cambia più e il database lo impedisce; una sola pubblicata per trimestre; il registro della console scrive ogni passaggio. La partita IVA si salva senza spazi e senza «IT»; un impianto stradale conta sempre il giorno del rifornimento (anche per il database).

**ART-A1-2b — Mezzi e km dell'impresa**
- Nuova funzione di settore **«Rimborso accise gasolio»** (`excise_refund`) per il modulo artigianato, accesa dalla console per l'impresa, con i permessi `excise_refund.read` e `excise_refund.manage`.
- **Mezzi**: targa (normalizzata, unica per impresa), tipo (trattore, motrice, rimorchio speciale, altro), classe Euro, massa complessiva in kg, mezzo speciale (ore invece dei km), periodi di possesso, ammissibilità calcolata (Euro 5 e oltre, almeno 7,5 t) oppure confermata o esclusa dall'ufficio con il motivo, stato «da confermare» o «confermato». Archiviati, mai cancellati.
- **Km del trimestre** per mezzo: lettura iniziale e finale (o ore), con chi li ha inseriti e da dove vengono. La ripartizione per quadro e la sua conferma arrivano con la dichiarazione (ART-A4).
- **Delega**: l'associazione lavora sui mezzi e sui km dell'impresa con una delega che comprende «Rimborso accise» (lettura, modifica, export), come il CAA per i rifiuti; ogni uso finisce nel registro delle attività di entrambe.
- Pagina **«Rimborso accise»** nell'app web: schede Mezzi e Km, per l'impresa e per l'associazione delegata. La Mini App arriva con ART-A4.
- Migrazione: `excise_vehicle`, `excise_vehicle_possession`, `excise_km_reading`.
- Fatto: la targa si salva senza spazi né trattini ed è unica nell'impresa; il semirimorchio speciale conta le ore; i periodi di possesso non si sovrappongono; «Conta per il rimborso?» segue la stessa regola del motore, e una decisione dell'ufficio chiede sempre il motivo; cambiare targa, tipo, classe Euro o massa toglie la conferma; un mezzo si archivia, mai si cancella (anche per il database). Le letture accettano anche «120.500» e «138.300,5»; la pagina segnala i mezzi che contano senza km del trimestre e le letture di un mezzo posseduto solo per una parte del trimestre. Corretto anche un difetto di ART-A1-2a: la console ora mostra la spiegazione del server (per esempio «serve un'altra persona») invece di un messaggio generico.

Fuori da ART-A1-2: fatture (ART-A2, ART-A3), dichiarazione e approvazione (ART-A4), blocco senza delega e promemoria (ART-A5).

### Piano di ART-A2 (proposta del 16/12/2026, rivista lo stesso giorno, da approvare)

Il 16/12/2026 il titolare ha chiesto di partire dal **PDF esportato da Argo**, perché l'XML non è ancora disponibile: l'operatore di ConfArtigianato carica il PDF collegandolo all'impresa dell'associato, il sistema lo legge, applica la tabella aliquote e mostra il calcolo nella scheda dell'associato. ART-A2 prende quindi il PDF (prima previsto in ART-A3) e il riepilogo del calcolo (prima in ART-A4); l'XML arriva quando l'ufficio avrà un file vero, con lo stesso lettore e gli stessi controlli.

Prova fatta il 16/12/2026 sulla fattura SAVO scansionata (solo in locale, il file resta fuori dal repo): l'OCR che SinfonIA ha già (Tesseract, sul server) legge bene date, ore, prezzi e importi, ma **perde la colonna dei litri e storpia l'intestazione con la targa**. Da solo manderebbe in revisione quasi ogni fattura.

Stato (17/12/2026): piano approvato il 16/12/2026 con le scelte consigliate (Mistral OCR per i PDF scansionati, file nell'archivio documenti). **ART-A2a fatta in locale, con i test verdi.** Aliquote gasolio del 3° trimestre confrontate il 16/12/2026 con prontoaccise.it (fonte di settore sull'informativa ADM prot. 642547 del 30/09/2026): coincidono con la tabella di prova; la tabella resta «da verificare» finché non si legge l'informativa ufficiale.

**ART-A2a — Caricamento del PDF, lettura, controlli e revisione**
- L'operatore apre la pagina «Rimborso accise» dell'impresa tramite la delega (già pronta in ART-A1-2b) e carica uno o più PDF nella scheda nuova **Fatture**; l'impresa può fare lo stesso dalla propria pagina. Controllo in più: la fattura deve essere intestata alla partita IVA dell'impresa, altrimenti va in revisione.
- **Lettura**: PDF con testo → testo letto sul server, nessun invio a terzi; PDF scansionato → **Mistral OCR** (servizio a pagamento, server in UE, chiave già presente), attivabile o disattivabile per organizzazione; se è spento si usa Tesseract e la fattura va sempre in revisione.
- **Lettore SAVO** a regole, configurabile per fornitore nel catalogo della console: blocco «Erogazioni Scheda N - Targa X», righe «GASOLIO del GG.MM.AAAA - Ore HH:MM», AdBlue e contributi esclusi dal calcolo ma usati nei controlli, «Km» della scheda ignorato. Ogni riga ricorda la pagina da cui viene.
- **Fattura e righe** nel database: stato (importata, da rivedere, validata, scartata), formato d'origine, impronta SHA-256 del file, chiave contro i doppioni, nota di credito collegata.
- **I 9 controlli** della specifica (litri × prezzo, contributi carburante e urea, totali e IVA, targa, data, doppione, targa nuova, nota di credito). Un controllo che fallisce manda la fattura in revisione, mai la scarta in silenzio. Una targa nuova crea il mezzo «da confermare» nella scheda Mezzi.
- **Revisione**: elenco con stato e numero di anomalie; dettaglio con le anomalie in cima; correzione di una riga (valore prima e dopo nel registro delle attività); esclusione con il motivo; «Valida» solo senza anomalie aperte; «Scarta» con il motivo.
- Fatto: lettore SAVO e generico; Mistral OCR acceso sul server con `EXCISE_CLOUD_OCR=true` (spento di base) e spegnibile da ogni impresa nella scheda Fatture; se Mistral non risponde la scansione si legge comunque sul server. Controlli bloccanti e avvisi ricalcolati a ogni modifica; alcuni (conti di riga, contributi, totali, partita IVA del cliente, targa non italiana, fornitore senza regole) si lasciano passare con il motivo, gli altri vanno corretti. Una targa nuova diventa un mezzo «da confermare» e resta segnalata finché non lo si conferma. Il file va nell'archivio documenti dell'impresa con i dati letti come proposta, senza una seconda lettura. Nel catalogo dei fornitori della console si sceglie il formato di lettura. Una fattura si scarta, mai si cancella (anche per il database).
- Da verificare con una fattura vera dopo l'accordo sul trattamento dei dati con Mistral: le etichette di numero, data e totali del PDF SAVO (sulla scansione di prova l'OCR locale non le leggeva); se mancano, l'operatore le scrive e i controlli lo chiedono.

**ART-A2b — Il calcolo nella scheda dell'associato**
- Scheda nuova **Rimborso del trimestre**: per quadro e per targa litri, km, rimborso; totale; anomalie che restano (km mancanti, mezzo da confermare, litri oltre 1 per km, fattura da rivedere). Usa il motore di ART-A1-1 con la tabella aliquote **pubblicata** per il trimestre e le sole fatture validate.
- Ogni numero si apre sulle righe di fattura che lo compongono.
- Stampa o esportazione del riepilogo in PDF ed Excel. La dichiarazione con approvazione e l'invio restano in ART-A4.
- Test chiave: la fattura di prova costruita dalla fixture anonimizzata, con mezzi, km e tabella del 3° trimestre, dà **899,95 €**.

Piano di dettaglio di ART-A2b (proposta del 17/12/2026, **approvata lo stesso giorno** con le scelte consigliate; ART-A2a unita il 17/12/2026 con la PR #197). Stato (17/12/2026): **fatta in locale, con i test verdi** (899,95 € dal PDF di prova fino al file Excel e PDF). Trovato e corretto durante i test: una riga esclusa dal rimborso faceva fallire il controllo dei contributi della sua scheda, ma resta stampata sulla fattura e ora conta in quel controllo come già nei totali.
- **Nessuna tabella nuova nel database.** Il riepilogo si calcola a ogni apertura con il motore di ART-A1-1: righe di gasolio delle fatture **validate** (escluse quelle tolte con il motivo, note di credito in negativo), giorno del rifornimento nel trimestre; mezzi con classe Euro, massa, periodi di possesso e decisione dell'ufficio; km del trimestre (lettura finale meno iniziale); tabella aliquote **pubblicata** più recente per il trimestre. La dichiarazione salvata, immutabile e con versioni, resta in ART-A4.
- **Senza tabella pubblicata** per il trimestre la scheda lo dice e non calcola. Con una tabella «da verificare» il calcolo c'è, con l'avviso in cima (come chiede la specifica per il 3° trimestre).
- **Scheda «Rimborso del trimestre»** accanto a Mezzi, Km e Fatture, con lo stesso selettore del trimestre: totale (litri e rimborso); tabella per quadro A-n con targa, possesso dal/al, mezzo speciale, litri, km (dichiarati o «proposti»), €/1.000 litri, rimborso; totale per quadro; le anomalie che restano, bloccanti prima. Oltre a quelle del motore (km mancanti o da confermare, litri oltre 1 per km, mezzo da confermare o escluso, fuori possesso, targa sconosciuta, tabella non verificata): **fatture del trimestre ancora da rivedere**, con il collegamento alla fattura.
- **Ogni numero si apre** sulle righe che lo compongono: fattura (numero e data, collegamento alla revisione), giorno e ora, litri. Le righe lasciate fuori dal calcolo stanno in un elenco a parte con il motivo (AdBlue, contributi, esclusa a mano, mezzo escluso…).
- **Km per quadro**: con i soli km del trimestre il motore li ripartisce in proporzione ai litri e li mostra come «proposti» (anomalia «da confermare»). La conferma o la correzione della ripartizione si fa con la dichiarazione in ART-A4.
- **Export PDF ed Excel** con gli strumenti che SinfonIA ha già (pdf-lib, exceljs): nessuna libreria nuova. Intestazione con impresa, partita IVA, trimestre, versione della tabella e se è verificata, arrotondamento, data e ora del calcolo, e la scritta «Riepilogo di lavoro: non è la dichiarazione». Sezioni: quadri A-n (colonne della dichiarazione: targa, inizio e fine possesso, mezzo speciale, litri, km, rimborso), riepilogo per targa e quadro con periodo e numero di rifornimenti, dettaglio dei rifornimenti per targa, righe escluse, anomalie. In Excel un foglio per sezione, con i numeri come numeri. Ogni export va nel registro delle attività (anche per l'associazione).
- **Permessi**: vedere il riepilogo con `excise_refund.read` o con una delega in lettura; scaricare PDF ed Excel con la delega che comprende l'operazione **Esporta**, come per gli altri export delegati.
- **Arrotondamento**: per mezzo e quadro (come oggi nel motore e nel test di 899,95 €), scritto nel riepilogo; la scelta definitiva resta aperta finché non si sa come arrotonda ADM.
- **Test**: con PostgreSQL, il PDF di prova caricato → validato → mezzi confermati → km inseriti → tabella del 3° trimestre pubblicata → riepilogo di **899,95 €** con le quattro righe attese, uguale nel PDF e nell'Excel; tabella non pubblicata; tabella non verificata; fattura da rivedere che compare come anomalia e non entra nel calcolo; nota di credito che toglie i suoi litri; riga esclusa; mezzo escluso; delega in lettura senza Esporta (vede, non scarica); un'altra impresa non vede nulla. Test della pagina web con l'API simulata.
- Stima: 2 giorni. Poi la demo in locale come per ART-A2a.

### Piano di ART-A4 (proposta del 17/12/2026, **approvata lo stesso giorno** con le scelte consigliate)

Stato di ART-A4a (17/12/2026): **fatta in locale, con i test verdi**. Approvare è un permesso nuovo, `excise_refund.approve`, che hanno solo gli amministratori (oltre alla delega con «Approva»). Il PDF approvato è salvato nella dichiarazione stessa, con la sua impronta, e ne va una copia nell'archivio. Migrazione `20270218100000_excise_declarations` (km per quadro, dichiarazioni, righe), da installare su staging con le altre tre.

ART-A2b (PR #198) è unita il 17/12/2026: il rimborso del trimestre si calcola dal vivo. ART-A4 lo trasforma nella **dichiarazione**: confermata, approvata da chi ne ha il potere, bloccata, con le versioni. Due PR.

**ART-A4a — Km per quadro, approvazione, versioni (circa 3 giorni)**
- **Km per quadro.** Nella scheda «Rimborso del trimestre» un mezzo con i km «proposti» (divisi per litri) si conferma con un clic, oppure si correggono i km di ogni quadro. La somma deve fare i km del trimestre letti in «Km del trimestre»; ogni conferma o correzione va nel registro delle attività. Il motore li riceve come «dichiarati» e l'anomalia «da confermare» sparisce.
- **Litri oltre 1 per km** resta bloccante: il rimborso non si taglia da solo. Si risolve spostando i km tra i quadri o escludendo righe con il motivo.
- **Approvazione** (pulsante «Approva la dichiarazione»), solo se non resta nessuna anomalia bloccante e la tabella del trimestre è pubblicata. Chi approva:
  - per la propria impresa: solo un **amministratore**;
  - per l'associazione: una delega valida e non scaduta che comprende l'operazione **Approva** (la delega si controlla al momento dell'approvazione).
  - Prima di approvare si sceglie **compensazione in F24 (codice 6740) o restituzione in denaro** e si spunta la frase della dichiarazione sostitutiva (artt. 47-48 DPR 445/2000). Con una tabella **non verificata** c'è un'altra spunta esplicita: «Ho controllato le aliquote sull'informativa ADM».
- **La dichiarazione approvata è una fotografia** salvata nel database: quadri e righe per targa (possesso, mezzo speciale, litri, km, rimborso), le righe di fattura che compongono ogni numero, versione della tabella, arrotondamento, chi ha approvato e quando, la modalità scelta, l'impronta SHA-256 del PDF. Non si modifica né si cancella (vincoli nel database, come per le fatture). Il PDF approvato va anche nell'archivio documenti dell'impresa.
- **Versioni.** Se dopo l'approvazione cambiano fatture, mezzi o km, la scheda lo dice («il calcolo di oggi è diverso dalla versione 1 approvata») e si approva una **versione 2** con il motivo; la versione 1 resta leggibile come «sostituita». Nella revisione di una fattura già dentro una dichiarazione approvata compare l'avviso che ogni modifica richiede una nuova versione.
- **Inviata.** Dopo l'invio fatto a mano (E.D.I., PEC o carta) si segna «Inviata» con data, canale e numero di protocollo; l'esito dell'Agenzia delle Dogane si annota dopo. Nessun invio automatico, come da specifica.
- **File** della dichiarazione approvata in PDF ed Excel, con «Dichiarazione approvata – versione N» al posto di «riepilogo di lavoro».
- Una **migrazione** nuova (dichiarazioni, righe, legami con le righe di fattura, km per quadro): andrà su staging con le altre tre, dopo il backup.
- Test chiave: la fattura di prova con i km confermati, approvata, dà 899,95 € e resta 899,95 € anche dopo aver cambiato una fattura; la versione 2 sostituisce la 1; senza delega con Approva o da un operatore non si approva; con anomalie bloccanti non si approva; nessuno può modificare la fotografia, nemmeno dal database.

**ART-A4b — Mini App e revisione accanto al PDF (circa 2–3 giorni)**
- **Revisione** nell'app web con il PDF della fattura a sinistra e le righe a destra; cliccando una riga si va alla pagina da cui viene.
- **Mini App** (Telegram e WhatsApp): elenco delle fatture da rivedere, caricamento del PDF o della foto, conferma di un mezzo, km del trimestre, rimborso del trimestre in sola lettura. L'approvazione resta nell'app web.

Stato (17/12/2026): ART-A4a **unita** con la PR #199.

**Piano di dettaglio di ART-A4b (proposta del 17/12/2026, approvato il 17/12/2026 con le scelte consigliate)** — una PR, circa 2–3 giorni, nessuna migrazione e nessuna dipendenza nuova.
- **Revisione accanto al PDF (app web).** Nella revisione di una fattura, su schermo largo, il PDF a sinistra e le righe a destra; su telefono uno sotto l'altro. Il PDF si apre con il visualizzatore del browser (il file arriva dalla route già esistente, solo per chi può leggere la fattura). Cliccando una riga il PDF va alla sua pagina e accanto alla riga compare il testo da cui è stata letta. *Consigliato:* niente evidenziazione del riquadro sul PDF, che richiederebbe una libreria nuova (pdf.js); la pagina e il testo letto bastano a ritrovarla.
- **Mini App (Telegram e WhatsApp), schermata «Rimborso accise»**, solo per le persone dell'impresa (l'associazione lavora dall'app web con la delega), come le altre schermate di settore:
  - *Fatture:* quante da rivedere, l'elenco con stato e anomalie; una fattura si apre in sola lettura con le anomalie e si valida se non ne ha di bloccanti. Correggere le righe e scartare restano nell'app web.
  - *Carica una fattura:* il PDF, oppure **una foto** della fattura. *Consigliato:* la foto diventa sul server un PDF di una pagina (con pdf-lib, già nel progetto) e segue la strada delle scansioni (Mistral OCR se attivo per l'impresa, altrimenti la lettura sul server). Più foto della stessa fattura: un PDF con più pagine.
  - *Mezzi:* quelli da confermare, con classe Euro e massa, e il pulsante «Conferma».
  - *Km del trimestre:* lettura iniziale e finale di ogni mezzo.
  - *Rimborso:* totale del trimestre, anomalie da risolvere e stato della dichiarazione (da approvare, approvata, inviata), in sola lettura. L'approvazione e i km per quadro restano nell'app web.
  - La schermata compare solo se la piattaforma accende «Rimborso accise» anche per la Mini App, come per le altre funzioni.
- Test: la pagina di revisione con il PDF e il salto di pagina; la Mini App con l'API simulata (elenco, foto caricata, mezzo confermato, km, rimborso); la conversione foto→PDF e la lettura con il database.

Stato (17/12/2026): ART-A4b **sviluppata** sul ramo `feat/art-a4b-excise-review` (da unire). Le foto arrivano alla nuova route `POST …/invoices/photos` (fino a 6, JPEG o PNG, controllate dal contenuto); la Mini App le raddrizza e le rimpicciolisce prima di mandarle.

Restano per **ART-A5**: notifiche in chat («3 fatture da rivedere per Rossi Srl»), richiesta dei km all'associato, promemoria della finestra ADM. **ART-A6** resta bloccata finché non c'è il tracciato record ufficiale.

Stato (17/12/2026): ART-A4b **unita** con la PR #200.

### Piano di ART-A5 (approvato il 17/12/2026 con le scelte consigliate)

Una PR, circa 2–3 giorni. Riusa quello che SinfonIA ha già: la pagina «Scadenze» con i suoi promemoria in chat, il controllo giornaliero dalle 8:00 (mai di notte, con le ore di silenzio), gli avvisi su Telegram e WhatsApp e quelli ai delegati. Nessuna dipendenza nuova; **una migrazione** (categoria di scadenza «Accise», il legame delle scadenze con il trimestre o la dichiarazione, un registro degli avvisi mandati per non ripeterli). Il calcolo non cambia.

- **Finestra ADM in «Scadenze».** Per ogni impresa con il rimborso accise attivo, dal primo giorno dell'ultimo mese del trimestre compare la scadenza «Dichiarazione accise del 4° trimestre 2026», con termine l'ultimo giorno del mese dopo il trimestre, spostato al primo giorno lavorativo (4° trimestre 2026 → lunedì 01/02/2027). Nasce **«da verificare»** finché qualcuno non la conferma sull'informativa ADM, come le altre scadenze incerte. Si chiude da sola quando la dichiarazione del trimestre risulta inviata. I promemoria sono quelli delle altre scadenze, all'impresa e anche alle persone dell'associazione con la delega sul rimborso accise.
- **Termini del credito (solo compensazione F24).** Quando si annota l'invio: «Credito utilizzabile in F24 (codice 6740)» dal giorno dopo il silenzio-assenso di 30 giorni (solo via E.D.I.) e «Usa il credito entro il 31/12 dell'anno successivo». Entrambe «da verificare» finché l'ufficio non conferma i termini; l'esito «respinta» le chiude.
- **Canale coerente con la scelta.** Con la compensazione F24 l'invio si annota solo via E.D.I. (obbligatorio dal 01/10/2026); la PEC solo per il rimborso in denaro; il cartaceo resta, con l'avviso che è residuale. Oggi il programma accetta qualsiasi canale.
- **Avvisi in chat delle fatture.** Nel controllo giornaliero, se ci sono fatture nuove da rivedere, un solo messaggio al giorno: «3 fatture da rivedere per Rossi Srl», agli amministratori dell'impresa e alle persone dell'associazione con la delega. Ogni fattura si segnala una volta sola. Su Telegram il pulsante apre la schermata della Mini App; su WhatsApp il collegamento all'app web.
- **Richiesta dei km e dei mezzi all'impresa.** Il primo giorno della finestra, e di nuovo 10 giorni prima della fine se manca ancora qualcosa, l'impresa riceve in chat: «Servono i km del 4° trimestre di AA000AA e BB000BB; da confermare: CC000CC», con il pulsante per la Mini App (dove km e conferma ci sono già). In più, nella pagina del rimborso, l'operatore con la delega ha «Chiedi i km all'impresa» (al massimo una volta al giorno). *Consigliato:* niente km scritti come testo libero nella chat del bot, solo la schermata, per evitare letture sbagliate.
- **Delega valida.** Senza delega attiva l'associazione già non vede né approva nulla. In più: se la delega finisce prima della chiusura della finestra, la pagina del rimborso lo dice all'operatore e la scadenza lo ricorda.
- **Test**: date della finestra (fine settimana e festivi), scadenze create una volta e chiuse con l'invio, canali rifiutati, avvisi una volta sola e alle persone giuste (anche delegati, mai a chi non ha la delega), richiesta dei km.

Fuori da ART-A5: il file per ADM (ART-A6, bloccata), l'invio automatico, i km letti dalla chat.

Stato (17/12/2026): ART-A5 **sviluppata** sul ramo `feat/art-a5-excise-notices` (da unire). Migrazione `20270219100000_excise_notices`. Il controllo giornaliero nuovo è «CHECK_EXCISE_NOTICES»; la finestra ADM entra in «Scadenze» con la sincronizzazione delle scadenze già esistente. La richiesta manuale dei km è `POST /grants/:grantId/excise/km/request`, solo per chi lavora con la delega. Il pulsante della Mini App compare solo se la piattaforma l'ha attivata per l'impresa sul rimborso accise.

Stato (17/12/2026): ART-A5 **unita** con la PR #201 e installata su staging (main 00fd9e4, 94 migrazioni).

### Demo online per Confartigianato Veneto Orientale (approvata il 17/12/2026 con le scelte consigliate)

Livelli di accesso da mostrare: super admin (console), admin tecnico (ADMIN di ogni organizzazione, si passa dall'una all'altra), admin dell'organizzazione, operatore di un ufficio, azienda associata (dashboard e Mini App con i suoi moduli).

- **Codice (una PR, nessuna migrazione).** `/auth/me` restituisce i permessi effettivi della persona nell'organizzazione, ruolo su misura compreso. Il menu della dashboard, «Nuova pratica», la Home e la Mini App mostrano solo quello che la persona può aprire: un ruolo «Ufficio accise» vede il rimborso accise e le deleghe, nient'altro. In un'associazione «Rimborso accise gasolio» elenca le imprese che le hanno delegato il rimborso, con fatture da rivedere, anomalie, rimborso e stato della dichiarazione del trimestre, e apre ciascuna tramite la delega.
- **Staging.** Backup cifrato; rimborso accise attivo per Confartigianato; impresa «Autotrasporti Demo (dato dimostrativo)» (artigiana, rimborso accise in dashboard e Mini App, rifiuti solo in dashboard), aderente a Confartigianato e con la delega sul rimborso accise.
- **Utenze demo** (decise il 17/12/2026): `direttore.demo@sinfonia.test` (admin di Confartigianato), `accise.demo@sinfonia.test` (operatore con il ruolo «Ufficio accise»), `autotrasporti.demo@sinfonia.test` (admin dell'impresa demo). Create sul server, senza inviti via email.
- **Accesso demo** (`DEMO_LOGIN=true`, solo su staging): per gli indirizzi `@sinfonia.test` già registrati il codice di accesso compare sullo schermo, già inserito, invece di arrivare via email; mai per un amministratore di piattaforma. Chi conosce uno di questi indirizzi entra: su staging restano solo dati dimostrativi.
- **Delega con «approva»** (17/12/2026): l'impresa può dare all'associazione anche l'approvazione della dichiarazione accise del trimestre; l'opzione compare solo se la delega comprende il rimborso accise e vale anche per verificare documenti e registri compresi nella delega.
- **Dati dimostrativi.** Tabella aliquote del 4° trimestre 2026 con valori dimostrativi, due mezzi con i km, una fattura PDF inventata.
- **Prova finale** con ciascuna utenza.

### Import delle imprese aderenti da file (piano approvato il 17/12/2026 con le scelte consigliate)

Lo possono fare sia l'associazione (pagina «Aderenti», amministratori) sia la piattaforma (scheda dell'associazione nella console). Modello CSV o Excel: ragione sociale, partita IVA, codice fiscale, comune, settore, email del referente; al massimo 2.000 righe.

- **IMP-1 — anteprima** (fatta): riga per riga dice cosa succederebbe (invito di adesione, già aderente, già invitata, ripetuta nel file, da verificare, da correggere). Non salva nulla. All'associazione un'impresa nuova e una già sulla piattaforma compaiono entrambe come «invito di adesione»; solo la console vede quali esistono già e perché una riga è «da verificare» (partita IVA di più organizzazioni, organizzazione non attiva, nome già usato).
- **IMP-2 — import** (fatto, anche per i CAA): crea le imprese nuove, invita il primo amministratore con un invito normale e apre l'adesione «in attesa»; un'impresa già presente riceve solo l'invito e non viene mai modificata. Rifare l'import dello stesso file non crea doppioni. Il settore delle imprese nuove si sceglie per tutto il file, senza funzioni attive; gli inviti partono da una coda a ritmo regolabile (`MEMBER_IMPORT_EMAILS_PER_MINUTE`, 20 al minuto). Per un CAA l'impresa nuova riceve l'invito con il codice del CAA e un'impresa già presente una richiesta di delega nel suo registro: la delega la concede sempre l'impresa. Su staging nessuna partita IVA era ripetuta; l'indice sulla colonna non è univoco.
- **IMP-3 — inviti e adesioni** (fatto): stato di ogni impresa importata (confermata, in attesa, invito in partenza, invito scaduto, email non partita, rifiutata, chiusa, ritirata), scaricabile in CSV; reinvio dell'invito scaduto o non partito; ritiro dell'invito a un'impresa che non ha ancora risposto, che sospende l'impresa creata dall'import se nessuno vi è mai entrato. L'elenco e l'esito dell'import non dicono mai quali imprese erano già sulla piattaforma. Il rimbalzo di un'email dopo l'invio non si vede: servirebbe un servizio di posta con le notifiche di rimbalzo.

Nessun accesso ai dati delle imprese dall'import: l'adesione dà solo il profilo minimo, il rimborso accise richiede comunque la delega. L'elenco degli aderenti va coperto nel contratto con l'associazione (responsabile del trattamento), con i soli dati del modello.

Dopo ART-A2: XML FatturaPA (stesso lettore e controlli, con `fast-xml-parser` da approvare allora), Mini App, chat ed email.

Il calcolo resta fuori dal modello linguistico in ogni fase. Fuori perimetro come da specifica: invio automatico ad ADM, RPA del portale, F24, altri carburanti e il credito «caro gasolio».

**Pilota:** 4° trimestre 2026, con finestra ADM a gennaio 2027 (da confermare), con pochi associati e doppio calcolo accanto all'operatore. Con XML e PDF entrambi obbligatori il lavoro sale a circa 15–18 giorni: realisticamente A1–A3 entro fine dicembre e A4–A5 nella seconda metà di gennaio, quindi il pilota sul 4° trimestre si fa a fine finestra o in affiancamento dopo l'invio fatto a mano. Per A3 serve almeno **un PDF reale di Argo anonimizzato** (o il permesso di usarne uno vero solo in locale, fuori dal repository).

**Dati e privacy:** nessuna fattura reale nel repository (solo fixture anonimizzate); il golden test reale resta in una cartella locale ignorata da git. Da aggiornare la nomina a responsabile del trattamento e la consulenza G1 (fatture e targhe; OCR su Mistral).

**Stato delle aliquote:** 2° trimestre 2026 verificato sull'informativa ADM 353642/RU (letta: vedi sopra, compresi HVO e A-9); **3° trimestre NON verificato** tranne la riga A-1 (informativa 642547 nota solo da fonti di settore): la versione Q3 entra come «non verificata» e l'approvazione di una dichiarazione Q3 avverte finché non si carica la versione verificata.

### Domande aperte (dalla specifica, sezione 13) — da chiedere all'ufficio

Bloccano qualcosa: 1 (export XML da Argo: ora non blocca, perché si leggono comunque anche i PDF; serve un PDF di Argo di prova → A3), 4 (fonte dei km → A4), 5 (SAVO stradale o privato, data usata → A1), 6 (arrotondamenti ADM → A1, parametro), 12 (PDF ufficiali dell'informativa Q3 e della direttiva 74668/RU; l'informativa Q2 è arrivata), 13 (tracciato record → A6). Le altre (canale E.D.I., compensazione, targhe non ammissibili, mezzi a metà trimestre, HVO, deleghe, retention) restano come impostazioni o `TODO` esplicite.

## 3. Le fasi successive per Confartigianato

Ordine proposto: prima quello che serve al pilota accise e alla direzione dell'associazione (P1), poi i mestieri P1, poi P2 e P3. Ogni fase ha il suo piano e la sua approvazione, come per l'agricoltura.

| Fase | Moduli | Perché qui |
|---|---|---|
| **B — Associazione di prova e allineamento** | Organizzazione di prova «Confartigianato (dato dimostrativo)» con imprese di più mestieri; verifica con Confartigianato delle 6 funzioni già pronte sui mestieri artigiani; aggiornamento della tabella di stato | Serve per mostrare il prodotto e per il pilota accise |
| **C — Sportello e uffici** | ART-01 Sportello digitale e protocollo, ART-02 Casella unica degli uffici | P1 per la direzione; si costruisce su «parla con un operatore», richieste di documenti, email e link, pratiche con assegnazione |
| **D — Fascicolo e fatture** | ART-10 Fascicolo impresa (con «Avvio e variazioni d'impresa»), ART-12 Fatture elettroniche (generalizza il lettore XML della Fase A), ART-11 Scadenzario fiscale e contributivo, ART-13 Comunicazioni degli enti | P1 per tutti gli associati; ART-12 riusa A2 |
| **E — Autotrasporto completo** | ART-32 resto: CQC, ADR, carta tachigrafica, revisioni, albo (sui mezzi della Fase A) | Completa il mestiere del pilota |
| **F — Direzione e conoscenza** | ART-04 Cruscotto della direzione, ART-03 Base di conoscenza | P1; il cruscotto ha senso quando lo sportello produce dati |
| **G — Lavoro** | ART-16 Richieste all'ufficio paghe | P1 |
| **H — Mestieri P1** | ART-31 Impianti, ART-30 Edilizia | P1, i più richiesti dopo l'autotrasporto |
| **I — P2** | ART-05, 06, 07, 17, 18, 19, 23, 24, 27, 28, 33, 34, 35, 43 | Molti sono estensioni di funzioni esistenti |
| **L — P3** | ART-08, 09, 14, 15, 20, 25, 36–42, 44, 45 | Su richiesta |

## 4. Confronto con l'elenco generale dei moduli ART

Legenda: ✅ c'è già (da verificare sui mestieri), 🟡 in parte, ❌ da fare. «Fase» rimanda alla sezione 3.

### A. Associazione e uffici

| Codice | Modulo | Prio | Stato in SinfonIA | Fase |
|---|---|---|---|---|
| ART-01 | Sportello digitale e protocollo | P1 | 🟡 Telegram ✅, email ✅, link/QR ✅, WhatsApp pronto ma non attivo; mancano PEC, protocollo numerato, smistamento agli uffici | C |
| ART-02 | Casella unica degli uffici | P1 | 🟡 richieste «operatore» con presa in carico, richieste di documenti, assegnazione delle pratiche; mancano vista unica e modelli di risposta | C |
| ART-03 | Base di conoscenza | P1 | ❌ l'assistente IA c'è, le risposte da contenuti approvati no | F |
| ART-04 | Cruscotto della direzione | P1 | 🟡 cruscotti di organizzazione e di rete; mancano carichi per ufficio e tempi di risposta | F |
| ART-05 | Anagrafica associati e tesseramento | P2 | 🟡 rete, scheda azienda; mancano quota e tesseramento; gestionale bloccato (H8) | I |
| ART-06 | Comunicazioni mirate | P2 | 🟡 comunicazioni della rete con risposta; mancano filtri per categoria e zona | I |
| ART-07 | Corsi ed eventi | P2 | 🟡 scadenze della formazione; mancano calendario, iscrizioni, attestati | I |
| ART-08 | Convenzioni e servizi | P3 | ❌ | L |
| ART-09 | Assistente telefonico | P3 | ❌ | L |

### B. Impresa e amministrazione

| Codice | Modulo | Prio | Stato | Fase |
|---|---|---|---|---|
| ART-10 | Fascicolo impresa | P1 | 🟡 scheda azienda, archivio, visura e DURC con scadenza; manca «Avvio e variazioni d'impresa» (albo, PEC, firma, polizze) | D |
| ART-11 | Scadenzario fiscale e contributivo | P1 | 🟡 scadenzario e promemoria; mancano scadenze F24/INPS/INAIL dagli uffici e conferma del pagamento | D |
| ART-12 | Fatture elettroniche | P1 | ❌ nessun lettore XML oggi; nasce con le Fasi A2 e A3 (XML e PDF) | A2–A3 → D |
| ART-13 | Comunicazioni dell'Agenzia e degli enti | P1 | 🟡 OCR di foto e PDF con date e importi; manca l'invio all'ufficio competente | D |
| ART-14 | Privacy dell'impresa | P3 | ❌ | L |
| ART-15 | Report di sostenibilità | P3 | ❌ | L |

### C. Lavoro e personale

| Codice | Modulo | Prio | Stato | Fase |
|---|---|---|---|---|
| ART-16 | Richieste all'ufficio paghe | P1 | 🟡 pratiche e documenti attesi generici; manca la raccolta guidata | G |
| ART-17 | Presenze e buste paga | P2 | ❌ | I |
| ART-18 | Apprendistato | P2 | ❌ | I |
| ART-19 | Bilateralità artigiana (EBAV, San.Arti, Fondartigianato) | P2 | ❌ | I |
| ART-20 | Lavoratori stranieri | P3 | ❌ (vocali e dettatura in italiano) | L |

### D. Sicurezza sul lavoro

| Codice | Modulo | Prio | Stato | Fase |
|---|---|---|---|---|
| ART-21 | DVR e sicurezza di base | P1 | ✅ «Documento di valutazione dei rischi» | B |
| ART-22 | Formazione e visite mediche | P1 | ✅ «Formazione e sicurezza» (solo date) | B |
| ART-23 | DUVRI | P2 | ❌ | I |
| ART-24 | Attrezzature e verifiche periodiche | P2 | 🟡 mezzi e attrezzature solo nel quaderno di campagna | I |
| ART-25 | DPI | P3 | ❌ | L |

### E. Ambiente

| Codice | Modulo | Prio | Stato | Fase |
|---|---|---|---|---|
| ART-26 | Rifiuti e RENTRI | P1 | ✅ «Rifiuti e RENTRI» (registro, FIR, MUD, fascicolo) | B |
| ART-27 | Autorizzazioni ambientali (AUA) | P2 | ❌ | I |
| ART-28 | Gas fluorurati | P2 | 🟡 certificazioni F-gas in «Abilitazioni e patentini»; manca il registro delle apparecchiature | I |

### F. Mestieri

| Codice | Modulo | Prio | Stato | Fase |
|---|---|---|---|---|
| ART-30 | Edilizia | P1 | ❌ | H |
| ART-31 | Impianti | P1 | 🟡 solo abilitazioni | H |
| ART-32 | Autotrasporto e accise | P1 | ❌ → **Fase A** (accise), poi Fase E (CQC, ADR, tachigrafo, revisioni, albo) | A, E |
| ART-33 | Autoriparazione | P2 | 🟡 rifiuti, abilitazioni, F-gas | I |
| ART-34 | Alimentare artigiano | P2 | ✅ in gran parte con «HACCP e autocontrollo» (rilevazioni da telefono, lotti, tracciabilità, ritiri); mancano etichette e allergeni, materiali a contatto | I |
| ART-35 | Benessere | P2 | ❌ | I |
| ART-36…42 | Legno, metalmeccanica, pulizie, trasporto persone, odontotecnici, moda, comunicazione | P3 | ❌ | L |

### G. Credito e sviluppo

| Codice | Modulo | Prio | Stato | Fase |
|---|---|---|---|---|
| ART-43 | Bandi e incentivi | P2 | ✅ «Bandi e contributi» (bandi pubblicati dall'associazione, adesioni, domande e rendicontazione) | B |
| ART-44 | Credito e garanzie | P3 | ❌ | L |
| ART-45 | Cantiere digitale del cliente | P3 | ❌ | L |

**In sintesi:** dei 15 moduli P1, 3 ci sono già (ART-21, 22, 26), 8 sono in parte (ART-01, 02, 04, 10, 11, 13, 16, 31) e 4 sono da fare (ART-03, 12, 30 e 32, che parte con la Fase A accise). Il lettore di fatture XML della Fase A è la base di ART-12: per questo la Fase A, oltre che prioritaria, conviene come primo passo.

## 5. Decisioni da prendere prima di A1

1. Approvare questo piano (A0) e l'ordine A1 → A2 → A3 → A4 → A5 (A6 bloccata), con XML e PDF di Argo entrambi previsti.
2. Approvare la **nuova dipendenza** `fast-xml-parser` per le fatture XML (alternativa: lettore scritto a mano, più lento da fare e meno robusto).
3. Confermare l'impianto: associazione `TRADE_ASSOCIATION` che lavora sulle imprese per delega, nuova funzione di settore «Rimborso accise» per il modulo `artisan`.
4. Chi gira all'ufficio di Portogruaro le domande aperte della sezione 2 (in particolare: un PDF di Argo di prova, km, SAVO stradale o privato, PDF dell'informativa Q3).
