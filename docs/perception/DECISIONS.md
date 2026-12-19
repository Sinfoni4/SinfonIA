# SPE — Registro delle decisioni (ADR brevi)

Formato: contesto, decisione, alternative scartate, conseguenze. Stato: **Proposta** finché il titolare non approva; poi **Approvata** con la data. Il 19/12/2026 il titolare ha approvato ADR-001…ADR-012 con le scelte consigliate.

---

## ADR-001 · Collocazione: modulo TypeScript nel monorepo + servizio Python opzionale
- **Stato**: Approvata (19/12/2026)
- **Contesto**: tutto ciò che SPE riusa (OCR, lettore delle accise, trascrizione, outbox, storage, audit, permessi e deleghe) è TypeScript nel monorepo. Staging gira su un VPS senza GPU con un solo processo applicativo e una sola istanza del bot.
- **Decisione**: il cuore di SPE è il modulo `src/ai/perception/` dentro SinfonIA. I modelli da eseguire in locale (modalità `self_hosted`) vivono in un servizio Python separato e **opzionale** (`services/perception-models/`, FastAPI), chiamato via HTTP interno tramite un adapter `sidecar`. SPE funziona per intero senza il servizio Python, in modalità `local_only` o `cloud_eu`.
- **Tempi**: il servizio Python non si costruisce né si installa prima di F9, salvo approvazione esplicita; ogni sua libreria e ogni modello passano da `LICENSES.md`.
- **Alternative scartate**: servizio SPE separato da subito (duplica autenticazione, deleghe, audit e storage; più installazioni da gestire); tutto in Node (alcuni modelli locali per ASR, VLM e rilevamento non hanno porting maturi).
- **Conseguenze**: nessun nuovo processo su staging nelle fasi F1–F8; il contratto HTTP v1 (ADR-006) permette in futuro di estrarre SPE senza cambiare i client.

## ADR-002 · Confini del modulo e test architetturale
- **Stato**: Approvata (19/12/2026)
- **Decisione**: `src/ai/perception/**` può importare solo infrastruttura comune (`src/config`, `src/data`, `src/shared`, `src/ai/ocr`, `src/ai/speech`, `src/ai/providers`, `src/ai/security`, outbox, usage, audit). **Vietato** importare da moduli di dominio (`src/core/excise`, `src/core/field-book`, `src/core/food-safety`, `src/modules/*`…). I moduli di dominio registrano in SPE schemi, layout, controlli di dominio, profili di contesto e consumatori dell'handoff tramite un registro di plugin.
- **Applicazione**: un test Vitest che legge gli `import` dei file di `src/ai/perception/**` e fallisce se puntano a un modulo di dominio, più la regola `no-restricted-imports` di ESLint (già inclusa in ESLint). **Nessuna nuova dipendenza** (niente dependency-cruiser).
- **Conseguenze**: i controlli `checkInvoice` restano in `src/core/excise/` e si registrano come controlli di dominio dello schema `artigianato.fuel_invoice.v1`.

## ADR-003 · Normalizzatori comuni
- **Stato**: Approvata (19/12/2026)
- **Contesto**: `parseAmount`, `isoDay`, `cleanLine` (parser delle accise), `normalizePlate` (motore delle accise) e `normalizeVat` (fornitori delle accise) sono puri e testati. `src/ai/normalization/` esiste, ma serve a un'altra cosa (stati delle pratiche).
- **Decisione**: si spostano in `src/ai/perception/shared/normalize/` **senza cambiare comportamento**. Il modulo accise li importa da lì e i test esistenti restano identici e verdi; si aggiungono test diretti sul nuovo percorso. `isoDay` diventa esportato.
- **Conseguenze**: un'unica implementazione per importi, date, targhe e partite IVA, estesa in F5 per l'italiano parlato.

## ADR-004 · Coda dei job: l'outbox esistente con un dispatcher dedicato
- **Stato**: Approvata (19/12/2026)
- **Contesto**: l'outbox ha claim con `FOR UPDATE SKIP LOCKED`, lease, backoff esponenziale con jitter, tentativi massimi, dead letter, target già consegnati saltati al ritentativo e filtri `only`/`except` per dispatcher. La lettura lenta dei documenti ha già **un dispatcher suo** (`ocrDispatcher`, lotto da 2), così le notifiche in chat non aspettano.
- **Decisione**: i job di SPE (`perception.job.process`) girano su un **dispatcher dedicato** come l'OCR, con lotto piccolo e tentativi configurabili; l'handoff (`perception.draft.approved`) e l'ack (`perception.handoff.ack`) passano dal dispatcher principale. Nessuna nuova infrastruttura (niente Redis, niente BullMQ).
- **Da misurare in F1**: tempi di claim con migliaia di messaggi in attesa; se non reggono, una nuova ADR.
- **Conseguenze**: idempotenza per `contentHash` + `Idempotency-Key` sul job, e per target sull'handoff.

## ADR-005 · Schemi, layout e checklist come JSON validato con Zod
- **Stato**: Approvata (19/12/2026)
- **Contesto**: il prompt propone file YAML (`savo.v1.yaml`). Il progetto non ha una libreria YAML.
- **Decisione**: file **JSON** versionati (`layouts/fuel_invoice/savo.v1.json`, `schemas/<dominio>/<nome>.v1.json`), validati all'avvio con schemi Zod; le regex sono stringhe con i flag a parte. Nessuna nuova dipendenza.
- **Alternativa**: YAML con la libreria `yaml` (ISC), più leggibile per chi scrive i layout. Si può approvare più avanti senza cambiare il motore.
- **Conseguenze**: aggiungere un fornitore significa aggiungere un file JSON e i suoi test.

## ADR-006 · API HTTP versionata `/v1/perception/*`
- **Stato**: Approvata (19/12/2026)
- **Contesto**: oggi nessuna rotta di SinfonIA ha un prefisso di versione (`/excise/...`, `/voice/transcriptions`, `/grants`…).
- **Decisione**: SPE è il primo gruppo versionato (`/v1/perception/...`), perché è pensato per poter diventare un servizio autonomo; autenticazione, permessi (`config.permission`), deleghe e risposte `ok`/`fail` sono quelli esistenti. Le rotte esistenti non cambiano. In F1 le rotte sono registrate ma **spente** (flag server).
- **Conseguenze**: anche la facade in-process (`PerceptionService`) usa gli stessi tipi Zod del contratto HTTP.

## ADR-007 · Interruttori su due livelli, per tipo di elaborazione
- **Stato**: Approvata (19/12/2026)
- **Contesto**: oggi l'OCR cloud delle accise si accende con `EXCISE_CLOUD_OCR` (server) e `excise_settings.cloudOcr` (impresa); la trascrizione con `VOICE_TRANSCRIPTION` (server) e la funzione `ai_chat` dell'organizzazione.
- **Decisione**: interruttori per tipo (`ocr`, `asr`, `llm`, `vlm`) su server (variabili `PERCEPTION_CLOUD_*`) e organizzazione (tabella di impostazioni di SPE). Durante la migrazione **le variabili esistenti continuano a valere**: per le fatture del gasolio OCR cloud = `EXCISE_CLOUD_OCR` e `cloudOcr` dell'impresa; per la voce = `VOICE_TRANSCRIPTION` e `ai_chat`. Nessuna impresa vede cambiare il comportamento.
- **Conseguenze**: ogni bozza registra in `ReadTrace.reason` perché è stato scelto un percorso (per esempio `cloud_ocr_disabled_org`).

## ADR-008 · Modalità su staging: `local_only`
- **Stato**: Approvata (19/12/2026)
- **Decisione**: finché l'accordo sul trattamento dei dati con Mistral non è attivo, staging resta in `local_only`: testo dei PDF, Tesseract, regole e controlli; nessun ASR, LLM o VLM cloud per SPE. Il servizio Python non si installa sul VPS di staging (CPU, una sola istanza del bot) senza una decisione a parte.
- **Conseguenze**: ogni fase deve funzionare e passare i test in `local_only`; le funzioni cloud sono dietro flag spenti.

## ADR-009 · Politica di revisione e accettazione automatica
- **Stato**: Approvata (19/12/2026)
- **Decisione**: `review_policy` per schema. `on_issues` consente l'accettazione automatica **solo** con fonte deterministica (XML, o testo nativo del PDF con un layout noto), nessun controllo bloccante aperto e schema che lo permette. È l'attuale `VALIDATED` delle fatture del gasolio, reso esplicito e tracciato (stato `auto_approved` con audit). Tutto il resto (OCR, voce, foto, scene, ripiego LLM) è `always`.
- **Deciso il 19/12/2026 (scelta consigliata)**: per le fatture lette con **Mistral OCR** e un layout noto si mantiene la validazione automatica senza bloccanti, dietro un'impostazione esplicita; quelle lette con **Tesseract** vanno sempre in revisione. Contesto: oggi una fattura senza bloccanti viene validata da sola **qualunque sia il percorso di lettura**, anche Mistral OCR o Tesseract (`excise-invoices.service.ts`, `clean ? VALIDATED`). Con la regola sopra le fatture lette con OCR andrebbero in revisione. Il cambio per Tesseract entra solo al passaggio a SPE (F3, dietro flag); fino ad allora il lettore attuale resta com'è e il confronto in ombra lo replica.

## ADR-010 · Metering sul servizio di uso esistente
- **Stato**: Approvata (19/12/2026)
- **Decisione**: si riusano `recordUsage`, `UsageKind` e `USAGE_RATES`. `OCR_PAGES` e `AUDIO_SECONDS` esistono già; si aggiungono i tipi che mancano (per esempio `VLM_CALL`) con una migrazione dell'enum, più il provider e lo schema nel dettaglio. Le pagine di Mistral OCR delle accise, che oggi non vengono conteggiate, si contano dall'adapter in F2.
- **Conseguenze**: limiti per job, utente e organizzazione letti dalla configurazione; report dei costi per organizzazione e schema.

## ADR-011 · Media e conservazione
- **Stato**: Approvata (19/12/2026)
- **Decisione**: i media dei job si salvano con lo `StorageService` esistente (percorsi per tenant, `local` o `s3`); i testi e le evidenze nel database con `orgId` su ogni riga. La conservazione si decide per schema e organizzazione, con una tabella di politiche e un job di pulizia (anche dopo errori). Valori predefiniti proposti: audio e foto di scene 30 giorni; documenti fiscali secondo la legge (domanda aperta). L'audio della dettatura di oggi non si salva mai: SPE mantiene questa regola salvo una scelta diversa per schema.
- **Conseguenze**: i PDF delle fatture continuano ad andare anche nell'archivio documenti dell'impresa, come oggi.

## ADR-012 · Testo e OCR sempre per pagina
- **Stato**: Approvata (19/12/2026)
- **Contesto**: con Tesseract il lettore delle accise riceve un solo blocco di testo e il riferimento alla pagina di ogni riga si perde.
- **Decisione**: `DocumentTextExtractor` restituisce anche `pageTexts` per l'OCR dei PDF (oggi c'è solo per il testo nativo); il campo `text` unito resta identico per chi lo usa già. Il lettore delle accise passa le pagine vere.
- **Conseguenze**: con Tesseract la pagina di ogni riga diventa corretta. È l'unico cambio visibile nelle accise previsto in F1: più pagine invece di una, a parità di righe lette, verificato dal test di regressione.
