# Verifica, consolidamento e livelli di accesso — Piano

Stato: **approvato** il 29/12/2026 con le scelte consigliate (1a, 2a, 3a, 4a, 5a, 6a). Base: main `04de615`, uguale a staging.
Due attività, in quest'ordine: **V** (verifica e consolidamento) e **A** (livelli di accesso). Nessuna funzione nuova. F8c, Mistral e uffici sicurezza sono rimandati.

## Punto di partenza (letto nel codice)
| Cosa | Oggi |
|---|---|
| Permesso su ogni rotta | c'è: il server non parte se una rotta non lo dichiara |
| Controlli sul ruolo fuori dal servizio centrale | vietati da una prova automatica |
| Ruoli | amministratore, operatore, collaboratore; ruoli personalizzati che possono solo restringere |
| Isolamento tra organizzazioni | nel codice, non nel database (RLS esclusa per decisione, da riesaminare in A4) |
| Prova generale di isolamento | copre le rotte con `:id`, ma con oggetti veri solo per pratiche, scadenze, assistenza e documenti; gli altri moduli hanno prove proprie, non uniformi |
| Isolamento tra persone della stessa azienda | nessuna prova generale: ci sono quelle dei singoli moduli |
| Moduli accesi | verificati in ogni modulo con codice ripetuto, non in un punto unico |
| Moduli per persona | si limitano con un ruolo personalizzato; da verificare che menu, Home e web app lo rispettino ovunque |
| Dipendenze | avvisi solo su strumenti di sviluppo (`vite`, `parse5`) e uno moderato in `exceljs`; la CI controlla solo quelle di produzione |
| Suite del server in locale | 7 fallimenti fissi per i dati accumulati nel database di prova: nascondono eventuali errori nuovi |
| Elenco dei lavori mancanti | fermo al 17/12/2026 |

## Attività V — Verifica e consolidamento
| Fase | Che cosa | Risultato |
|---|---|---|
| **V1** Audit | Lettura mirata di accesso e sessione, file caricati, pratiche, deleghe, moduli, accise, lavori in background, web app. Solo lettura | Rapporto con gravità, prova del difetto e correzione proposta |
| **V2** Correzioni | Prima critici e alti, poi medi. Ogni correzione con una prova che prima fallisce. Aggiornamento degli strumenti di sviluppo | PR piccole, per argomento |
| **V3** Server e web app | Confronto tra ciò che la web app chiama e ciò che il server risponde: accesso scaduto, permesso tolto, modulo spento, rete assente, doppio invio, cambio di organizzazione | Una prova per ogni caso, nel browser |
| **V4** Prove | Suite locale tutta verde; prove instabili sistemate; percorsi importanti senza prova | Un rosso torna a voler dire un errore |
| **V5** Sicurezza di base | Limiti alle richieste, file caricati, intestazioni, sessioni, registri senza dati personali, prova di ripristino di un backup | Lista verificata, con ciò che resta aperto |

## Attività A — Livelli di accesso
| Fase | Che cosa | Risultato |
|---|---|---|
| **A1** Matrice | Chi vede e fa che cosa: ruolo × modulo × operazione × canale (dashboard, web app, Mini App, bot), ricavata dal codice | Tabella da approvare: le differenze da ciò che vuoi diventano le modifiche |
| **A2** Isolamento | Prova generale su ogni rotta: altra organizzazione, collega della stessa azienda, delegato, persona revocata, con oggetti veri di ogni modulo | Una rotta nuova senza prova non passa la CI |
| **A3** Deleghe | Operazioni, registri compresi, scadenza, revoca immediata, delega della delega vietata, che cosa vede il delegato delle persone | Correzioni e prove |
| **A4** Moduli e persone | Un punto unico per «modulo acceso e permesso»; menu, Home, ricerca, avvisi ed export coerenti con esso | Un modulo spento o vietato non compare e non risponde, su ogni canale |

RBAC è ciò che dipende dal ruolo; ABAC ciò che dipende dalla situazione: di chi è l'oggetto, a chi è assegnato, delega attiva, modulo acceso. La base c'è: si perfeziona, non si riscrive.

## Scelte da fare
1. **Correzioni trovate in V1**
   - **a)** Rapporto prima, poi correggo critici e alti in PR piccole; medi e bassi li scegli dal rapporto. *Consigliata.*
   - b) Correggo tutto quello che trovo.
2. **Database di prova sul PC**
   - **a)** Lo svuoto e lo ricreo: contiene solo dati di prova. *Consigliata: senza, la suite locale resta sempre rossa.*
   - b) Resta com'è; fa fede solo GitHub.
3. **Rapporto dell'audit**
   - **a)** Solo sul PC, in una cartella che Git ignora; nel repository va il riassunto a difetti corretti. *Consigliata: il repository è pubblico.*
   - b) Nel repository, dopo averlo reso privato.
4. **Visibilità dei moduli per persona**
   - **a)** Con i ruoli personalizzati che esistono già, resi più semplici da usare. *Consigliata.*
   - b) Un interruttore per modulo su ogni persona: più immediato, ma sono due sistemi da tenere d'accordo.
5. **Isolamento anche nel database (RLS)**
   - **a)** Si decide dopo A2, con i risultati in mano. *Consigliata.*
   - b) Si fa subito: più protezione, ma tocca ogni transazione e può rallentare.
6. **Secondo fattore per la console e backup fuori dal server**
   - **a)** Dopo A, con un piano loro. *Consigliata: sono funzioni nuove, ma servono prima dei dati reali.*
   - b) Dentro V5.

## Regole
- Push, merge, installazione e dati di staging restano approvazioni separate. Una falla critica si segnala subito, senza aspettare il rapporto.
- Nessuna prova d'attacco su staging: solo sul PC.
- Nessun permesso si allarga senza approvazione. Se una correzione toglie un accesso oggi in uso, si chiede prima.
- Nessun dato personale vero, nessuna dipendenza nuova.

## Criteri di uscita
- Nessun difetto critico o alto aperto; gli altri elencati con una decisione.
- Suite del server verde sul PC e su GitHub.
- Matrice approvata, e una prova automatica che il codice la rispetta.
- Elenco dei lavori mancanti aggiornato.

## Limiti
È una revisione interna, fatta da chi ha scritto gran parte del codice: non sostituisce una verifica di sicurezza esterna, consigliata prima di usare dati reali. La parte legale resta del consulente.
