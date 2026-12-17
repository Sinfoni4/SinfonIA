# SinfonIA — Funzionalità per il sito web

**Stato al 02/12/2026**, ramo `main` dopo la PR #133 (Fase 3C). Le funzioni indicate come disponibili sono installate sull'ambiente di staging `https://staging.synfonia.it`.

Questo documento raccoglie **tutti gli aspetti funzionali** di SinfonIA per chi progetta e scrive il sito web del prodotto: testi, pagine, schermate da mostrare e promesse da evitare. Non è documentazione tecnica. Per i dettagli di sviluppo valgono `docs/ELENCO_STEP_MANCANTI.md` e `docs/SINFONIA_FUNZIONALITA.md`.

---

## Come leggere il documento

Ogni funzione ha uno **stato**. Il sito deve rispettarlo: una funzione che non è «disponibile» non va presentata come pronta.

| Stato | Significato | Come presentarla sul sito |
|---|---|---|
| ✅ **Disponibile** | Costruita, provata e installata | Come funzione del prodotto |
| 🧪 **In prova** | Costruita, da verificare con un pilota o con dati reali | «In sperimentazione con le prime aziende» |
| 🛠 **In arrivo** | Progettata o in sviluppo | «Prossimamente», senza date se non confermate |
| ⏸ **In attesa** | Dipende da accordi, fornitori o pareri legali | Non citarla, oppure solo come direzione futura |

In fondo ci sono una **mappa delle pagine** suggerite per il sito, i **messaggi chiave**, le **frasi da evitare** e un **glossario**.

---

## 1. Che cos'è SinfonIA

**In una frase**: SinfonIA è la piattaforma che mette in ordine pratiche, documenti e scadenze delle imprese e delle loro reti, e si usa anche da Telegram, scrivendo come a una persona.

**Il problema che risolve**
- Le piccole imprese ricevono e devono tenere documenti, scadenze e registri sparsi tra carta, email, WhatsApp e cartelle.
- Le reti, i consorzi, le cooperative e le associazioni di categoria seguono molte imprese e faticano a sapere chi ha cosa e cosa scade.
- I consulenti e i CAA chiedono gli stessi documenti più volte e lavorano su copie non aggiornate.

**La risposta di SinfonIA**
- Un unico posto per **pratiche, archivio documenti, registri di settore e scadenze**, per ogni impresa.
- **Promemoria automatici** in chat prima di ogni scadenza.
- **Lettura automatica dei documenti** come proposta, sempre verificata da una persona.
- Un **assistente** che capisce richieste scritte in italiano corrente.
- **Reti e deleghe**: l'impresa decide chi può vedere cosa, per quanto tempo.
- Ogni dato resta dell'impresa: le reti vedono numeri aggregati, non i dati delle singole aziende.

**Da dove è partito**: dal settore musicale (cooperative di artisti). Oggi il settore più completo è l'**agricoltura**, con il primo pilota previsto con la rete **TerreFVG**.

---

## 2. Per chi è

| Destinatario | Che cosa ci fa | Dove lavora |
|---|---|---|
| **Impresa** (azienda agricola, artigiana, cooperativa) | Tiene pratiche, documenti, registri, terreni e scadenze; riceve promemoria e comunicazioni; dà deleghe | Chat, Mini App, dashboard |
| **Soci e collaboratori** dell'impresa | Mandano documenti e registrazioni dal telefono, vedono le proprie pratiche e scadenze | Chat e Mini App |
| **Rete d'imprese, consorzio, cooperativa** | Raccoglie le aziende aderenti, scrive loro comunicazioni, vede statistiche aggregate, lavora con le deleghe ricevute | Dashboard |
| **Associazione di categoria** (es. Confartigianato) | Come una rete: aderenti, comunicazioni, assistenza alle imprese tramite delega | Dashboard |
| **Consulente, studio professionale, CAA** | Lavora sulle pratiche e sui dati che le imprese gli delegano, con i limiti decisi dall'impresa | Dashboard |
| **Gestore della piattaforma** | Crea le organizzazioni, accende moduli e funzioni, controlla salute, backup e consumi | Console di piattaforma |

Tipi di organizzazione previsti: azienda, rete, consorzio, cooperativa, associazione di categoria, associazione, studio professionale, altro.

---

## 3. Quattro modi di usarlo

### 3.1 La chat su Telegram ✅ (WhatsApp 🛠)
Il modo più semplice per chi sta nei campi o in bottega.

- **Scrivere come a una persona**: «crea una pratica per la domanda PAC», «a che punto è la pratica 12?», «che scadenze ho?». L'assistente capisce anche gli errori di battitura e, se manca un dato, fa una domanda.
- **Mandare un documento**: si fotografa o si inoltra un PDF; la chat chiede a quale pratica appartiene o lo mette nell'archivio, con conferma.
- **Menu e pulsanti** con solo ciò che è attivo per l'azienda e permesso alla persona: scadenze, documenti, comunicazioni, operatore, cambio azienda.
- **Avvisi**: promemoria delle scadenze, cambi di stato delle pratiche, comunicazioni della rete, documenti letti o rifiutati (con il link alla pratica, mai dati sensibili nel messaggio).
- **«Parla con un operatore»**: apre una richiesta di assistenza che gli operatori vedono in dashboard.
- **Comandi utili**: elenco pratiche, stato di una pratica, crea / valida / completa / annulla pratica, scadenze, nuova o chiudi scadenza, comunicazioni da leggere, export.
- **L'assistente non decide da solo**: ogni cambio di stato, eliminazione o annullamento viene proposto e richiede «Sì / No».

WhatsApp Business è costruito alla pari di Telegram ma **non è ancora attivo** (servono verifica Meta e costi dei messaggi). I **messaggi vocali** vengono trascritti e trattati come un messaggio scritto, dove l'assistente IA è attivo; nella Mini App e nell'app web si può anche **dettare** il testo dei campi con il pulsante 🎙️ (🧪 in prova).

### 3.2 La Mini App di Telegram ✅
Un'app dentro Telegram, con il **logo e i colori dell'organizzazione**, senza installare nulla.

- **Oggi**: cosa scade e cosa c'è da fare, comunicazioni da leggere.
- **Agenda**: le scadenze in ordine di data.
- **Pratiche**: elenco e scheda della pratica, con i documenti.
- **Registri di settore**: consultazione e nuove voci (es. un trattamento nel quaderno di campagna) dal telefono, per le funzioni accese anche per la Mini App.
- **Comunicazioni**: lettura e, per lo staff, risposta.
- **Assistente**: la stessa conversazione della chat.

### 3.3 La dashboard web ✅
Per chi lavora in ufficio: amministratori e operatori dell'impresa, reti, consulenti.

- Accesso con **codice di 6 cifre via email**, senza password.
- **Installabile** sul telefono o sul computer come un'app.
- **Si usa da telefono**: nessuna pagina scorre di lato, le tabelle diventano schede.
- **Accessibile**: collegamento «Vai al contenuto», etichette dei campi, contrasti di livello WCAG AA controllati in automatico (la prova manuale con tastiera e lettore di schermo è ancora da fare).
- Una persona che lavora per più organizzazioni sceglie con quale lavorare.

### 3.4 La console di piattaforma ✅
Per chi gestisce SinfonIA (non per i clienti): organizzazioni, moduli e funzioni attive, quote, salute del sistema, backup, consumi; tabelle delle aliquote delle accise e fornitori di carburante (una persona carica, un'altra pubblica). Le azioni delicate chiedono un codice di conferma.

---

## 4. Funzioni comuni a tutti i settori

### 4.1 Accesso, persone e ruoli ✅
- **Accesso senza password**: codice di 6 cifre via email (da `noreply@synfonia.it`, con SPF, DKIM e DMARC).
- **Inviti** per email con link; collegamento verificato della chat con `/accedi`.
- **Più organizzazioni per persona**, con un ruolo diverso in ciascuna.
- **Ruoli di base**: amministratore, operatore, socio o collaboratore.
- **Ruoli personalizzati**: l'organizzazione li crea partendo da un ruolo di base, senza mai dare più di quello; per ogni permesso si sceglie il perimetro (solo le proprie, proprie e assegnate, tutta l'organizzazione).
- **Revoca immediata**: chi viene tolto perde l'accesso alla richiesta successiva e non riceve più gli avvisi in coda.
- **Scheda della persona**: ruolo, pratiche create e assegnate, scadenze aperte, documenti da verificare.
- **Canale preferito** per gli avvisi automatici (Telegram, WhatsApp o entrambi), scelto da ogni persona.

### 4.2 Pratiche ✅
- Creazione da chat o dashboard, ricerca, filtri, **priorità**, ordinamento.
- **Stati**: bozza, aperta, in verifica, completata, annullata (con motivo), esito negativo; «in attesa dell'azienda» quando ci sono richieste di documenti aperte.
- **Fasi del settore** (es. raccolta documenti, istruttoria, integrazione richiesta, contratto da firmare).
- **Tipi di pratica e campi** propri di ogni settore, con i **documenti attesi** (checklist).
- **Richieste di documenti** all'impresa, con scadenza e promemoria.
- **Titolare della pratica** (la persona per cui è) e **assegnazione** a un operatore.
- **Bacheca Kanban** per stato, con spostamento confermato.
- **Commenti** e **note interne** (visibili solo allo staff), ritirabili ma mai modificati.
- **Termine di presentazione** che diventa automaticamente una scadenza.
- **Protezione dai doppi invii**: la stessa operazione mandata due volte ha effetto una volta sola.

### 4.3 Archivio documenti dell'impresa ✅
- Tutti i documenti dell'impresa, **anche fuori dalle pratiche**: categoria, data del documento, **scadenza**, stato di verifica, **versioni** del file.
- **Visibilità «solo amministratori»** per i documenti riservati.
- «Conservare fino al» informativo; **archiviazione senza cancellazione**.
- **Ricerca** su titolo, nomi dei file e dati verificati; **vista unica** con i file di pratiche e registri.
- **Caricamento da Telegram** con conferma.
- 🧪 **Caricamento via email** e con **link o QR a scadenza** per chi è esterno (commercialista, fornitore): i file arrivano in «Da smistare» e una persona li mette nella pratica o nella voce giusta.
- La **scadenza di un documento** entra da sola nello scadenzario.
- Export CSV dell'indice.

### 4.4 Lettura automatica dei documenti (OCR) ✅ / 🧪
- Foto e PDF vengono letti sul server: importi, partite IVA, codici fiscali, date, fornitori.
- Quello che viene letto è **solo una proposta**: una persona conferma o corregge nella sezione **«Da verificare»**.
- La lettura non sovrascrive mai l'originale.
- 🧪 L'accuratezza sui documenti agricoli reali va ancora misurata con il pilota.

### 4.5 Scadenzario e promemoria ✅
- Scadenze dell'organizzazione e delle persone, da chat e da dashboard.
- **Scadenze collegate**: nascono e si aggiornano da sole dai documenti in archivio, dai termini delle pratiche, dalle voci dei registri e dai contratti dei terreni.
- **Affidabilità** di ogni scadenza: confermata, da verificare, solo informativa.
- **Promemoria** nei giorni scelti dall'organizzazione (60, 30, 15, 7, 3, 1 giorni prima, e il giorno stesso).
- **Solleciti** dopo la scadenza ancora aperta (1, 3, 7, 15, 30 giorni dopo), anche agli operatori se l'organizzazione lo sceglie.
- **Fascia di silenzio** (di base 21:00–8:00): gli avvisi automatici nati di notte arrivano al mattino.
- **Registro degli invii**: chi ha ricevuto quale avviso, su quale canale, con quale esito (mai il testo), esportabile.

### 4.6 Assistente con intelligenza artificiale ✅
- Capisce richieste in italiano corrente, fa domande se manca qualcosa, corregge i refusi.
- **Fornitore europeo**: Mistral AI.
- **Non decide mai da solo**: propone e chiede conferma per ogni azione che cambia qualcosa.
- **Dati personali ridotti al minimo** prima di ogni chiamata; difese contro i tentativi di manipolazione (prompt injection).
- **Tracce** di ogni uso (fornitore, modello, tempi, esito), **mai il testo** delle conversazioni.
- L'IA si può spegnere.

### 4.7 Reti, adesioni e statistiche ✅
- Una rete (o consorzio, associazione) raccoglie le aziende tramite **adesioni** (inviti, conferme).
- La rete vede **solo numeri aggregati**: aderenti, inviti, deleghe ricevute, richieste aperte, lettura delle comunicazioni. **Mai i dati delle singole aziende** senza una delega.

### 4.8 Deleghe ✅
- L'impresa dà a un consulente, a uno studio, alla rete o al CAA l'accesso a **ciò che sceglie**: pratiche, profilo aziendale, archivio documenti, singoli registri, terreni.
- Per ogni delega: **operazioni** ammesse (leggere, aggiornare), **durata** fino a 12 mesi, rinnovo e **revoca** immediata.
- Chi usa una delega lascia traccia nel registro attività dell'impresa.
- Avviso quando una delega sta per scadere.

### 4.9 Comunicazioni dalla rete alle aziende ✅
- La rete scrive a tutte le aziende aderenti o a quelle scelte (filtri per nome, comune, settore).
- **Di servizio** (arrivano sempre) o **informative** (l'azienda può rinunciarvi, rete per rete); anche **riservate** (in chat solo il titolo).
- **Conferma di lettura**: la rete vede chi ha letto.
- L'azienda **risponde**; la risposta la legge solo la rete che ha scritto.
- Le comunicazioni non si modificano: si possono solo ritirare.

### 4.10 Home, consumi e quote ✅
- **Home dell'impresa**: pratiche, documenti da verificare o in scadenza, comunicazioni da leggere, consumi del mese, funzioni attive.
- **Home della rete**: aderenti, deleghe, richieste, comunicazioni.
- **Consumi**: avvisi inviati, comunicazioni, uso dell'assistente, attivazioni, **spazio occupato**.
- **Quote mensili indicative** con avviso all'80% e al 100%, **senza mai bloccare**.

### 4.11 Export ✅
- Pratiche, registri e archivio in **CSV, Excel e PDF**.
- **Export pianificato** solo per chi lo sceglie.

### 4.12 Registro attività ✅
- Ogni azione importante è registrata (chi, quando, cosa), **senza il contenuto** dei documenti o dei messaggi.
- Il registro non si può modificare.

---

## 5. Settori

Ogni settore aggiunge un **modulo** (tipi di pratica, campi, fasi, documenti attesi, istruzioni per l'assistente) e delle **funzioni di settore** (registri e pagine dedicate). Il gestore della piattaforma le accende per ogni organizzazione, separatamente per dashboard e Mini App.

### 5.1 Agricoltura — il settore più completo

**Pratiche agricole ✅**: domanda PAC, bando di sviluppo rurale / contributo, certificazione biologica o SQNPI, altro; anno di campagna e termine di presentazione; documenti attesi come fascicolo aziendale, documento del titolare, visura, certificato BIO con scadenza.

**Registri agricoli ✅ (🧪 contenuti da verificare con TerreFVG)**

| Registro | Che cosa contiene |
|---|---|
| Quaderno di campagna | Trattamenti e lavorazioni per appezzamento, con quantità e unità |
| Abilitazioni e patentini | Patentini e abilitazioni delle persone, con il rinnovo |
| Documento di valutazione dei rischi | Revisioni del DVR e figure della sicurezza |
| Fascicolo e scadenze PAC | Aggiornamenti del fascicolo, domande, pagamenti |
| Carburante agricolo (UMA) | Assegnazione annuale e prelievi |
| Certificazioni BIO | Certificato, programma annuale, visite ispettive |
| Formazione e sicurezza | Corsi, visite mediche, DPI consegnati |

Per tutti i registri: **storico** di ogni modifica, **rettifiche e annullamenti** tracciati (mai cancellazioni), **allegati**, export CSV/Excel/PDF, **scadenze collegate**, **persona da avvisare** (es. il titolare del patentino), consultazione e compilazione **anche per delega**.

**Profilo aziendale multiattività ✅**
Questionario su attività (coltivazioni e seminativi, ortofrutta, viticoltura e cantina, allevamento, birrificio, trasformazione alimentare, biologico, vendita diretta, vendita tramite Quota TerreFVG), addetti e sedi. Ogni modifica crea una **versione**; un delegato (rete, consulente) può **verificarla**.

**Catalogo dei moduli agricoli ✅ (pagina «Moduli agricoli»)**
Dal profilo SinfonIA **suggerisce**, motivandoli, i moduli da valutare. Nessuna attivazione automatica e nessuna dichiarazione di conformità: per ogni modulo è indicato lo stato tecnico e che la conformità è «da verificare».

| Codice | Modulo | Stato |
|---|---|---|
| AGR-01 | Quaderno di campagna e fitosanitari | 🧪 |
| AGR-02 | Fertilizzazioni, nitrati e irrigazioni | 🛠 |
| AGR-03 | Fascicolo PAC e rapporti con CAA | 🧪 |
| AGR-04 | Vitivinicolo e registri di cantina | 🧪 |
| AGR-05 | Zootecnia e registri di allevamento | 🛠 |
| AGR-06 | Birrifici, cotte e accise | 🛠 |
| AGR-07 | HACCP e autocontrollo alimentare | 🧪 |
| AGR-08 | BIO, SQNPI e certificazioni | 🧪 |
| AGR-09 | Rifiuti agricoli e RENTRI | 🧪 |
| AGR-10 | Sicurezza, lavoro e formazione | 🧪 |
| AGR-11 | Bandi, contributi e rendicontazione | 🛠 |
| AGR-12 | Lotti e tracciabilità IRIS Trust | 🛠 |
| AGR-13 | Quota TerreFVG: acquisti anticipati | 🛠 |
| AGR-14 | EUDR e due diligence di filiera | 🛠 |
| AGR-15 | Energia, acqua e sostenibilità | 🛠 |

**Terreni ✅** (pagina «Terreni», accesa dalla console)
- **Particelle catastali**: Comune e codice, foglio, particella, subalterno, superficie catastale. Superfici in ettari o m², sempre con l'unità.
- **Appezzamenti**: i campi come li coltiva l'azienda, fatti di parti di particelle; ogni collegamento ha superficie e periodo, e un cambio conserva lo storico.
- **Import** delle particelle da un modello CSV o Excel, con anteprima e senza doppioni.
- **Titoli di conduzione** per particella: proprietà, affitto, comodato, usufrutto, enfiteusi, altro; date, quota di comproprietà, superficie condotta, concedente, **contratto dall'archivio**. La **fine di un contratto** diventa una scadenza con i suoi promemoria.
- **Piano colturale** per campagna: per ogni appezzamento coltura, varietà, superficie, semina o trapianto, raccolta prevista, anche più cicli. La bozza si **approva**: ogni versione approvata **non si modifica più** ed è sempre consultabile. Accanto a ogni appezzamento, la **coltura dell'anno prima** (avvicendamenti).
- **«Da verificare»**: particelle doppie, superfici oltre il catastale, appezzamenti senza particelle, particelle senza titolo, contratti scaduti su terreni ancora coltivati, quote oltre il 100%, colture sovrapposte oltre la superficie. Sono **segnalazioni**, mai blocchi né giudizi di ammissibilità.
- Particelle, appezzamenti e superficie ammissibile PAC sono **concetti distinti**: SinfonIA non calcola l'ammissibilità.

**In arrivo per l'agricoltura 🛠**
- Collegamento del quaderno di campagna con appezzamenti e colture (scelta da elenco, controllo che la coltura fosse sull'appezzamento in quella data), **quadro delle superfici per campagna**, scelta dell'appezzamento da Telegram (Fase 3D).
- Fasi successive della specifica «SinfonIA Agricoltura» e «PAC Ready + Quaderno Digitale»: catalogo prodotti, registri completi di trattamenti e fertilizzazioni, magazzino, lotti e tracciabilità, rapporti con il CAA, connettore con il gestionale (Odoo).

### 5.2 Artigianato — in parte
- **Pratiche artigiane ✅**: avvio o variazione d'impresa, abilitazione o patentino, formazione obbligatoria, bando o contributo, rifiuti e ambiente, altro; documenti attesi come documento del titolare, visura, DURC con scadenza.
- **Registri ✅**: documento di valutazione dei rischi, formazione e sicurezza, abilitazioni e patentini (anche impianti e F-gas).
- **Rimborso accise gasolio 🛠**: mezzi con classe Euro, massa e periodi di possesso, con l'indicazione se contano per il rimborso (decisione dell'ufficio sempre motivata), e km di ogni trimestre; fatture del gasolio dal PDF esportato da Argo, lette in automatico (anche le scansioni) e controllate riga per riga: quelle in ordine contano subito, le altre restano da rivedere con le anomalie in evidenza. Il rimborso del trimestre si calcola da solo con la tabella aliquote pubblicata: per quadro e targa litri, km e rimborso, ogni numero si apre sulle fatture che lo compongono, con le anomalie da sistemare e il riepilogo in PDF ed Excel. I km di ogni mezzo si dividono tra i quadri (con una proposta in proporzione ai litri) e la dichiarazione la approva un amministratore, o l'associazione con una delega che lo prevede: scelta tra compensazione in F24 e rimborso in denaro, dichiarazione sostitutiva, PDF approvato che non cambia più. Se dopo cambia qualcosa si approva una nuova versione con il motivo; l'invio all'Agenzia delle Dogane, fatto a mano, e il suo esito si annotano. L'associazione ci lavora con una delega. La revisione di una fattura mostra il PDF accanto alle righe e porta alla pagina di ogni riga. Dalla Mini App l'impresa vede il rimborso del trimestre, rivede e valida le fatture in ordine, ne carica di nuove anche fotografandole, conferma i mezzi e scrive i km. La finestra dell'Agenzia delle Dogane per la dichiarazione compare in «Scadenze» (da verificare sull'informativa) e si chiude con l'invio; con la compensazione in F24 compaiono anche i termini per usare il credito, e l'invio si annota solo con il servizio telematico E.D.I. In chat arrivano, una volta sola, le fatture nuove da rivedere e, all'apertura della finestra e 10 giorni prima della fine, la richiesta dei km e dei mezzi da confermare; l'associazione con la delega può chiederli anche lei e vede quando la delega finisce prima della scadenza.
- **In arrivo 🛠**: bandi e contributi, avvio e variazioni d'impresa (SCIA, albo artigiani, pratiche camerali), rifiuti (registro di carico e scarico, formulari, RENTRI, MUD), rimborso delle accise sul gasolio commerciale (calcolo per mezzo e quadro dalle fatture dei fornitori).

### 5.3 Musica e spettacolo — pratiche
- **Pratiche ✅**: pratica «Musicale» (data e luogo dell'evento, contratto da firmare, in attesa del pagamento; contratto di scrittura e certificato di agibilità) e pratica «Artista» (nome d'arte, documento d'identità).
- **Da definire ⏸**: registri di settore (calendario eventi, agibilità, borderò SIAE, compensi) e connettori INPS ex-ENPALS, SIAE, fatturazione elettronica.

### 5.4 Generico ✅
Modulo di base per qualunque organizzazione: pratiche, archivio, scadenze, chat e assistente, senza funzioni di settore.

---

## 6. Mappa della dashboard

| Sezione | Che cosa c'è |
|---|---|
| Home | Riepilogo dell'impresa o della rete |
| Pratiche | Elenco, ricerca, nuova pratica, scheda con stati, documenti, commenti |
| Bacheca | Pratiche per stato, assegnazione |
| Scadenze | Scadenzario, registro degli invii |
| Archivio | Documenti dell'impresa, versioni, verifica |
| Da verificare | Dati letti dai documenti da confermare |
| Richieste | Richieste di documenti aperte |
| Registri di settore | Una pagina per ogni funzione accesa |
| Terreni | Particelle, appezzamenti, titoli, piano colturale, da verificare |
| Profilo aziendale, Moduli agricoli | Profilo multiattività e suggerimenti |
| Comunicazioni | Ricevute e (per le reti) inviate |
| Rete, Statistiche, Adesioni | Per reti e aziende aderenti |
| Deleghe | Date e ricevute, con l'accesso a ciò che è delegato |
| Assistenza | Richieste «parla con un operatore» |
| Export | Export e export pianificato |
| Persone | Membri, inviti, ruoli, ruoli personalizzati, scheda persona |
| Attività | Registro attività, uso dell'assistente, consumi |
| Impostazioni | Promemoria, solleciti, fascia di silenzio, logo e colori della Mini App |
| Profilo | Dati della persona, canale preferito per gli avvisi |

---

## 7. Fiducia, sicurezza e privacy

Punti da comunicare (✅ già veri oggi):

- **Ogni organizzazione è isolata** dalle altre; i test verificano che nessuno apra dati di un'altra organizzazione.
- **I dati sono dell'impresa**: le reti vedono solo aggregati; consulenti e CAA vedono solo ciò che l'impresa delega, per il tempo deciso.
- **Nessuna password**: accesso con codice via email; sessioni a scadenza.
- **L'IA non decide**: ogni azione che cambia qualcosa chiede conferma a una persona; i dati letti dai documenti sono proposte.
- **IA europea** (Mistral) con dati personali ridotti al minimo; il testo delle conversazioni non viene registrato nelle tracce.
- **Storico intatto**: registri, profili e piani colturali approvati non si riscrivono; le correzioni restano visibili.
- **Backup notturni cifrati**, con verifica del ripristino.
- **Server in Italia** per l'ambiente attuale (VPS Aruba). ⚠ Da confermare per l'ambiente di produzione prima di scriverlo sul sito.
- **Database con ruoli separati** (migrazioni, applicazione con privilegi minimi, backup).
- **Accessibilità** controllata in automatico (WCAG AA).

Da **non** scrivere finché non è deciso: certificazioni (ISO, ecc.), percentuali di disponibilità (SLA), conformità GDPR «certificata». La consulenza legale e privacy è in corso.

---

## 8. Che cosa non fa (da evitare sul sito)

- **Non sostituisce il SIAN** né il fascicolo aziendale ufficiale e **non presenta domande** agli enti.
- **Non calcola la superficie ammissibile PAC** né l'ammissibilità a contributi.
- **Non garantisce la conformità** alle norme: aiuta a tenere in ordine dati e scadenze; le regole vanno verificate da professionisti.
- **Non inventa** dosi, intervalli di sicurezza o autorizzazioni dei prodotti.
- **Non legge i documenti «da solo»**: ogni dato letto va verificato da una persona.
- **Non è (ancora) un gestionale contabile** né fa fatturazione.

---

## 9. Che cosa arriva

| Funzione | Stato |
|---|---|
| Terreni collegati al quaderno di campagna, quadro superfici per campagna (3D) | 🛠 |
| Funzioni artigiane: bandi, avvio impresa, rifiuti e MUD, rimborso accise sul gasolio | 🛠 |
| Caricamento documenti via email (`documenti@synfonia.it`) e link/QR a scadenza per esterni | 🧪 in prova |
| Messaggi vocali trascritti | 🧪 in prova |
| Dettatura 🎙️ nei campi di testo (Mini App e app web) | 🧪 in prova |
| WhatsApp Business attivo | ⏸ verifica Meta e costi |
| Chat dal vivo operatore–socio e storico dei messaggi | ⏸ consulenza |
| Connettore gestionale (Odoo) | ⏸ scelta del gestionale del pilota |
| Connettori PA e di categoria (INPS ex-ENPALS, SIAE, SDI) | ⏸ accordi con gli enti |
| Secondo fattore per la console, monitoraggio esterno | 🛠 |
| Abbonamenti, pagamenti e fatturazione alle organizzazioni | ⏸ modello commerciale da definire |

**Prezzi**: non ancora definiti. Il sito può proporre «Richiedi una demo» o «Partecipa al pilota» invece di un listino.

---

## 10. Pagine suggerite per il sito

1. **Home**: la frase in una riga, i tre vantaggi (tutto in un posto, promemoria in chat, dati sotto il controllo dell'impresa), i quattro modi di usarlo, chiamata a «Richiedi una demo».
2. **Come funziona**: chat, Mini App, dashboard; un esempio di giornata (foto del documento in chat → proposta letta → verifica → scadenza → promemoria).
3. **Per le aziende agricole**: registri, terreni e piano colturale, profilo e moduli suggeriti, PAC e CAA tramite delega.
4. **Per reti, consorzi e cooperative**: adesioni, comunicazioni con conferma di lettura, statistiche aggregate, deleghe.
5. **Per gli artigiani** e **per la musica**: ciò che è disponibile, con «in arrivo» dove serve.
6. **Per consulenti e CAA**: lavorare sulle deleghe, senza chiedere due volte gli stessi documenti.
7. **Sicurezza e privacy**: i punti della sezione 7.
8. **Pilota TerreFVG / Casi**: quando ci saranno riscontri reali.
9. **Contatti / Demo**.

**Schermate già pronte** in `docs/sito-screenshots/`, fatte il 02/12/2026 sul server di prova locale con un'azienda di prova e dati inventati (nessun dato reale né indirizzo personale):

| File | Che cosa mostra | Formato |
|---|---|---|
| `01-scadenze-computer.png` | Scadenzario con giorni mancanti, affidabilità e una scadenza nata da un contratto d'affitto («Dai terreni») | Computer, 2880×1800 |
| `02-terreni-particelle-computer.png` | Particelle con superficie, appezzamenti e titolo in corso | Computer, 2880×1800 |
| `03-terreni-titoli-computer.png` | Titoli di conduzione di una particella con il contratto dall'archivio | Computer, 2880×1800 |
| `04-piano-colturale-computer.png` | Bozza del piano colturale 2027, coltura dell'anno prima, «Approva la versione 1» | Computer, 2880×1800 |
| `05-archivio-computer.png` | Archivio dei documenti dell'impresa | Computer, 2880×1800 |
| `06-scadenze-telefono.png` | Scadenzario da telefono | Telefono, 1170×2532 |
| `07-piano-colturale-telefono.png` | Piano colturale da telefono, righe a schede | Telefono, 1170×2532 |

Nella barra laterale compare l'indirizzo dell'account di prova (`prova3b.admin@sinfonia.test`): va bene così o si può ritagliare.

**Schermate ancora da preparare**: chat Telegram con un promemoria e una proposta di pratica e Mini App «Oggi» (vanno fatte dal telefono, dentro Telegram); Home dell'impresa con pratiche in corso; comunicazione della rete con le letture; pagina delle deleghe.

---

## 11. Messaggi chiave

- «Pratiche, documenti e scadenze della tua impresa, in un posto solo.»
- «Scrivi su Telegram come a una persona: SinfonIA capisce e ti ricorda le scadenze.»
- «I tuoi dati restano tuoi: decidi tu chi li vede e per quanto tempo.»
- «L'intelligenza artificiale propone, tu decidi.»
- «Per le reti: parla con tutte le aziende aderenti e sai chi ha letto.»

---

## 12. Glossario

| Termine | Significato in SinfonIA |
|---|---|
| Organizzazione | Un'impresa, una rete, un'associazione o uno studio che usa SinfonIA |
| Rete | Organizzazione che raccoglie aziende aderenti (consorzio, cooperativa, associazione di categoria) |
| Adesione | Il legame tra un'azienda e una rete |
| Delega | Accesso dato da un'impresa a un'altra organizzazione o persona, limitato e a scadenza |
| Pratica | Un adempimento o una domanda da seguire (es. domanda PAC) |
| Registro | Elenco di voci di settore con storico (es. quaderno di campagna) |
| Scadenza collegata | Scadenza creata e aggiornata da un documento, una pratica, un registro o un contratto |
| Particella | Unità catastale (Comune, foglio, particella) |
| Appezzamento | Campo coltivato, fatto di parti di particelle |
| Titolo di conduzione | Il motivo per cui l'azienda conduce una particella (proprietà, affitto, comodato…) |
| Piano colturale | Che cosa si coltiva, dove e quando in una campagna |
| Mini App | L'app dentro Telegram |
| Da verificare | Segnalazioni e proposte che una persona deve controllare |
