# SPE — Dipendenze e licenze

Regola: **nessuna nuova dipendenza senza approvazione**; niente GPL, AGPL o licenze non commerciali senza un'ADR. Le licenze delle librerie già installate sono lette dai loro `package.json` **[verificato]**. Le licenze delle candidate vengono da conoscenza generale e vanno **ricontrollate sul pacchetto e sulla versione esatta** al momento della richiesta di approvazione.

## 1. Già nel progetto, riusate da SPE
| Libreria | Versione | Licenza | Uso in SPE |
|---------|----------|---------|------------|
| `unpdf` (pdf.js) | 1.8.1 | MIT | testo dei PDF per pagina, rendering |
| `@napi-rs/canvas` | 1.0.11 | MIT | rendering e pre-elaborazione delle immagini |
| `tesseract.js` | 7.0.0 | Apache-2.0 | OCR locale |
| `@tesseract.js-data/ita` | 1.0.0 | MIT | modello italiano |
| `pdf-lib` | 1.17.1 | MIT | foto → PDF per l'archivio |
| `exceljs` | 4.4.0 | MIT | export (resta nei moduli) |
| `zod` | progetto | MIT | schemi, layout, contratti (ADR-005) |
| `@prisma/client` | progetto | Apache-2.0 | dati, `Decimal` |
| `zxing-wasm` | 3.1.9 | MIT (letta sul pacchetto) | codici a barre, QR, DataMatrix sul server (F6a) |

Servizi esterni già in uso (non librerie): Mistral OCR, Voxtral, Mistral LLM, tutti con `MISTRAL_API_KEY`, dietro accordo sul trattamento dei dati (oggi spenti su staging).

## 2. Candidate da approvare (nessuna installata)
| Fase | Bisogno | Proposta | Licenza (da verificare) | Alternative | Note |
|------|---------|----------|-------------------------|-------------|------|
| F4 | XML FatturaPA | `saxes` 6.0.0 | ISC | `fast-xml-parser` (MIT), scartata: 14 avvisi di sicurezza pubblicati | Approvata il 23/12/2026 (F4, 1a) |
| F4 | File firmati `.p7m` | nessuna: estrattore nostro, senza verifica della firma | — | `node-forge` (doppia licenza BSD/GPL: da evitare), `openssl` da riga di comando | Approvato il 23/12/2026 (F4, 2a); `pkijs` + `asn1js` (BSD-3-Clause) solo se servirà verificare la firma |
| F2 | Layout in YAML | `yaml` | ISC | JSON + Zod (**proposta di base**, nessuna dipendenza) | Vedi ADR-005 |
| F5 | VAD (taglio dei silenzi) | `@ricky0123/vad-node` + `onnxruntime-node` (modello Silero) | ISC; MIT; MIT | VAD nel servizio Python; nessun VAD in `cloud_eu` (Voxtral accetta l'audio così com'è) | Si può rimandare: oggi il limite di 120 s basta |
| F5 | Transcodifica audio | nessuna in `cloud_eu` | — | `ffmpeg` (LGPL/GPL secondo la build: **da segnalare**) solo nel servizio Python | Voxtral accetta ogg, webm e m4a |
| F6 | Codici a barre, QR, DataMatrix | `zxing-wasm` | MIT | `@zxing/library` (Apache-2.0, meno mantenuta) | Approvata il 24/12/2026 (F6, 2a), installata. Locale, nessun invio a terzi |
| F6 | Foto HEIC (iPhone) | conversione a JPEG nel browser della Mini App | — | `libheif-js` / `heic-decode` (**LGPL-3.0: da segnalare**) | Oggi la Mini App manda già JPEG |
| F6 | Somiglianza di testo per i cataloghi | implementazione interna (Levenshtein, trigrammi) | — | `fastest-levenshtein` (MIT); `pg_trgm` di PostgreSQL | Preferire `pg_trgm` se il catalogo sta nel database |
| F7 | Sfocatura di volti e targhe | nel servizio Python (OpenCV + rilevatore) | Apache-2.0 (OpenCV) | — | Solo per le scene |

## 3. Servizio Python opzionale (F9, tutto da approvare)
| Componente | Proposta | Licenza (da verificare) | Attenzione |
|-----------|----------|-------------------------|------------|
| Server | FastAPI + Uvicorn | MIT / BSD-3 | — |
| ASR | faster-whisper (+ pesi Whisper) | MIT / MIT | — |
| OCR | PaddleOCR | Apache-2.0 | — |
| OCR | docTR | Apache-2.0 | alternativa a PaddleOCR |
| OCR | Surya | codice GPL-3.0, pesi con licenza propria | **da evitare** senza ADR |
| VLM | Mistral Small 3.1 (pesi aperti) | Apache-2.0 | serve GPU |
| VLM | Qwen2.5-VL | Apache-2.0 solo per alcune taglie, licenza Qwen per altre | **controllare la taglia** |
| Rilevamento a vocabolario aperto | OWLv2 / Grounding DINO | Apache-2.0 | — |
| Rilevamento | YOLO-World / Ultralytics | **AGPL-3.0** | **da evitare** |

## 4. Regole operative
- Ogni richiesta di approvazione indica: pacchetto, versione esatta, licenza letta sul pacchetto, dimensione, motivo, alternative, impatto sul deploy (`npm ci` su staging).
- Dopo l'approvazione la libreria entra in questa tabella con la data e la fase.
