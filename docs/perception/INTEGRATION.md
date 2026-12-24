# SPE — Inventario dell'esistente e punti di integrazione (F0, 19/12/2026)

Ogni voce: dove sta, cosa fa oggi, come la usa SPE. **[verificato]** = letto nel codice.

## 1. Documenti
| Componente | File | Oggi | In SPE |
|-----------|------|------|--------|
| Worker PDF e immagini | `src/ai/ocr/document-worker.ts` | unpdf + `@napi-rs/canvas` in worker thread; testo per pagina (`pageTexts`), rendering a scala 2, pre-elaborazione Bradley-Roth | Adapter `pdf_text` e rendering; resta in `src/ai/ocr/` |
| Estrazione testo e Tesseract | `src/ai/ocr/text-extraction.ts` | `detectFileKind` (magic byte), Tesseract `ita` con seconda lettura, soglia 30 caratteri, massimo 5 pagine predefinite | Adapter `tesseract`; **pagine separate anche per l'OCR** (ADR-012) |
| Client Mistral OCR | `src/ai/ocr/mistral-ocr.ts` | `POST /v1/ocr`, timeout 90 s, nessun retry, errori solo con lo stato HTTP | Adapter `mistral_ocr` + retry 429/5xx + conteggio delle pagine (`pagesProcessed`) |
| Router delle accise | `src/core/excise/excise-invoice-reader.ts` | soglia 200 caratteri, Mistral se acceso, altrimenti Tesseract (massimo 6 pagine) | Generalizzato in `router/` con `ReadTrace.reason` |
| Lettore SAVO/GENERIC | `src/core/excise/excise-invoice-parser.ts` | regex deterministiche | SAVO → `layouts/fuel_invoice/savo.v1.json`; GENERIC → ripiego LLM (F4) |
| Controlli delle fatture | `src/core/excise/excise-invoice-checks.ts` | 22 controlli puri, IVA 22% e tolleranze fisse | Controlli di dominio registrati per `artigianato.fuel_invoice.v1`, con parametri |
| Servizio fatture | `src/core/excise/excise-invoices.service.ts` | upload, SHA-256, fornitore per partita IVA (primo nel catalogo), salvataggio, validazione automatica, archivio | Consumatore dell'handoff; disambiguazione fornitori in SPE |
| Foto → PDF | `src/core/excise/excise-photos.ts` | 1–6 foto JPEG/PNG → PDF A4 (pdf-lib) | Resta per l'archivio; per la lettura le foto vanno direttamente al percorso foto |
| Lettore generico di documenti | `src/ai/ocr/document-ocr.service.ts`, `ocr.types.ts` | regex per fattura, DDT, scontrino, certificato; schemi Zod `InvoiceOcr`… | Regole per `common.invoice_header.v1`, `common.company_document.v1`, `common.delivery_note.v1`, `common.receipt.v1` |
| OCR asincrono | `src/core/outbox/document-ocr.handler.ts`, `attachment-ocr.handler.ts` | rilettura in background con un dispatcher dedicato | Modello per il dispatcher dei job SPE (ADR-004) |

## 2. Voce **[verificato]**
| Componente | File | Oggi | In SPE |
|-----------|------|------|--------|
| Trascrittore | `src/ai/speech/transcriber.ts` | Voxtral `voxtral-mini-transcribe-3`, `POST /v1/audio/transcriptions` multipart, lingua `it`, timeout 60 s, audio solo in memoria, errori solo con lo stato HTTP | Adapter `voxtral` così com'è; in F5 un vocabolario di contesto se l'API lo consente |
| Regole della voce | `src/core/voice/voice-input.ts` | 120 s, 8 MB, 30 trascrizioni all'ora per persona (chat e dettatura insieme), testo ripulito ≤ 2000 caratteri, messaggi in italiano | Riuso dei limiti e dei messaggi; il limitatore oggi è in memoria (un solo processo) |
| Uso | `src/core/voice/voice-transcription.ts` | `AUDIO_SECONDS` per organizzazione; nulla di audio o testo salvato | Riuso del metering |
| Rotta dettatura | `src/interface/http/routes/voice.routes.ts` | `POST /voice/transcriptions`, solo con la funzione `ai_chat` attiva per l'organizzazione | Interruttore organizzazione per `asr` (ADR-007) |
| Vocali chat | `src/interface/telegram/telegram.bot.ts` (riga 208), `src/interface/whatsapp/whatsapp.channel.ts` | vocale o file audio → testo → come un messaggio scritto | In F8, un vocale con allegato può aprire un job SPE |
| Dettatura web/Mini App | `web/src/components/DictateButton.tsx` | `MediaRecorder`; formati ogg/m4a/webm secondo il browser | Riuso in F8 («scatta e racconta») |

Configurazione: `VOICE_TRANSCRIPTION` (server, spento di base), `MISTRAL_TRANSCRIBE_MODEL`, `MISTRAL_API_KEY`.

## 3. Estrazione con LLM **[verificato]**
| Componente | File | Oggi | In SPE |
|-----------|------|------|--------|
| Client LLM | `src/ai/providers/openai.provider.ts` (+ `stub`, `disabled`) | compatibile OpenAI per `openai`, `azure`, `mistral` (`LLM_PROVIDER`), `temperature: 0`, `max_tokens: 512`, `response_format: json_object`, solo testo | Adapter `llm`; per le fatture lunghe serve un `max_tokens` configurabile; la **visione non c'è** (client VLM da aggiungere in F6) |
| Estrattore del quaderno | `src/ai/field-book/field-book-extractor.ts` | prompt «copia il testo, non dedurre», output `{field, text, confidence}`, input mascherato e delimitato | Generalizzato in `extract/` per schema, con `page` e `line` |
| Difese | `src/ai/security/prompt-guard.ts`, `pii-minimizer.ts`, `name-pseudonymizer.ts` | delimitazione `<user_input>`, escape, rilevamento di injection, riduzione dei dati personali, segnaposto per i nomi | Riuso obbligatorio per ogni testo che va a un LLM |
| Tracce AI | `src/ai/tracing/` + `AI_TRACE_RETENTION_DAYS` (90) | tracce delle chiamate | Da verificare in F1 se riusarle per le chiamate di SPE |

## 4. Code, uso, audit, storage **[verificato]**
- **Outbox**: `src/core/outbox/outbox.dispatcher.ts`, `src/data/repositories/outbox.repository.ts`. Claim `FOR UPDATE SKIP LOCKED`, lease, backoff esponenziale con jitter (tetto massimo), `maxAttempts` (8 di base), dead letter `NO_HANDLER` / `NO_RECIPIENTS`, target consegnati saltati, filtri `only`/`except`, ore di quiete solo per Telegram e WhatsApp. Due dispatcher in `src/index.ts`: `ocrDispatcher` (lotto 2) e il principale. Intervallo `OUTBOX_DISPATCH_INTERVAL_MS` (5 s).
- **Uso**: `src/core/usage/usage.service.ts`, enum `UsageKind` (`OCR_PAGES`, `AI_CALL`, `AI_TOKENS`, `AUDIO_SECONDS`…), `USAGE_RATES` per i report interni. **Le accise oggi non registrano le pagine di Mistral OCR.**
- **Audit**: `AuditService` (audit dell'organizzazione, con il trigger che rifiuta eventi di utenti estranei al tenant) e `platform_audit_log`.
- **Storage**: `StorageService` (`save`, `read`, `delete` per tenant), driver `local` o `s3` (con cifratura lato server opzionale).
- **Deleghe**: `src/core/delegation/delegation.service.ts`, operazioni `READ`, `CREATE`, `APPROVE`, `EXPORT`… per modulo.
- **Funzioni per organizzazione**: `enabledFeatures`, `disabledFeatures`, `miniAppFeatures` sul tenant (per esempio `ai_chat`, il rimborso accise).

## 5. Foto e Mini App **[verificato]**
- `web/src/miniapp/ExciseScreen.tsx`: `uprightJpeg` raddrizza la foto (`imageOrientation: 'from-image'`), lato lungo massimo 2400 px, JPEG qualità 0,85; schermate simili per sicurezza alimentare, rifiuti, settore.
- `src/shared/exif.ts`: **legge** data, posizione GPS, marca e modello (JPEG, PNG, WEBP); usato da archivio documenti e controllo delle foto PAC. Non rimuove nulla: per le foto di SPE lo fa `src/ai/perception/intake/photo-file.ts` (F6a); l'archivio resta com'era.
- HEIC: oggi non è tra i formati accettati da `detectFileKind`.

## 6. Ingressi già pronti
- **Email**: `src/core/email-intake/` (casella, controlli, servizio), con il ciclo dello scheduler.
- **Link/QR di caricamento**: `src/core/upload-links/`.
- **Archivio documenti**: `src/core/documents/company-document.service.ts` (OCR del lettore generico e proposta da confermare).

## 7. Normalizzatori simili in altri moduli (convergenza futura)
Fuori dal perimetro di F1, che sposta in comune solo quelli delle accise. Unificarli cambierebbe comportamenti, quindi si valuta caso per caso:
- `src/core/organization/company-identifiers.ts`: `normalizeVatNumber` (con la cifra di controllo; usato da impostazioni, piattaforma e import delle aziende);
- `src/core/calls/call-content.ts`, `src/core/calls/grant-application.service.ts`: importi dei bandi;
- `src/interface/conversation/field-book.parse.ts`, `field-book.proposal.ts`, `field-book.flow.ts`: numeri e date del quaderno di campagna in chat;
- `src/core/land/crop-plan.ts`, `src/core/network/member-import.ts`.

## 8. Convenzioni da rispettare
- Rotte Fastify con `config.permission`, risposte `ok(...)` / `fail(code, messaggio)`, errori di dominio con `statusCode`.
- Zod per input e configurazione (`src/config/config.ts`, con `refine` per i prerequisiti, per esempio `EXCISE_CLOUD_OCR needs MISTRAL_API_KEY`).
- Prisma con `@@map` in snake_case; migrazioni applicate su staging solo dal ramo main, dopo un backup cifrato.
- Test: Vitest in `tests/` con prefisso di fase (`art-a2a.…`), `describe.runIf(DATABASE_URL)` per quelli con database; dati marcati «dato di prova».
- Commenti in inglese nel codice, testi per l'utente in italiano.
