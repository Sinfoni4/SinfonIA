# SinfonIA — Elenco completo degli step implementativi mancanti

**Data**: 27/11/2026 · **Base**: `main` dopo la PR #115 · **Fonti**: `docs/PROGETTO_ARCHITETTURA_3_LIVELLI.md` (ondate A–D, decisioni H1–H10), `docs/PROGETTO_FASE1_IDENTITA_SICUREZZA.md` (micro-fasi MF, decisioni D), `docs/PROGETTO_FRONTEND_V2.md`, `docs/CRONOPROGRAMMA_EVOLUTIVO.md`, `docs/CONSULENZA_LEGALE_PRIVACY_DOMANDE.md`, verifiche sul codice e sullo staging su VPS.

Le stime sono in giorni di lavoro, indicative, e non comprendono le attese esterne (fornitori, Meta, consulenza). Ogni migrazione, dipendenza nuova, servizio a pagamento e intervento sullo staging o in produzione richiede un'approvazione separata al momento dell'esecuzione.

Questa versione sostituisce quella del 24/11/2026: le voci fatte nel frattempo sono riassunte nella sezione 0 e non compaiono più tra quelle da fare. La sezione 0bis riassume lo stato per settore dell'utilizzatore finale (agricoltura, artigianato, musica).

---

## 0. Situazione al 27/11/2026

**Fatto e in `main`, attivo sullo staging** (`https://staging.synfonia.it`, VPS Aruba in Italia):

- Identità, appartenenze, revoca, ruoli PostgreSQL separati; colonne del modello precedente rimosse (MF12).
- Accesso con codice via **email vera** (SMTP `noreply@synfonia.it`, MF6/D11); SPF, DKIM e DMARC (`p=none`) attivi sul dominio.
- Collegamento verificato della chat con `/accedi` e link personali di Telegram (AGX-10, MF7 in parte).
- Dashboard delle organizzazioni (aspetto dashboard-01), console di piattaforma con salute del sistema, archivio allegati, ultimo backup e consumi IA.
- **Ondata A completa** (verifica dei dati letti, pulsanti e menu, avvisi, «parla con un operatore», bacheca e assegnazione).
- **B5** reti d'imprese, adesioni, statistiche aggregate (MF9, D4) e deleghe (MF8, D3), con le pagine per tipo di organizzazione.
- **B4** backup notturno cifrato fatto dall'applicazione, con controllo di ripristino mostrato in console.
- **B2** ruoli personalizzati (anche «proprie e assegnate»); **B3** eventi di consumo e report (tariffe `USAGE_RATES` non ancora impostate).
- AGX-01…AGX-12: ricezione sicura dei documenti, identificativi d'impresa, titolare della pratica, deleghe operative, checklist e richieste di documenti, lettura OCR in background con nuovi tentativi, documenti in chat.
- **Mini App Telegram** (con assistente, logo e colori dell'organizzazione).
- **Moduli di settore** musicale, agricolo (`agri`) e artigiano; funzioni di settore accese a parte per dashboard e Mini App, con **registri** (allegati, export CSV/Excel/PDF, scadenze collegate intitolate con il tipo di voce, persona da avvisare, consultazione e compilazione con delega). Dettaglio per settore nella sezione 0bis.
- Assistente IA su **Mistral** (`mistral-small-latest`, fornitore UE).
- Export in Excel e PDF accanto al CSV (il PDF va a capo nelle celle lunghe); avvisi OCR in italiano; benvenuto con il nome dell'organizzazione; pulizia del database di test; dashboard installabile; test end-to-end e di accessibilità nella CI; `TRUST_PROXY` dietro nginx.

---

## 0bis. Stato per settore dell'utilizzatore finale

La **parte comune** (accesso, organizzazioni, reti e deleghe, ruoli, pratiche, documenti e OCR, scadenzario e promemoria, Mini App, assistente IA, export, backup) vale per tutti i settori. Ogni settore aggiunge un **modulo** (tipi di pratica, campi, sotto-stati, documenti attesi, istruzioni per l'IA) e, se previste, **funzioni di settore** (registri con scadenze, allegati, export, persona da avvisare e delega).

| Settore | Modulo pratiche | Funzioni di settore | Pronto per un pilota |
|---|---|---|---|
| Agricoltura (TerreFVG) | ✅ | 7 su 7 | Sì, da configurare con i dati reali |
| Artigianato (Confartigianato) | ✅ | 3 su 6 | In parte |
| Musica (cooperative musicali) | ✅ | nessuna definita | Solo per le pratiche |

### Agricoltura (TerreFVG) — completo

**Fatto**

- Modulo `agri`: pratica «Agricola» (domanda PAC, bando di sviluppo rurale, certificazione biologica, altro), anno di campagna e termine di presentazione; sotto-stati raccolta documenti, istruttoria, integrazione richiesta; documenti attesi fascicolo aziendale, documento del titolare, visura, certificato BIO (con scadenza).
- Funzioni di settore, tutte pronte (PR #108, #109, #112):

| Funzione | Contenuto | Stato |
|---|---|---|
| Quaderno di campagna | Trattamenti e lavorazioni per appezzamento, quantità con unità | ✅ |
| Abilitazioni e patentini | Patentini e abilitazioni delle persone con rinnovo | ✅ |
| Documento di valutazione dei rischi | Revisioni del DVR e figure della sicurezza | ✅ |
| Fascicolo e scadenze PAC | Aggiornamenti del fascicolo, domande e pagamenti | ✅ |
| Carburante agricolo (UMA) | Assegnazione annuale e prelievi | ✅ |
| Certificazioni BIO | Certificato, programma annuale di produzione, visite ispettive | ✅ |
| Formazione e sicurezza | Corsi, visite mediche, DPI consegnati | ✅ |

- Persona da avvisare (patentini, corsi, visite mediche, PR #113), registri con delega (PR #114), titoli delle scadenze con il tipo di voce (PR #115), PDF con celle a capo (PR #110).
- Dati dimostrativi in TerreFVG (prova) in tutti i 7 registri.
- Specifica «SinfonIA Agricoltura», Fase 1 (fondazioni): storico, rettifiche e annullamento delle voci dei registri (PR #117); affidabilità delle scadenze — confermata, da verificare, informativa (PR #118); profilo aziendale multiattività versionato, verificabile da un delegato (PR #119); catalogo dei moduli AGR-01…AGR-15 con stato tecnico, conformità «non verificata» e suggerimenti motivati dal profilo, senza attivazioni automatiche (pagina «Moduli agricoli», Fase 1D). Stati commerciali, prezzi e fatturazione dei moduli sono rimandati.
- Specifica «SinfonIA Agricoltura», Fase 2A (base comune): archivio dei documenti dell'azienda anche fuori dalle pratiche, con categoria, date, scadenza, stato di verifica, versioni, visibilità «solo amministratori», «conservare fino al» informativo, archiviazione senza cancellazione, ricerca su titolo, nomi dei file e dati verificati, esportazione CSV, vista unica con i file di pratiche e registri; lettura automatica solo come proposta e verifica di una persona; caricamento da Telegram con conferma; accesso per delega («Archivio documenti»). Le scadenze dei documenti nello scadenzario arrivano con la 2C.
- Specifica «SinfonIA Agricoltura», Fase 2B (base comune): pratiche con gli stati della specifica (bozza, aperta, in verifica, completata, annullata con motivo; «in attesa dell'azienda» calcolato dalle richieste aperte; «esito negativo» resta), priorità con filtro e ordinamento, commenti e note interne (ritirabili, mai modificati, testo mai nel registro attività), anche per delega; comando in chat «annulla pratica X: motivo» con conferma; primi tipi agricoli (Domanda PAC, Bando e contributo, Certificazione BIO/SQNPI) con documenti attesi da confermare con TerreFVG; export CSV con stato e priorità. Nessuno SLA: non ci sono contratti che lo prevedano.
- Specifica «SinfonIA Agricoltura», Fase 2C-1 (base comune): promemoria giornalieri dalle 8:00 ora italiana (prima partivano verso l'una di notte); fascia di silenzio per organizzazione (21:00–8:00 di base, modificabile nelle impostazioni): gli avvisi automatici alle persone nati in quella fascia arrivano alla fine, i webhook e le risposte del bot partono subito; registro degli invii (tipo di avviso, persona, canale, esito; mai il testo né l'identificativo della chat) nella pagina Scadenze per amministratori e operatori, con export CSV; scadenze collegate alla data di scadenza dei documenti dell'archivio («da verificare» finché una persona non verifica il documento, chiuse se archiviato o rifiutato; titolo generico per i documenti riservati) e al «termine di presentazione» delle pratiche (aperta finché la pratica non è inviata, chiusa o annullata); una nuova data riapre la scadenza e fa ripartire i promemoria; controllo giornaliero che recupera i collegamenti mancanti. Restano per la 2C-2: giorni di anticipo scelti dall'organizzazione, canale preferito della persona, escalation, conservazione del registro.
- Specifica «SinfonIA Agricoltura», Fase 2C-2 (base comune): l'organizzazione sceglie i giorni dei promemoria (60, 30, 15, 7, 3, 1 giorni prima; il giorno della scadenza c'è sempre; di base 30, 15, 7, 1) e i solleciti per le scadenze ancora aperte dopo la data (1, 3, 7, 15, 30 giorni dopo; di base 7), ciascuno una volta sola, mai per le scadenze informative né per quelle scadute prima dell'installazione; con «Manda i solleciti anche agli operatori» li ricevono anche gli operatori; ogni persona sceglie nel Profilo dove ricevere gli avvisi automatici (Telegram e WhatsApp, solo Telegram, solo WhatsApp: conta se ha collegato entrambi, altrimenti l'avviso arriva sul canale che ha); il bot, quando registra una scadenza, elenca i giorni scelti; le righe del registro invii più vecchie di `NOTIFICATION_LOG_RETENTION_DAYS` (365) si cancellano ogni ora. I solleciti a reti e CAA restano per la Fase 6A.
- Specifica «SinfonIA Agricoltura», Fase 2D (comunicazioni rete ↔ azienda, §2.7): pagina «Comunicazioni»; amministratori e operatori di una rete scrivono alle aziende aderenti attive (tutte o scelte, con filtri per nome, comune e settore; al massimo 500 per invio), di servizio (arrivano sempre) o informative (non arrivano a chi vi ha rinunciato, rete per rete, dalla pagina Adesioni), anche riservate (in chat solo il titolo); mai modificate, solo ritirate (chi non l'ha aperta non la vede più); un avviso per azienda agli amministratori in chat, con fascia di silenzio, canale preferito e registro invii; la prima apertura in app o «letto CODICE» in chat la segna come letta e la rete vede chi l'ha letta; amministratori e operatori dell'azienda rispondono, e la risposta la legge solo la rete che ha scritto (avvisata in chat senza il testo); nel bot «comunicazioni» elenca quelle da leggere; attività di entrambe le organizzazioni senza il testo. Restano: la CAA (Fase 6A), la lettura dalla Mini App (2E), i gruppi salvati, le richieste di documenti fuori dalle pratiche.
- Specifica «SinfonIA Agricoltura», Fase 2E-1 (accesso da Telegram, §2.2): il menu della chat e l'aiuto mostrano solo ciò che è attivo per l'azienda e permesso alla persona (scadenze, documenti, operatore), più «📣 Comunicazioni» per chi aderisce a una rete e «🔁 Cambia azienda» per chi lavora per più aziende; nella Mini App la schermata «Comunicazioni» (elenco, lettura anche delle riservate, risposta per lo staff) e in «Oggi» il numero di quelle da leggere; avvisi con il minimo indispensabile: il motivo del rifiuto di un documento si legge nella pratica (link), la delega in scadenza dice quante persone la usano e non i loro indirizzi, il documento letto porta il link alla pratica. Resta la 2E-2: Home di azienda e rete, nuovi contatori dei consumi, quote indicative.
- Specifica «SinfonIA Agricoltura», Fase 2E-2 (dashboard e consumi, §2.9 e §2.11): la Home dell'azienda aggiunge archivio (da verificare, in scadenza entro 30 giorni), comunicazioni da leggere, consumi del mese con la quota (amministratori) e funzioni attive; per una rete il riquadro «La rete» con soli dati della rete (aderenti e inviti, richieste tramite delega aperte/scadute/evase, deleghe ricevute, comunicazioni e lettura in 30 giorni, richieste aperte per persona); nuovi contatori: avvisi inviati (uno per invio riuscito), comunicazioni (aziende raggiunte, alla rete), attivazioni di moduli e funzioni; spazio occupato calcolato al momento (pratiche, archivio, registri) nella pagina Consumi e nella console; quote mensili fissate dalla console, con avviso agli amministratori all'80% e al 100% al controllo delle 8:00, una volta per mese, senza mai bloccare. Restano le chiamate a Odoo (Fase 8). Con la 2E-2 la base comune (Fase 2) è completa.
- Specifica «SinfonIA Agricoltura» / PAC Ready, Fase 3A (particelle e appezzamenti, PAC-04 e QD-01): funzione di settore «Terreni» accesa dalla console; particelle catastali (Comune, codice, foglio, particella, subalterno, superficie catastale) e appezzamenti agronomici, superfici in m² interi mostrate in ettari; collegamenti appezzamento-particella con superficie e periodo, un cambio chiude il collegamento e ne apre uno nuovo (storico intatto); archiviazione senza cancellazione; segnalazioni «da verificare» (stessa particella due volte, superficie catastale superata, appezzamento senza particelle, particella in nessun appezzamento) senza blocchi né giudizi di ammissibilità; import da modello CSV o Excel con anteprima, senza doppioni; amministratori e operatori modificano, i membri leggono; ambito «Terreni» nelle deleghe (lettura, o modifica con «aggiornare»). Restano: 3B titoli di conduzione, 3C piano colturale, 3D collegamento con il Quaderno, import dal fascicolo SIAN, mappe.
- Specifica «SinfonIA Agricoltura» / PAC Ready, Fase 3B (titoli di conduzione, PAC-04): per ogni particella i titoli (proprietà, affitto, comodato, usufrutto, enfiteusi, altro) con data di inizio e fine facoltativa (ultimo giorno compreso), quota di comproprietà in percentuale, superficie condotta (non oltre la catastale), concedente e contratto scelto dall'archivio tra i documenti che la persona può vedere (chi non può vederlo legge «documento riservato»); correzione e ritiro senza cancellazione, storico visibile; colonna «Titolo» nell'elenco delle particelle; la fine di un titolo che non è di proprietà diventa una scadenza collegata (riaperta con una nuova data, chiusa se il titolo è ritirato, perde la data o la particella è archiviata; recuperata dal controllo delle 8:00); nuove segnalazioni «da verificare»: particella in un appezzamento senza titolo, titolo finito su una particella ancora in un appezzamento, titoli insieme oltre il 100%. Restano: import dei titoli da file, lettura automatica dei contratti, quadro delle superfici per campagna (3C), Mini App.
- Specifica «SinfonIA Agricoltura» / PAC Ready, Fase 3C (piano colturale, QD-01): sezione «Piano colturale» nella pagina Terreni, per campagna (anno solare); bozza con righe per appezzamento (coltura scritta a mano con suggerimenti, varietà, superficie, semina o trapianto con data, raccolta prevista, note), più righe per appezzamento per cicli o appezzamenti misti; «Approva la versione» copia la bozza nella versione 1, 2, 3… che non si modifica più (trigger nel database e permessi del ruolo applicativo), la bozza resta per la versione successiva, tutte le versioni si aprono in lettura; accanto a ogni appezzamento la coltura dell'anno prima (ultima versione approvata); rifiutati raccolta prima della semina, superficie non valida, appezzamento archiviato o altrui; segnalati senza blocchi colture nello stesso periodo oltre la superficie dell'appezzamento, appezzamento senza particelle, raccolta fuori dall'anno; amministratori e operatori modificano e approvano, i membri leggono, i delegati con «Terreni» leggono e con «aggiornare» modificano la bozza ma non approvano. Restano per la 3D: scelta di appezzamento e coltura nelle registrazioni del Quaderno, controllo coltura-appezzamento-data, quadro delle superfici per campagna, scelta da Telegram.
- Specifica «SinfonIA Agricoltura» / PAC Ready, Fase 3D (quaderno di campagna collegato ai terreni, QD-01, QD-03, QD-04): nelle voci di trattamento, concimazione e raccolta l'appezzamento si sceglie tra quelli dell'azienda (dashboard, Mini App, delega) e la voce ne conserva il nome di quel giorno; la coltura si sceglie tra quelle del piano colturale dell'anno della voce (ultima versione approvata, altrimenti la bozza), con «Altro» per scriverli a mano; senza «Terreni» resta il testo libero; rifiutati appezzamenti di altre aziende o archiviati prima della data della voce; nuove segnalazioni «da verificare» (solo per chi legge tutto il quaderno, e per delega solo se la delega lo comprende): coltura che il piano non ha su quell'appezzamento in quella data, superficie oltre l'appezzamento, appezzamento archiviato; le voci scritte prima hanno l'appezzamento con lo stesso nome proposto e una persona lo conferma (rettifica con motivo «Abbinamento all'appezzamento», testo di prima nello storico); «Quadro delle superfici» per campagna nel piano colturale (per coltura, terreni condotti, appezzamenti, piano). Nessuna migrazione. Con la 3D la Fase 3 è completa. Restano: catalogo dei prodotti fitosanitari e controlli su dosi ed etichette (Fase 4, QD-02), mappe, import dal fascicolo SIAN.
- Specifica «SinfonIA Agricoltura» / PAC Ready + Quaderno Digitale, Fase 4A-1 (catalogo dei prodotti, QD-02): catalogo della piattaforma nella console («Catalogo prodotti»: prodotti fitosanitari, concimi e altri, con numero di registrazione, titolare, formulazione, sostanze attive, tipo e fonte; inserimento a mano o import da modello CSV/Excel con anteprima, lo stesso numero di registrazione aggiorna e non duplica); tutto entra «non verificato», solo la piattaforma segna «verificato» (con chi e quando), ogni modifica dei dati o nuova etichetta lo riporta a «non verificato»; versioni dell'etichetta (valida dal, fonte, note) mai modificate (trigger e permessi del ruolo applicativo); pagina «Prodotti» dell'azienda (dal quaderno) con i prodotti verificati del catalogo e quelli aggiunti dall'azienda, sempre «non verificati» e visibili solo a lei; nel trattamento e nella concimazione il prodotto si sceglie dal catalogo cercando per nome, numero o sostanza (dashboard, Mini App, delega che comprende il quaderno), la voce conserva nome e numero di registrazione di quel giorno; segnalazioni «da verificare»: prodotto scritto a mano, prodotto non verificato. Nessuna deduzione di colture autorizzate, dosi o intervalli di sicurezza. Restano: attrezzature e operatori (4A-2), blocco della voce in bozza (4B), controlli sui valori (4D), lettura della foto dell'etichetta (4E), import dalla fonte ufficiale quando sarà scelta.
- Specifica «SinfonIA Agricoltura» / PAC Ready + Quaderno Digitale, Fase 4A-2 (attrezzature e operatori, QD-02): pagina «Attrezzature e operatori» (dal quaderno); attrezzature con nome, tipo (irroratrice o atomizzatore, trattrice, spandiconcime, altro), targa o matricola e scadenza del controllo funzionale, che diventa una scadenza collegata (riaperta con una nuova data, chiusa se l'attrezzatura è archiviata o perde la data, recuperata dal controllo delle 8:00); operatori con nome, persona dell'azienda facoltativa e patentino scelto tra le voci «Patentino prodotti fitosanitari» del registro «Abilitazioni e patentini», con lo stato (valido fino al…, scaduto, nessuno); nel trattamento operatore e nuovo campo «Attrezzatura» si scelgono da elenco (dashboard, Mini App, delega che comprende il quaderno), con «Altro» a mano, e la voce conserva i nomi di quel giorno; nuove segnalazioni «da verificare»: operatore scritto a mano, operatore senza patentino o con il patentino scaduto alla data del trattamento, attrezzatura con il controllo funzionale scaduto a quella data. Con la 4A-2 la 4A è completa. Restano: revisione delle voci e blocco in bozza (4B), registri nuovi (4C), controlli sui valori (4D), procedure guidate (4E).
- Specifica «SinfonIA Agricoltura» / PAC Ready + Quaderno Digitale, Fase 4B (revisione del quaderno, QD-09): trattamenti, concimazioni e raccolte hanno uno stato: bozza («Salva come bozza», o rimandata indietro dal revisore con il motivo), incompleta (prodotto non scelto dal catalogo, quantità senza unità o unità senza quantità: non va in revisione finché non è completata), in revisione, approvata (da chi e quando, con una nota facoltativa), rettificata (una rettifica di una voce approvata torna in revisione); nessuna voce diventa «verificata» da sola. Le voci già presenti entrano in revisione o incomplete. Revisionano gli amministratori, gli operatori a cui un amministratore dà il permesso (pagina Persone, colonna «Quaderno») e chi ha una delega con l'operazione «approvare»; l'autore può approvare le proprie voci. Approvazioni e rinvii restano nello storico della voce e nel registro attività. Chiusura del registro fino a un giorno, solo se tutte le voci fino ad allora sono approvate o annullate: le voci di quel periodo non si inseriscono, rettificano, annullano o revisionano più; riapertura solo da un amministratore, con il motivo. Gli export del quaderno hanno le colonne Stato, Approvata da, Approvata il, il titolo «estratto di SinfonIA, non registro ufficiale convalidato», e sono registrati con l'impronta SHA-256: nella pagina si vede l'elenco e si può verificare se un file corrisponde a un export. Nella Mini App lo stato si vede, la revisione si fa dalla dashboard. Restano: registri nuovi (4C), controlli sui valori (4D), procedure guidate (4E).
- Specifica «SinfonIA Agricoltura» / PAC Ready + Quaderno Digitale, Fase 4C (registri nuovi del quaderno, QD-04, QD-05, QD-06, QD-08): nuovi tipi di voce nel Quaderno di campagna, con appezzamento, revisione e chiusure della 4B, storico, export registrati, Mini App e deleghe: «Semina o trapianto» (coltura, varietà, semina o trapianto, quantità in kg, kg/ha, piantine o piantine/ha, superficie, lotto della semente, operatore e attrezzatura dagli elenchi), «Lavorazione» (tipo: aratura, erpicatura, fresatura, rullatura, sfalcio, trinciatura, potatura, diserbo meccanico, altro; coltura facoltativa, ore, operatore, attrezzatura), «Irrigazione» (metodo, durata, volume in m³ misurato o stimato, fonte dell'acqua, contatore) e «Osservazione in campo» (tipo, cosa si è osservato, intensità, pioggia e temperature con la fonte: osservato in azienda o stimato da servizio meteo; nessuna diagnosi automatica). Concimazioni con tipologia (minerale, organico, organo-minerale, ammendante, correttivo, effluente o digestato) e titolo o composizione, senza calcoli sui nitrati; raccolte con il lotto del prodotto. Restano «incomplete» un volume d'acqua senza «misurato» o «stimato» e il meteo senza la fonte. I tipi nuovi entrano nei controlli sul piano colturale, negli abbinamenti agli appezzamenti e nel riepilogo; la scheda AGR-02 rimanda al quaderno per concimazioni e irrigazioni (restano da fare calendari e avvisi su nitrati e acqua). Nessuna migrazione. Restano: magazzino con Odoo, meteo da un servizio esterno, controlli sui valori (4D), procedure guidate (4E).
- Specifica «SinfonIA Agricoltura» / PAC Ready + Quaderno Digitale, Fase 4D (controlli sui valori del quaderno, QD-03, QD-05, QD-06, regola 9): controlli a regole fisse, senza dosi, intervalli di sicurezza o limiti sui nitrati (il catalogo non li contiene). Non si salvano una voce con la data dopo oggi (ora di Roma, anche in bozza; nel modulo della dashboard e della Mini App la data non va oltre oggi) e un'osservazione con la temperatura minima più alta della massima. Restano «incomplete» una quantità per ettaro (kg/ha, l/ha, piantine/ha) senza superficie in trattamenti, concimazioni e semine, e un'irrigazione senza volume né durata. Nuove segnalazioni «da verificare» (non bloccano): voce registrata più di 30 giorni dopo la sua data (soglia scelta da SinfonIA, non verificata su una fonte ufficiale: è un'informazione, non un obbligo), possibile doppione (stesso tipo, data, appezzamento, coltura, prodotto o lavorazione e quantità), raccolta prima della semina della stessa coltura sullo stesso appezzamento nello stesso anno, trattamento in quintali o tonnellate. Le voci già presenti cambiano stato solo quando si salvano o si rettificano. Nessuna migrazione. Resta: procedure guidate (4E).
- Specifica «SinfonIA Agricoltura» / PAC Ready + Quaderno Digitale, Fase 4E-1 (quaderno in chat passo per passo, QD-10, WF-B): nel menu della chat «🌾 Quaderno» per chi può scrivere nel quaderno (attivo nella Mini App), e i comandi «nuovo trattamento», «concimazione», «irrigazione», «lavorazione», «raccolta», «semina», «osservazione». La chat chiede il tipo, l'appezzamento (pulsanti con gli appezzamenti o «Altro» da scrivere), la coltura (pulsanti dal piano colturale dell'appezzamento, o scritta), il giorno («Oggi», «Ieri» o gg/mm/aaaa, mai dopo oggi), poi i campi del tipo, ognuno facoltativo con «Salta»: il prodotto si cerca nel catalogo e si sceglie tra al massimo 5 (altrimenti resta scritto a mano e la voce sarà incompleta), la quantità si scrive con l'unità («2,5 l/ha») e se l'unità manca la chiede, la superficie anche con «Tutto l'appezzamento», operatore e attrezzatura dagli elenchi dell'azienda. Riepilogo con «Conferma e invia in revisione», «Salva come bozza», «Annulla». Si salva con lo stesso servizio di dashboard e Mini App (stessi controlli, permessi, revisione 4B e controlli 4D); la risposta dice lo stato e offre la Mini App per le foto; lo storico della voce dice «chat Telegram». Nessun valore dedotto; una conferma doppia registra una sola volta; la voce in corso resta anche dopo un riavvio e scade dopo 30 minuti senza risposte; un altro comando la chiude e lo dice. Migrazione: colonna pending_entry in conversation_state e canali della chat ammessi nello storico. Resta: proposta di bozza da testo libero o foto dell'etichetta con l'intelligenza artificiale (4E-2), con un piano a parte.
- Specifica «SinfonIA Agricoltura» / PAC Ready + Quaderno Digitale, Fase 4E-2 (proposta dell'intelligenza artificiale per il quaderno in chat, QD-10, WF-B): con l'IA attiva sul server e «Assistente IA nella chat» attivo per l'azienda, alla prima domanda di una voce c'è «✍️ Descrivi in una frase»: l'IA (Mistral) restituisce solo i pezzi della frase con la loro affidabilità, e SinfonIA li abbina con regole fisse (appezzamenti, operatori e attrezzature solo se il nome corrisponde a uno solo; prodotto solo se trovato una volta nel catalogo, per numero di registrazione o nome; giorno mai dopo oggi; quantità solo con un'unità del tipo, nei limiti del campo); sotto 0,7 di affidabilità un valore non è proposto e la chat lo chiede. Una foto mandata durante un trattamento o una concimazione è letta sul server con l'OCR come etichetta del prodotto (all'IA va solo il testo, mai l'immagine; solo nome e numero di registrazione, mai le dosi, che sono limiti e non quanto usato) e viene allegata alla voce salvata. Il riepilogo dice per ogni campo «🤖 dalla frase» o «🤖 dall'etichetta» con affidabilità alta o media, e «✏️ Correggi un campo» cambia qualsiasi campo; si conferma sempre a mano e la voce va in revisione come le altre. Fail-closed: errore, tempo scaduto (15 s), risposta non valida, testo che prova a dare ordini all'IA o OCR poco leggibile non danno proposte e la chat prosegue passo per passo. Codici fiscali, IBAN, email e telefoni sono mascherati prima dell'invio; ogni chiamata è tracciata e conteggiata nei consumi (chiamate IA, token, pagine OCR). Ogni proposta resta in field_book_proposal (fonte, modello, affidabilità OCR, impronta SHA-256 del testo, per campo valore, affidabilità e se è stato tenuto; esito salvata, bozza o annullata), mai modificabile. Migrazione: tabella field_book_proposal. Fuori: note vocali, proposte nella dashboard e nella Mini App, lettura dell'immagine con un modello visivo.

**Manca**: verifica dei contenuti dei registri con TerreFVG (voce 4), misura dell'OCR sui documenti agricoli reali (36), configurazione reale del pilota e collegamento delle persone (37–39), connettore al gestionale (29, bloccato da H8).

### Artigianato (Confartigianato) — a metà

**Fatto**

- Modulo `artisan`: pratica «Artigiana» (avvio o variazione d'impresa, abilitazione o patentino, formazione obbligatoria, bando o contributo, rifiuti e ambiente, altro) con termine di presentazione; stessi sotto-stati dell'agricoltura; documenti attesi documento del titolare, visura, DURC (con scadenza).
- Funzioni di settore pronte, condivise con l'agricoltura: Documento di valutazione dei rischi, Formazione e sicurezza, Abilitazioni e patentini (anche impianti e F-gas).

| Funzione | Stato |
|---|---|
| Documento di valutazione dei rischi | ✅ |
| Formazione e sicurezza | ✅ |
| Abilitazioni e patentini | ✅ |
| Bandi e contributi | ❌ in preparazione (voce 1) |
| Avvio e variazioni d'impresa (SCIA, albo delle imprese artigiane, pratiche camerali) | ❌ in preparazione (voce 1) |
| Rifiuti: registri e MUD (carico e scarico, formulari, RENTRI) | ❌ in preparazione (voce 1) |

**Manca**: le 3 funzioni proprie (1), un'organizzazione di prova artigiana con dati dimostrativi (3), WhatsApp come canale principale (8, bloccato da Meta e costi).

### Musica (cooperative musicali) — solo pratiche

**Fatto**

- Modulo `music`, il settore da cui SinfonIA è partito: pratica «Musicale» (data e luogo dell'evento, sotto-stati «Contratto da firmare» e «In attesa del pagamento», documenti attesi contratto di scrittura e certificato di agibilità) e pratica «Artista» (nome d'arte, documento d'identità).

**Manca**: le funzioni di settore, oggi nessuna nemmeno «in preparazione» (2); un'organizzazione di prova musicale con dati dimostrativi (3); i connettori INPS ex-ENPALS, SIAE e fatturazione SDI (30, bloccati da accordi e accessi agli enti).

---

## 1. Funzioni di settore

Fatti nel frattempo e tolti dall'elenco: le 5 funzioni agricole già «in preparazione», il promemoria alla persona indicata nella voce, i registri con delega, quantità e unità in un solo campo nel PDF.

1. **Artigianato — le 3 funzioni ancora «in preparazione»**: bandi e contributi (bandi segnalati alle imprese e raccolta delle adesioni), avvio e variazioni d'impresa (SCIA, albo delle imprese artigiane, pratiche camerali), rifiuti (registro di carico e scarico, formulari, RENTRI, MUD annuale). Contenuti da raccogliere con Confartigianato. (2–3 gg ciascuna)
2. **Musica — definire le funzioni di settore** con una cooperativa: per esempio calendario degli eventi, agibilità INPS ex-ENPALS per evento, borderò e programmi SIAE, contratti e compensi per artista. Poi costruirle come registri, come per gli altri settori. (da stimare dopo la definizione)
3. **Organizzazioni di prova** artigiana e musicale su staging, con dati dimostrativi come TerreFVG (prova).
4. **Agricoltura — verifica dei contenuti** dei 7 registri con TerreFVG (campi, scelte, scadenze), con le correzioni che ne escono.

## 2. Canali per documenti e messaggi

5. **Caricamento via email** su `documenti@synfonia.it` (alias già creato, consegna nella casella di `noreply`): solo mittenti registrati che superano SPF/DKIM, cartella «Da smistare» nella dashboard dell'organizzazione, assegnazione a pratica o voce, email originale cancellata dopo l'importazione. Serve l'indirizzo IMAP di Register.it. (3–4 gg)
6. **Link o QR di caricamento** a scadenza, per una sola pratica o voce, per persone esterne. (2 gg)
7. **C2 Messaggi vocali** trascritti (chiave Mistral ora disponibile; oggi il bot risponde che non li gestisce). (2–3 gg)
8. **C3 WhatsApp** attivo: configurazione Meta, modelli approvati con pulsanti, prova con numero reale. *Bloccato da* H4, verifica Meta Business, costi. (2–3 gg)
9. **C4 Storico dei messaggi** e chat dal vivo operatore–socio, risposta dalla dashboard a «parla con un operatore». *Bloccato da* H5, consulenza (G1). (6–8 gg)
10. Collegare e scollegare Telegram/WhatsApp dal profilo: verificare cosa manca rispetto ai link personali esistenti (FE10, P15).

## 3. Pratiche e dashboard

11. «Assegnata a» nel dettaglio e nell'elenco delle pratiche (oggi solo in bacheca).
12. PDF di riepilogo di una singola pratica.
13. Decidere se amministratori e operatori possono caricare documenti nelle pratiche dei soci (oggi `attachment.create` è solo sulle proprie pratiche, per ogni ruolo).
14. Prova manuale con un lettore di schermo (NVDA o VoiceOver); capire perché nella CI il service worker dell'app installabile non risulta registrato (`web/e2e/installable.spec.ts`).

## 4. Sicurezza e accessi

15. Secondo fattore per la console di piattaforma (app di autenticazione o passkey, G2). (2–3 gg)
16. **FE10/A7** Accesso eccezionale dell'amministratore tecnico (richiesta motivata, approvazione, durata, chiusura). *Bloccato da* D9.
17. Recupero degli account con email segnaposto e fusione di account. *Bloccato da* D8. (2–3 gg)
18. Rilevamento di anomalie di sicurezza (accessi sospetti, picchi).

## 5. Dati e privacy

19. **MF10/MF13** Conservazione e cancellazione dei dati; disattivazione e cancellazione delle organizzazioni dalla console. *Bloccato da* D10 e consulenza legale.
20. Regole di cancellazione delle pratiche R1–R13 e pulizia dei file orfani. *Bloccato da* D6b / C3. (2–3 gg)
21. Consulenza legale e privacy: ruolo della piattaforma e contratto con le organizzazioni, sub-responsabili (ora anche Aruba e Mistral), informative, registro dei trattamenti, valutazione d'impatto, statistiche e deleghe.
22. DMARC da `p=none` a `p=quarantine` dopo 2–4 settimane di report puliti (report su `admin@synfonia.it`).

## 6. Infrastruttura

23. **Backup fuori dal server**: oggi le copie notturne restano sul VPS.
24. Prova di ripristino di un backup sul VPS (database e allegati).
25. **Script di installazione nel repository** (archivio di `main`, build, backup cifrato, migrazione come owner, cambio versione con `app.prev`, controlli), oggi tenuto fuori dal progetto.
26. **C5** Monitoraggio: disponibilità, avvisi se il servizio cade, metriche (OpenTelemetry, Fase 5). (4–6 gg)
27. Ambiente di produzione separato da staging quando si parte con dati reali (hosting F4, database con ruoli separati, segreti, backup, rilascio).
28. Rimozione dei dati dimostrativi (note «Dato dimostrativo», pratiche con `demo: true`) da TerreFVG (prova) quando non servono più.

## 7. Integrazioni

29. **D3 / Fase 4A** Primo connettore gestionale (es. Odoo multi-azienda per le reti). *Bloccato da* H8: gestionale usato da TerreFVG. (6–10 gg)
30. **Fase 4B** Connettori PA e di categoria (INPS ex-ENPALS, SIAE, fatturazione SDI). *Bloccato da* accordi e accessi agli enti.

## 8. Modello commerciale e funzioni avanzate

31. **D1** Abbonamenti e fatturazione elettronica alle organizzazioni; pagamenti; tariffe `USAGE_RATES`. *Bloccato da* H2, H3, consulenza (G5). (8–10 gg)
32. **D2** Comunicazioni massive e segmentate. *Bloccato da* H4, H5, consulenza (G4). (5–6 gg)
33. **D4** Catalogo dei moduli e dei modelli IA per settore.
34. Etichette automatiche sul comportamento dei soci (profilazione, G2) e lettura automatica dei documenti d'identità (G3). *Bloccati da* consulenza.

## 9. Verifiche e pilota TerreFVG

35. Prova completa sul bot reale con `docs/PROVA_BOT_REALE.md`, compresi scadenzario e promemoria.
36. Misura dell'accuratezza della lettura sui circa 40 documenti reali del protocollo (`docs/PROTOCOLLO_PROVA_OCR.md`), soprattutto agricoli.
37. Configurazione reale del pilota dalla console: rete TerreFVG, un'organizzazione «Azienda» per ogni impresa, adesioni confermate, primi amministratori invitati.
38. Collegamento a Telegram di soci e operatori; breve formazione su chat, Mini App e dashboard.
39. Avvio con 2–3 aziende, raccolta dei riscontri, correzioni, poi estensione a tutte le aderenti.

---

## 10. Ordine consigliato

1. Lavori senza blocchi utili al pilota: funzioni artigiane (1) e organizzazioni di prova (3), caricamento via email (5) e link (6), messaggi vocali (7), backup fuori dal server e prova di ripristino (23–24), script di installazione (25).
2. Rifiniture brevi: 11, 12, 13 (dopo la decisione), 14.
3. Pilota (35–39) con la verifica dei registri agricoli (4); in parallelo la definizione delle funzioni musicali con una cooperativa (2).
4. Decisioni da prendere per sbloccare: consulenza legale (19, 21), produzione (27), WhatsApp (8), gestionale (29).
5. Dopo il pilota: secondo fattore (15), monitoraggio (26), ondata C e D secondo gli sblocchi.
