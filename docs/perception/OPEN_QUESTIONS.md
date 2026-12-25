# SPE — Domande aperte e assunzioni

Le domande non bloccano F0–F2: dove serve si procede con un'**ASSUNZIONE** marcata, da rivedere alla risposta. Le domande 13–18 sono state **decise il 19/12/2026** con le scelte consigliate (colonna «Assunzione in uso» = decisione).

| # | Domanda | Blocca | Assunzione in uso |
|---|---------|--------|-------------------|
| 1 | XML FatturaPA disponibile da Argo o dai fornitori? Libreria approvata: `saxes` (23/12/2026); servono gli XML veri. | F4 (percorso XML) | Interfaccia e test con XML **sintetico** marcato come tale; flag spento |
| 2 | Data dell'accordo sul trattamento dei dati con Mistral (OCR, LLM, trascrizione, visione)? | `cloud_eu` su staging | Staging in `local_only` (ADR-008) |
| 3 | Altri fornitori di gasolio degli associati, con fatture anonimizzate? | Nuovi layout in F2–F4 | Solo SAVO + ripiego |
| 4 | Foglio Excel attuale dell'ufficio (colonne e formule)? | Nessuna fase di SPE (export del modulo accise) | — |
| 5 | Tracciato record ADM e golden test (ART-A6)? | Fuori da SPE; può aggiungere campi allo schema | Schema `fuel_invoice.v1` = campi di oggi |
| 6 | Regole ADM su arrotondamenti e IVA (sempre 22% o aliquote miste)? | Parametri dei controlli | Aliquote ammesse configurabili, di base 22% come oggi |
| 7 | Conservazione di PDF, testo delle righe, foto e audio? | Politica di conservazione (ADR-011) | Audio non salvato (come oggi); foto di scene 30 giorni; documenti fiscali senza cancellazione finché non si decide |
| 8 | Ripiego con modello generativo per layout sconosciuti: accettabile per privacy e costi? | F4 (ripiego LLM) | Costruito dietro flag spento; senza ripiego la bozza resta da compilare a mano |
| 9 | Priorità dei canali email e chat per le fatture rispetto all'XML? | Ordine di F8 | Email dopo l'XML |
| 10 | **Decisa 24/12/2026** (F6, 4a): open data del Ministero della Salute, licenza IODL 2.0, caricati da un amministratore della piattaforma con anteprima. Numero di sei cifre con gli zeri davanti, verificato sul file del 21/12/2026 (F6b) · Catalogo ufficiale dei prodotti fitosanitari: fonte, aggiornamento, formato reale del numero di registrazione | F6 (`agriculture.product_label.v1`) | Catalogo d'esempio marcato come tale |
| 11 | Checklist di scena da validare con gli uffici sicurezza (ConfArtigianato, TerreFVG) | F7 | Nessuna scena in produzione prima della validazione |
| 12 | Budget e tenant per la modalità `self_hosted` (GPU)? | F9 | Nessun servizio Python installato |
| 13 | **Decisa 19/12/2026** · Una fattura letta con OCR (Mistral o Tesseract) e senza bloccanti oggi viene validata da sola. Si tiene così, solo per Mistral con layout noto, o va sempre in revisione? | F3 (politica di revisione delle accise) | Mistral OCR con layout noto e senza bloccanti: validazione automatica dietro impostazione esplicita; Tesseract: sempre in revisione, dal passaggio a SPE in F3 (ADR-009) |
| 14 | **Decisa 19/12/2026** · Va bene il prefisso `/v1/perception` (primo gruppo di rotte versionato del progetto)? | F1 | Sì (ADR-006) |
| 15 | **Decisa 19/12/2026** · Layout e schemi in JSON (nessuna dipendenza) o YAML (libreria `yaml`)? | F2 | JSON (ADR-005) |
| 16 | **Decisa 19/12/2026** · Quale operazione di delega serve per vedere, correggere e approvare le bozze di un'impresa (`READ` / `CREATE` / `APPROVE` del modulo che le consuma)? | F3 | Le stesse operazioni del modulo consumatore (per le fatture: quelle del rimborso accise) |
| 17 | **Decisa 19/12/2026** · Il limite di trascrizioni (30 all'ora per persona) oggi vive in memoria: con più processi andrebbe nel database. Serve già? | F5 | No: staging ha un solo processo |
| 18 | **Decisa 19/12/2026** · Le foto HEIC degli iPhone si convertono nel browser (nessuna libreria) o sul server (libreria LGPL)? | F6 | Nel browser |
