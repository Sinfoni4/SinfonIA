# A1 — Chi vede e fa che cosa in SinfonIA

Approvata il 30/12/2026. Ricavata dal codice, descrive le regole **in vigore**; le modifiche approvate per i passi successivi sono in fondo.

## Come si legge

- **Tutto**: su tutta l'organizzazione. **Propri**: solo ciò che la persona ha creato o inviato. **No**: rifiutato.
- Conta il ruolo nell'organizzazione in cui si sta lavorando, riletto dal database a ogni richiesta.
- Un **ruolo personalizzato** può solo togliere permessi o restringerli. Non aggiunge mai nulla al ruolo di base.
- **Nessuno dà più permessi di quanti ne ha**: vale per inviti, cambi di ruolo, riattivazioni, ruoli personalizzati e permessi aggiuntivi. Chi non ha limiti non se ne accorge.
- Un modulo spento è chiuso per tutti, amministratore compreso.

## Livelli

| Livello | Chi è | Dove lavora |
|---|---|---|
| Titolare della piattaforma | Il responsabile di SinfonIA, uno solo | Tutta la console; nessun diritto in più dentro le organizzazioni |
| Tecnico della piattaforma | Chi lo assiste, al massimo tre | La console tecnica, con un account che non fa parte di nessuna azienda |
| Amministratore | Responsabile dell'organizzazione | Dashboard, web app, Mini App, bot |
| Operatore | Chi lavora per tutta l'organizzazione | Come sopra |
| Collaboratore | Chi inserisce e vede le proprie cose | Come sopra |
| Delegato | Persona di un'altra organizzazione, o consulente | L'azienda che l'ha delegato, dalla sezione Deleghe |

## Console della piattaforma (A3-1, A3-2, A3-3, A3-4)

Per tutti e due serve anche il codice dell'app di autenticazione: per entrare, ogni 8 ore, e a ogni azione critica.

| Operazione | Titolare | Tecnico |
|---|---|---|
| Nominare e revocare i Tecnici | Sì | No |
| Creare, configurare, sospendere e riattivare le organizzazioni | Sì | Sì; se sospende, il Titolare riceve un'email |
| Invitare amministratori di un'azienda | Sì | Sì, mai un Tecnico; gli amministratori dell'azienda sono avvisati |
| Leggere i dati di un'azienda | Solo con il consenso dell'azienda | Solo con il consenso dell'azienda |
| Cataloghi, bandi, regole, aliquote, salute del sistema, consumi dell'IA | Sì | Sì |
| Consumi con i costi interni, esportazione, storni | Sì | No |
| Registro della piattaforma | Tutto | Solo le proprie azioni |
| Cambiare il Titolare | Solo dal server | No |
| Azzerare l'app di autenticazione di un Tecnico | Sì | No |
| Azzerare quella del Titolare | Solo dal server | No |

### Lettura con il consenso dell'azienda (A3-4)

| Regola | Valore |
|---|---|
| Chi chiede | Titolare o Tecnico, per sé, con motivo e codice dell'app |
| Chi risponde | Un amministratore dell'azienda che può dare deleghe, mai chi ha chiesto |
| Che cosa può aprire | Solo parti che l'amministratore vede per intero; pratiche, elenco dell'archivio, profilo, terreni, PAC, bandi, rifiuti, HACCP, cantina, accise e registri |
| Che cosa resta fuori | File, testo letto dai documenti, esportazioni, note, commenti, documenti riservati, persone, ruoli e deleghe |
| Durata | 4 ore di norma, 24 al massimo; senza risposta la richiesta decade dopo 3 giorni |
| Chi chiude | Ogni amministratore dell'azienda e chi ha chiesto, in qualsiasi momento |
| Che cosa resta scritto | Ogni lettura, prima che il dato sia mostrato; la vede l'azienda |

## Funzioni comuni

| Operazione | Amministratore | Operatore | Collaboratore |
|---|---|---|---|
| Creare una pratica | Sì | Sì | Sì |
| Leggere le pratiche | Tutto | Tutto | Propri |
| Commentare una pratica | Tutto | Tutto | Propri |
| Note interne, priorità, annullamento, assegnazione | Tutto | Tutto | No |
| Far avanzare una pratica | Tutto | Tutto | No |
| Esportare le pratiche | Tutto | Propri (tutto se autorizzato) | Propri |
| Eliminare una pratica dalla chat | Propri | Propri | Propri |
| Allegare file a una pratica | Propri | Propri | Propri |
| Leggere gli allegati, confermare i dati letti | Tutto | Tutto | Propri |
| Archivio: leggere | Tutto | Tutto | Propri |
| Archivio: caricare | Sì | Sì | Sì |
| Archivio: verificare e riordinare | Tutto | Tutto | No |
| Documenti riservati agli amministratori | Sì | No | No |
| Scadenze: leggere | Tutto | Tutto | Propri |
| Scadenze: creare e chiudere | Tutto | Tutto | No |
| Assistenza: chiedere | Sì | Sì | Sì |
| Assistenza: gestire le richieste | Tutto | Tutto | No |
| Comunicazioni ricevute: leggere | Sì | Sì | Sì |
| Comunicazioni ricevute: rispondere | Sì | Sì | No |
| Assistente (chat e voce) | Sulle proprie pratiche | Sulle proprie pratiche | Sulle proprie pratiche |

## Moduli

| Modulo | Amministratore | Operatore | Collaboratore |
|---|---|---|---|
| Registri: quaderno, DVR, carburante, BIO, formazione, abilitazioni, fascicolo PAC, avvio d'impresa | Legge e scrive tutto | Legge e scrive tutto | Legge e scrive i propri |
| Storico delle esportazioni del quaderno | Tutto | Tutto | Propri |
| Revisione del quaderno | Sì | Propri (tutto se autorizzato) | No |
| Riaprire un registro chiuso | Sì | No | No |
| Terreni | Legge e scrive | Legge e scrive | Legge |
| Campagne PAC | Legge e scrive | Legge e scrive | Legge |
| Bandi e contributi | Legge e scrive | Legge e scrive | Legge |
| Rifiuti e RENTRI | Legge e scrive | Legge e scrive | Legge |
| Cantina e registri | Legge e scrive | Legge e scrive | Legge |
| HACCP | Legge e scrive | Legge e scrive | Vede stabilimenti, punti ed elenco dei lotti; legge e registra le rilevazioni solo dei punti assegnati |
| Rimborso accise | Legge e scrive | Legge e scrive | Legge |
| Approvare la dichiarazione accise | Sì | No | No |

**Esportare i moduli (A4-2)** è un permesso a parte, che richiede anche la lettura:

| Esportazione | Amministratore | Operatore | Collaboratore |
|---|---|---|---|
| Registri | Tutto | Tutto | Propri |
| Elenco dell'archivio | Tutto | Tutto | Propri |
| Rifiuti, HACCP, cantina, rimborso accise | Sì | Sì | No |
| Dossier di rendicontazione di una domanda | Sì | Sì | Sì |

Aprire un documento, rivedere l'elenco dei file già esportati e verificare l'impronta di un file restano con la lettura. Le campagne PAC conservano le loro regole.

**Pacchetti PAC per il delegato:** li prepara chi gestisce le campagne, li scarica chi legge tutto l'archivio, li approva l'amministratore.

## Amministrazione

| Operazione | Amministratore | Operatore | Collaboratore |
|---|---|---|---|
| Persone, ruoli, inviti | Sì | No | No |
| Impostazioni, aspetto, moduli, profilo aziendale | Sì | No | No |
| Registro attività e consumi | Sì | No | No |
| Dare e revocare deleghe, indicare chi usa quelle ricevute | Sì | No | No |
| Usare una delega ricevuta | Se nominato e approvato | Se nominato e approvato | Se nominato e approvato |
| Adesione a reti | Sì | No | No |
| Rete: aderenti, importazione | Sì | No | No |
| Rete: statistiche aggregate | Sì | Sì | No |
| Rete o CAA: comunicazioni e bandi pubblicati | Sì | Sì | No |

**Inviti (A4-3):** si può scegliere subito anche un ruolo su misura dell'organizzazione; la persona entra già con i suoi limiti. I modelli proposti in «Nuovo ruolo» dipendono dal tipo di organizzazione: l'elenco è in [A4_PIANO.md](A4_PIANO.md).

## Delegato

- Vede solo l'azienda che ha dato la delega, fino alla scadenza: 12 mesi, 3 se può esportare o annullare.
- L'azienda sceglie le operazioni (leggere, creare, modificare, approvare, annullare, esportare) e le aree: pratiche sempre comprese; a scelta archivio, profilo, registri, terreni, PAC, bandi, rifiuti, HACCP, cantina, accise.
- Non vede i documenti riservati e non può ridelegare.
- La persona deve essere indicata dal suo ente e approvata dall'azienda. Alla revoca l'accesso finisce subito.

## Canali

| Funzione | Dashboard | Web app | Mini App | Bot |
|---|---|---|---|---|
| Pratiche | Sì | Sì | Sì | Sì |
| Documenti e foto | Sì | Sì | Sì | Sì |
| Assistente | — | Sì | Sì | Sì |
| Quaderno e altri registri | Sì | Sì | Sì | Quaderno |
| HACCP, rifiuti, cantina, accise | Sì | Sì | Sì | — |
| Terreni, Campagne PAC, Bandi | Sì | Sì | — | — |
| Persone, deleghe, impostazioni | Sì | — | — | — |
| Console | Sì | — | — | — |

I permessi sono gli stessi su ogni canale: li decide il server. Un modulo può essere acceso separatamente per la dashboard e per la Mini App; la web app apre quelli accesi in almeno uno dei due.

## Come è verificata

- `tests/authz.matrix.test.ts`: ogni permesso per ogni ruolo. Un cambio non voluto fa fallire i controlli.
- `tests/route-permissions.a1.test.ts` (nuovo): a un amministratore si toglie un permesso alla volta e ogni operazione che lo dichiara deve rifiutare. Le operazioni sono lette dal server: quelle nuove entrano da sole.
- `tests/give-permissions.a1.test.ts` (nuovo): nessuno dà più di quanto ha, per ogni strada.
- `tests/authz.coverage.test.ts`: nessun controllo di ruolo fuori dal servizio di autorizzazione.
- `tests/isolation.a2.test.ts` (A2-1): un'azienda di prova ha un oggetto vero di ogni tipo. L'amministratore di un'altra azienda, con gli stessi moduli, prova ogni operazione che ha un codice nell'indirizzo:
  - è sempre rifiutato, il rifiuto non nomina i dati dell'altra azienda e i dati dopo sono identici;
  - elenchi, ricerche, riepiloghi ed esportazioni (anche dentro PDF, Excel e ZIP) non mostrano nulla dell'altra azienda;
  - chi ne ha diritto, delegato compreso, con le stesse richieste arriva all'oggetto.
  - Operazioni e tabelle sono lette dal server e dal database: una funzione nuova senza il suo oggetto di prova fa fallire i controlli.
  - Una sola operazione mostra apposta qualcosa di un'altra azienda: il nome di chi si sta per delegare, dal codice che ha dato.
- `tests/isolation-links.a2.test.ts` (A2-2): la stessa coppia di aziende, con i codici e i file dentro le richieste.
  - Ogni campo che accetta un codice viene provato con l'oggetto dell'altra azienda: la risposta è la stessa di un codice inesistente. Con l'oggetto proprio la risposta cambia, quindi il controllo è stato davvero raggiunto.
  - Con più codici nell'indirizzo ne basta uno dell'altra azienda per essere rifiutati.
  - Caricare un file identico a uno dell'altra azienda non rivela che esiste. Un link di caricamento porta i file solo nella sua azienda.
  - Alla fine nei dati di chi ha provato non c'è traccia dell'altra azienda, e i dati di questa sono identici.
  - I campi sono letti dal server: uno nuovo entra da solo e, se la prova non riesce a raggiungerlo, fa fallire i controlli. Le eccezioni sono scritte nella prova con il motivo.
- `tests/isolation-people.a2.test.ts` (A2-3): le persone vicine all'azienda, su ogni operazione letta dal server.
  - **Collaboratore:** sugli oggetti fatti da altri è fermato, sui propri no. Legge interi solo i moduli in cui la tabella dice «Legge» e non cambia nulla di altri.
  - **Operatore:** fa tutto tranne ciò che è dell'amministratore.
  - **Delegato:** non apre nulla con la delega scaduta, revocata, sospesa o non ancora iniziata, con l'azienda sospesa o le deleghe spente, o se la persona non è approvata. Vede solo la parte delegata, con la sola lettura non cambia né esporta, e non mescola due aziende che lo hanno delegato.
  - **Persona rimossa, account disattivato, azienda sospesa, sessione chiusa o scaduta:** ogni richiesta è respinta subito, anche con la sessione ancora aperta. Un cambio di ruolo vale dalla richiesta successiva.
- `tests/isolation-chat.a2.test.ts` (A2-4): bot, Mini App e app per il telefono, con gli stessi comandi detti da persone diverse.
  - Su pratiche, documenti, scadenze e comunicazioni di altri la risposta è la stessa di un nome inventato, e nulla cambia. Chi ha il diritto riceve la risposta.
  - L'assistente IA riceve solo le pratiche di chi parla. Se indica una pratica di altri, non viene mostrata né modificata.
  - Chi lavora per due aziende le tiene separate, anche nelle conferme in attesa di un «sì».
- `tests/isolation-notices.a2.test.ts` (A2-4): ognuno dei 33 tipi di avviso in chat arriva esattamente a chi deve.
  - Non arriva a colleghi non interessati, amministratori con ruolo ridotto, persone rimosse o disattivate, altre aziende. Si ferma subito con la delega revocata, la chat scollegata o l'azienda sospesa.
  - Un nuovo tipo di avviso senza la sua riga nella prova fa fallire i controlli.
- Le email vanno solo alla persona interessata: codici e inviti (`tests/mf6.email-login.test.ts`), file arrivati da un link (`tests/upload-links.test.ts`), risposte della casella, mai a mittenti sconosciuti o non verificati (`tests/email-intake.test.ts`).
- `tests/owner-filter.rules.test.ts` (A2-4): ogni lettura o modifica nel database dice di chi sono le righe, oppure è nell'elenco rivisto con il motivo.
- L'export programmato di tutte le pratiche va solo agli amministratori che possono esportarle, controllato a ogni invio.
- La protezione aggiuntiva nel database è una proposta: `docs/consolidamento/A2_PROTEZIONE_DATABASE.md`.

## Scelte approvate il 30/12/2026

1. Due ruoli di piattaforma, Titolare e Tecnico, in due aree della stessa app. Il Tecnico è nominato dal Titolare.
2. Un solo Titolare, con recupero di emergenza dal server.
3. Secondo fattore con app di autenticazione, obbligatorio per entrambi.
4. Il Tecnico non nomina se stesso e ogni sua nomina avvisa gli amministratori. Accesso di assistenza solo con il consenso dell'azienda: in lettura, a tempo, registrato.
5. Modelli di ruolo pronti per tipo di organizzazione, sui tre ruoli di base.
6. Un solo concetto di «area» per territorio, settore, sede e reparto.
7. Deleghe anche per singole pratiche.
8. Cooperative con imprese socie e soci persone; progetti di rete, offerte e licenze più avanti.

Ordine: A2 isolamento, A3 piattaforma e secondo fattore, A4 ruoli, aree e moduli per persona, A5 deleghe e cooperative.
