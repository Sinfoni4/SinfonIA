# SPE — Architettura (proposta F0, 19/12/2026)

SinfonIA Perception Engine: un motore unico che riceve documenti, foto, vocali o combinazioni e restituisce **bozze verificabili con evidenze**, secondo lo schema del modulo che le usa. Principio: **l'AI propone, le regole decidono, l'utente conferma**. Le decisioni sono in [DECISIONS.md](DECISIONS.md), i componenti da riusare in [INTEGRATION.md](INTEGRATION.md).

## 1. Collocazione e confini
- Modulo TypeScript `src/ai/perception/` nel monorepo (ADR-001), con confini rigidi (ADR-002): SPE non importa dai moduli di dominio; sono i moduli a registrare in SPE schemi, layout, controlli, profili e consumatori.
- Servizio Python opzionale `services/perception-models/` solo per la modalità `self_hosted`, non prima di F9.

```text
src/ai/perception/
  api/              rotte /v1/perception/* + PerceptionService (facade in-process)
  intake/           magic byte (detectFileKind), SHA-256, limiti, idempotenza, quality gate
  router/           scelta del percorso + ReadTrace.reason (da readInvoicePdf)
  documents/        PDF per pagina, XML (dopo approvazione), motore di layout, ripiego LLM
  vision/           pre-elaborazione, codici, privacy, lettura guidata, scene
  audio/            adattatore del trascrittore esistente, VAD, normalizzazione parlato
  extract/          estrattore «copia il testo» (da field-book-extractor), intent router, fusione
  resolve/          profili di contesto (dai moduli), cataloghi, fuzzy matching
  checks/           controlli generici + registro dei controlli di dominio
  drafts/           job, stati, bozze, evidenze, correzioni, revisione, handoff
  providers/        interfacce + adapter: pdf_text, tesseract, mistral_ocr, voxtral, llm, vlm, sidecar
  schemas/          registro + schemi JSON versionati per dominio (ADR-005)
  layouts/          regole di layout JSON (fuel_invoice/savo.v1.json)
  checklists/       checklist di scena versionate (F7)
  metering/         uso e limiti su recordUsage / USAGE_RATES (ADR-010)
  shared/normalize/ normalizzatori comuni (ADR-003)
```

## 2. Flusso

```mermaid
flowchart TD
  subgraph Canali
    W["App web"]; TMA["Mini App"]; TB["Bot Telegram"]; WA["Bot WhatsApp"]; EM["Email (esiste già)"]
  end
  W & TMA & TB & WA & EM --> API["/v1/perception + PerceptionService"]
  API --> IN["Intake: detectFileKind, SHA-256, limiti, Idempotency-Key"]
  IN --> QG["Quality gate foto/audio (locale)"]
  QG --> OB[("Outbox: dispatcher dedicato SPE")]
  OB --> RT{"Router"}
  RT -->|XML| XML["Lettore FatturaPA (dopo approvazione)"]
  RT -->|PDF| PT{"Testo nativo ≥ soglia dello schema?"}
  PT -->|sì| TXT["unpdf per pagina (worker)"]
  PT -->|no| OC{"OCR cloud: server e organizzazione?"}
  OC -->|sì| MO["Mistral OCR (Markdown per pagina)"]
  OC -->|no o errore| TE["Tesseract ita per pagina (worker)"]
  RT -->|Foto| IMG["Pre-elaborazione, codici, privacy"]
  RT -->|Audio| AU["Trascrittore esistente (Voxtral) / sidecar"]
  XML & TXT & MO & TE --> LAY["Motore di layout (JSON per fornitore/tipo)"]
  LAY -->|layout sconosciuto| LLM["Ripiego LLM a schema rigido: copia testo + pagina"]
  IMG --> VR["OCR + identificativi forti + catalogo + VLM guidato"]
  AU --> NR["Normalizzatore italiano"]
  LAY & LLM & VR & NR --> EX["Fusione + estrattore a schema"]
  EX --> RS["Risoluzione: profili dai moduli, cataloghi"]
  RS --> CK["Controlli: schema + controlli di dominio registrati"]
  CK --> DR[("Bozza + evidenze + audit")]
  DR --> RV["Revisione / chiarimenti (review_policy)"]
  RV --> HO["Handoff: outbox perception.draft.approved"]
  HO --> MOD["Modulo consumatore (accise, quaderno, …)"]
  MOD -. "perception.handoff.ack" .-> DR
```

## 3. Modello dei dati (bozza per F1)
Tutte le tabelle hanno `org_id` (tenant) e sono mappate in snake_case come il resto dello schema Prisma.

| Tabella | Contenuto principale |
|---------|----------------------|
| `perception_job` | org, autore, canale, schema, bozza da integrare, modalità, stato, `idempotency_key`, date |
| `perception_media` | job, tipo (`pdf`/`xml`/`image`/`audio`), ruolo, `content_hash`, pagine o durata, `storage_key`, data di scadenza |
| `perception_read` | `ReadTrace`: media, percorso, motore, motivo, pagine, durata, costo, modello |
| `perception_draft` | job, schema e versione, dati (JSON con `FieldValue`), politica di revisione, stato |
| `perception_evidence` | bozza, campo, media, pagina, riga, riquadro, intervallo audio, testo di origine (≤ 300 caratteri) |
| `perception_check` | bozza, codice, gravità, riferimento, accettabile, accettazione (motivo, autore) |
| `perception_correction` | bozza, campo, valore proposto, valore finale, fonte, autore, motivo |
| `perception_settings` | org, interruttori per tipo (`ocr`, `asr`, `llm`, `vlm`), ripiego LLM, conservazione |

Idempotenza: indice unico `(org_id, idempotency_key)` sul job e `(org_id, content_hash, schema)` per i media già letti. Transizioni di stato vincolate con un trigger o una tabella di transizioni ammesse, sul modello di `practice` e `organization_relation`.

## 4. Stati
`queued → processing → read → extracted → (needs_clarification ↔ validating) → ready_for_review → approved → handoff_sent → completed | domain_rejected`, più `rejected`, `failed`, `expired`. Con `on_issues` e condizioni soddisfatte (ADR-009): `validating → auto_approved → handoff_sent`. Ogni transizione scrive un evento di audit.

Dettaglio fissato in F1b (`src/ai/perception/states.ts`, stesso elenco nel trigger del database):
- **Job**: `queued → processing | failed | expired`; `processing → read | failed | queued` (nuovo tentativo); `read → expired`; `failed → queued | expired`.
- **Bozza**: `extracted → needs_clarification | validating | rejected | expired`; `needs_clarification → validating | rejected | expired`; `validating → needs_clarification | ready_for_review | auto_approved | rejected`; `ready_for_review → approved | needs_clarification | rejected | expired`; `auto_approved | approved → handoff_sent`; `handoff_sent → completed | domain_rejected`; `domain_rejected → ready_for_review | rejected`. Finali: `completed`, `rejected`, `expired`.

## 5. Modalità
| Tipo | `local_only` (staging oggi) | `cloud_eu` (con accordo Mistral) | `self_hosted` (servizio Python, F9) |
|------|-----------------------------|----------------------------------|-------------------------------------|
| PDF nativo | unpdf | unpdf | unpdf |
| XML | lettore XML | lettore XML | lettore XML |
| OCR | Tesseract | Mistral OCR → Tesseract | OCR del servizio Python → Tesseract |
| ASR | non disponibile | Voxtral (trascrittore esistente) | faster-whisper |
| LLM | disabilitato | Mistral Small (client esistente) | modello a pesi aperti |
| VLM | non disponibile | Mistral con visione (client da aggiungere) | modello del servizio Python |
| Codici, quality gate, privacy, normalizzatori, layout, controlli | locali | locali | locali |

Degradazione esplicita: un percorso non disponibile si vede in `ReadTrace.reason` e la bozza va in revisione; mai un errore silenzioso.

## 6. Migrazione delle accise (senza regressioni)
1. **F1**: i normalizzatori vanno in comune; testo e OCR per pagina. Nessuna differenza funzionale.
2. **F2**: router con `ReadTrace`; adapter Mistral OCR con retry e conteggio delle pagine; il lettore SAVO diventa `savo.v1.json` interpretato dal motore di layout. Le righe devono restare identiche sulle tre forme della fixture e sulle copie manomesse.
3. **F3**: **confronto in ombra**. Ogni fattura caricata è letta dal lettore attuale (che continua a scrivere) e da SPE; le differenze sono registrate senza dati personali. Il passaggio a SPE avviene dietro flag, solo con zero differenze e la tua approvazione.
4. Il calcolo del rimborso, le aliquote, le dichiarazioni e gli export restano nel modulo accise. La revisione «accanto al PDF» resta la stessa schermata, alimentata da SPE con pagina e riga.

## 7. Sicurezza
- Autenticazione, permessi e deleghe esistenti; le bozze di un'impresa sono visibili all'associazione solo con la delega sull'operazione (`READ`, `CREATE`, `APPROVE`…).
- Isolamento per organizzazione su DB e storage; test cross-tenant come in `art-a2a.excise-invoices`.
- Decodifica in worker thread (PDF, immagini) con limiti di dimensione e di pagine; nessun contenuto attivo dei PDF eseguito.
- Testi di documenti, foto e audio trattati come dati: `wrapInUserDelimiter` e `checkPromptInjection` generalizzati; nomi e dati personali ridotti con `pii-minimizer` e `name-pseudonymizer` prima di un LLM.
- Log senza contenuti (solo id, codici, metriche), come gli errori di Mistral di oggi.
