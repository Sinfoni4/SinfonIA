# A3 – Titolare, Tecnico, secondo fattore e accesso di assistenza

Stato: **piano approvato il 31/12/2026** con le otto scelte consigliate. Modifiche al database di A3-1 e A3-2 approvate lo stesso giorno.

| Passo | Stato |
|---|---|
| A3-1, A3-2, A3-3 | Fatti; sullo staging dal 01/01/2027 |
| A3-4a | Fatto; non ancora sullo staging |
| A3-4b | Scritto e provato; si installa insieme ad A3-4a |

## Da dove si parte

- Oggi c'è un solo ruolo di piattaforma, con una sola console. Si assegna solo da uno script sul server.
- La console chiede un codice via email, valido 12 ore. Creare, sospendere e riattivare un'organizzazione chiede un altro codice.
- La console non apre pratiche né documenti: mostra numeri, impostazioni ed email degli amministratori.
- Il registro della piattaforma non si può modificare né cancellare dal programma.

## Chi può fare che cosa

| Area | Titolare | Tecnico |
|---|---|---|
| Nominare e revocare il Tecnico | Sì | No |
| Elenco e dettaglio delle organizzazioni | Sì | Sì |
| Creare, configurare, sospendere, riattivare un'organizzazione | Sì | Sì, con avviso al Titolare per le sospensioni |
| Moduli, limiti, logo, importazione delle imprese | Sì | Sì |
| Invitare amministratori di un'azienda | Sì | Sì, mai se stesso; avviso agli amministratori |
| Cataloghi: regole PAC, prodotti, aliquote, fornitori | Sì | Sì |
| Salute del sistema e spazio occupato | Sì | Sì |
| Costi interni, storni dei consumi e relative esportazioni | Sì | No |
| Registro della piattaforma | Tutto | Solo le proprie azioni |
| Politiche di sicurezza | Sì | No |
| Accesso di assistenza ai dati di un'azienda | Solo con consenso | Solo con consenso |

Il controllo è del server, a ogni richiesta. Un'operazione della console non assegnata a un ruolo fa fallire i controlli automatici.

Restano fuori da A3 licenze, abbonamenti e contratti: oggi non esistono e avranno un piano loro.

## I passi

Ogni passo è una PR con le sue prove. Push, unione e installazione si approvano a parte.

### A3-1 Due ruoli, due aree
- Ruoli Titolare e Tecnico al posto del ruolo unico, con due aree della stessa app.
- Il Titolare nomina e revoca il Tecnico dalla sua area; la revoca chiude subito le sessioni.
- Un solo Titolare: si imposta e si recupera solo dal server. Nessuno può cambiarlo dall'app.

### A3-2 Secondo fattore
- App di autenticazione (Google Authenticator, Microsoft Authenticator o simili), attivata con un codice QR al primo ingresso.
- Senza il secondo fattore la console non si apre. Sostituisce il codice email anche nelle conferme.
- Un codice usato non vale una seconda volta; dopo pochi errori ci si ferma.
- Codici di recupero mostrati una volta sola. Il segreto è cifrato nel database con una chiave che sta solo sul server.
- Conferma richiesta anche per nomine, moduli, limiti e dati identificativi.

Com'è stato fatto:

- L'app si attiva entro un'ora dal codice via email; altrimenti si rifà l'accesso. Chi l'ha già attiva non può sovrascriverla.
- Dopo 5 codici sbagliati di seguito ci si ferma 15 minuti, anche con il codice giusto. Resta scritto nel registro.
- I codici di recupero sono 10. Quando se ne usa uno, la persona riceve un'email.
- Nella pagina «Funzioni» le caselle non si salvano più una a una: si scelgono le modifiche e si salvano insieme con un solo codice, tutte o nessuna.
- Pagina «Sicurezza» per tutti e due i ruoli: nuovi codici di recupero e cambio del telefono.
- Il Titolare azzera l'app di un Tecnico dalla pagina «Tecnici». La sua si azzera solo dal server.
- Togliere il ruolo cancella anche l'app e i codici di recupero.

### A3-3 Amministratori delle aziende
- Dalla console si invita un amministratore anche dopo il primo.
- Il Tecnico non può invitare se stesso. Ogni nomina avvisa tutti gli amministratori dell'azienda, per email e in chat, e compare nel loro registro.

Com'è stato fatto:

- Nella pagina dell'organizzazione, «Invita un amministratore» chiede l'email e un codice dell'app. Serve un'organizzazione attiva.
- Gli amministratori sono avvisati due volte: quando parte l'invito, così possono ancora revocarlo da «Persone», e quando la persona entra. In chat vale la fascia di silenzio; l'email parte subito.
- L'avviso dice chi è invitato e che l'invito viene dal gestore di SinfonIA, senza il nome di chi l'ha mandato.
- L'indirizzo di un Tecnico, proprio o di un collega, è rifiutato. Vale anche per il primo amministratore di un'organizzazione nuova.
- Un Tecnico potrebbe usare un suo secondo indirizzo: il programma non può saperlo, e per questo c'è l'avviso.
- Riceve l'avviso chi può gestire l'organizzazione; non un amministratore con un ruolo su misura che glielo toglie. È la regola di tutti gli avvisi.
- Gli inviti che l'azienda manda da sé restano come prima.
- Nessuna modifica al database.

### A3-4 Accesso di assistenza
1. Titolare o Tecnico chiede l'accesso: azienda, motivo, parti da vedere, durata.
2. Un amministratore dell'azienda accetta, riduce o rifiuta.
3. L'accesso è in sola lettura, con un avviso sempre visibile, e finisce da solo.
4. L'azienda può chiuderlo in ogni momento e vede chi ha guardato che cosa e quando.
- Usa lo stesso controllo delle deleghe, già provato in A2. Le prove di isolamento valgono anche per questo accesso.

**Ordine:** A3-1 e A3-2 si installano insieme, così i nuovi ruoli non restano mai senza secondo fattore. Poi A3-3 e A3-4.

## Modifiche al database, da approvare a parte

| Passo | Modifica |
|---|---|
| A3-1 | Un valore nuovo per il ruolo di piattaforma; vincolo «un solo Titolare» |
| A3-2 | Tabella del secondo fattore, tabella dei codici di recupero, data della verifica nella sessione |
| A3-4 | Tabella delle richieste di assistenza e tabella di ciò che è stato consultato (solo aggiunte) |

Serve anche una nuova chiave segreta sul server. Se si perde, il secondo fattore va attivato di nuovo.
Nessuna libreria nuova: il calcolo dei codici usa le funzioni del server e per il QR c'è già una libreria nella dashboard.

### Dettaglio di A3-1 e A3-2

```sql
-- A3-1, prima migrazione: il ruolo del Titolare.
-- Il valore che c'è già, PLATFORM_ADMIN, diventa il Tecnico: nessuna riga cambia.
ALTER TYPE "PlatformRole" ADD VALUE 'PLATFORM_OWNER';

-- A3-1, seconda migrazione: un solo Titolare, garantito dal database.
CREATE UNIQUE INDEX "user_one_platform_owner"
  ON "user" ("platform_role") WHERE "platform_role" = 'PLATFORM_OWNER';

-- A3-2: il secondo fattore di una persona.
CREATE TABLE "platform_second_factor" (
  "user_id"          UUID PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE,
  "secret_encrypted" TEXT NOT NULL,           -- cifrato con la chiave del server
  "confirmed_at"     TIMESTAMPTZ,             -- vuoto finché non è attivato
  "last_used_step"   BIGINT,                  -- un codice vale una volta sola
  "failed_attempts"  INTEGER NOT NULL DEFAULT 0,
  "locked_until"     TIMESTAMPTZ,
  "created_at"       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A3-2: i codici di recupero, solo la loro impronta.
CREATE TABLE "platform_recovery_code" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    UUID NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "code_hash"  TEXT NOT NULL UNIQUE,
  "used_at"    TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "platform_recovery_code_user_id_idx" ON "platform_recovery_code" ("user_id");

-- A3-2: quando la sessione ha superato il secondo fattore.
ALTER TABLE "session" ADD COLUMN "second_factor_at" TIMESTAMPTZ;
```

Sono solo aggiunte: nessun dato esistente cambia o si cancella, e la versione precedente del programma continua a funzionare finché il Titolare non è impostato. Per tornare indietro si toglie prima il ruolo del Titolare, poi tabelle, indice e colonna. Il valore aggiunto al ruolo resta, senza effetto.

### Dettaglio di A3-4

Approvato il 01/01/2027 con le scelte consigliate. Nel menu si chiama «Accesso di SinfonIA»: «Assistenza» è già la pagina delle richieste dei collaboratori agli operatori.

**Come funziona**

1. Dalla pagina dell'organizzazione, in console, il Titolare o un Tecnico sceglie parti e durata, scrive il motivo e conferma con un codice dell'app.
2. Gli amministratori che possono dare deleghe ricevono un avviso per email e in chat. Uno di loro risponde dalla dashboard: accetta, toglie parti, accorcia o rifiuta.
3. Le ore partono da quando si accetta. In console appare una fascia sempre visibile con azienda, parti e tempo rimasto; nella dashboard gli amministratori vedono una fascia con «Chiudi l'accesso».
4. Ogni lettura è scritta prima di mostrare i dati: se non si riesce a scriverla, non si mostra nulla.
5. Alla fine l'azienda ritrova nella stessa pagina chi ha guardato, che cosa e quando.

**Che cosa si vede**

| Sì | No |
|---|---|
| Le parti già previste dalle deleghe: pratiche, archivio (solo l'elenco), profilo, terreni, PAC, bandi, rifiuti, HACCP, cantina, accise, registri | File, foto e testo letto dai documenti |
| | Esportazioni, dossier e pacchetti |
| | Note interne e commenti delle pratiche |
| | Persone dell'azienda, ruoli, deleghe |

I nomi che stanno dentro un dato, per esempio chi ha fatto una rilevazione, restano visibili: l'azienda lo legge prima di accettare.

**Regole del server**

- Il controllo si rifà a ogni richiesta: accesso attivo, ora non passata, parte concessa, organizzazione attiva, ruolo in console ancora valido, secondo fattore nelle ultime 8 ore.
- Vale solo per chi l'ha chiesto: un altro Tecnico fa la sua richiesta.
- Le pagine della console sono un elenco scritto a mano di sole letture. Una prova fallisce se ne compare una che scrive, scarica o manca dal registro.
- La checklist PAC oggi si aggiorna mentre la si apre: con l'assistenza si legge com'è, senza aggiornarla.
- Nessuno accetta la propria richiesta, nemmeno il Titolare nella sua azienda.
- Una delega spenta o scaduta non c'entra: l'assistenza non passa dalle deleghe dell'azienda, ne riusa le letture e le prove.

**Tabelle**

```sql
-- La richiesta di accesso, la risposta dell'azienda e la chiusura.
CREATE TYPE "PlatformAccessStatus" AS ENUM
  ('PENDING', 'ACTIVE', 'REFUSED', 'WITHDRAWN', 'EXPIRED', 'CLOSED');

CREATE TABLE "platform_access" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"          UUID NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "requested_by"    UUID NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "reason"          TEXT NOT NULL,
  "requested_parts" TEXT[] NOT NULL,
  "requested_hours" INTEGER NOT NULL,
  "status"          "PlatformAccessStatus" NOT NULL DEFAULT 'PENDING',
  "answer_by"       TIMESTAMPTZ NOT NULL,            -- dopo, la richiesta decade
  "decided_by"      UUID REFERENCES "user"("id") ON DELETE SET NULL,
  "decided_at"      TIMESTAMPTZ,
  "granted_parts"   TEXT[] NOT NULL DEFAULT '{}',
  "valid_until"     TIMESTAMPTZ,
  "closed_by"       UUID REFERENCES "user"("id") ON DELETE SET NULL,
  "closed_at"       TIMESTAMPTZ,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "platform_access_hours" CHECK ("requested_hours" BETWEEN 1 AND 24),
  CONSTRAINT "platform_access_parts" CHECK (cardinality("requested_parts") > 0),
  -- L'azienda può ridurre, mai allargare.
  CONSTRAINT "platform_access_reduced" CHECK ("granted_parts" <@ "requested_parts"),
  -- Nessuno accetta la propria richiesta.
  CONSTRAINT "platform_access_consent" CHECK ("decided_by" IS DISTINCT FROM "requested_by"),
  -- Attivo solo con una risposta, almeno una parte e una fine entro le ore chieste.
  CONSTRAINT "platform_access_active" CHECK ("status" <> 'ACTIVE' OR COALESCE(
    cardinality("granted_parts") > 0
    AND "valid_until" > "decided_at"
    AND "valid_until" <= "decided_at" + make_interval(hours => "requested_hours"), false))
);
CREATE INDEX "platform_access_org_id_status_idx" ON "platform_access" ("org_id", "status");
CREATE INDEX "platform_access_requested_by_idx" ON "platform_access" ("requested_by");
-- Una sola richiesta in attesa per persona e azienda.
CREATE UNIQUE INDEX "platform_access_one_pending"
  ON "platform_access" ("org_id", "requested_by") WHERE "status" = 'PENDING';

-- Ciò che è stato consultato: una riga per ogni lettura, mai i dati letti.
-- Senza chiavi esterne, come il registro della piattaforma: resta anche dopo.
CREATE TABLE "platform_access_view" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "access_id"  UUID NOT NULL,
  "org_id"     UUID NOT NULL,
  "user_id"    UUID NOT NULL,
  "part"       TEXT NOT NULL,
  "action"     TEXT NOT NULL,                        -- elenco o scheda
  "object_id"  UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "platform_access_view_access_id_idx" ON "platform_access_view" ("access_id", "created_at");
CREATE INDEX "platform_access_view_org_id_idx" ON "platform_access_view" ("org_id", "created_at");

CREATE FUNCTION platform_access_view_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'platform_access_view: % is not allowed (immutable log)', TG_OP;
END $$;
CREATE TRIGGER "platform_access_view_immutable"
  BEFORE UPDATE OR DELETE ON "platform_access_view"
  FOR EACH ROW EXECUTE FUNCTION platform_access_view_immutable();
```

Due tabelle nuove, nessuna riga esistente cambia. La versione precedente del programma continua a funzionare. Per tornare indietro si eliminano le due tabelle, la funzione e il tipo. Le tabelle sono state provate sul database di prova il 01/01/2027, annullando tutto alla fine: le regole scritte nel database rifiutano una parte non chiesta, più ore di quelle chieste, chi si accetta da solo e ogni modifica al registro.

**Due parti, due PR**

| Parte | Contenuto |
|---|---|
| A3-4a | Tabelle, richiesta, risposta, chiusura, avvisi, fasce, registro; lettura di pratiche e archivio |
| A3-4b | Lettura di profilo, terreni, PAC, bandi, rifiuti, HACCP, cantina, accise e registri |

Si installano insieme sullo staging.

In A3-4b ogni parte è un elenco di titoli, colonne e parole scelto a mano nel server: ciò che si aggiungerà a un modulo non compare da solo. Restano fuori anche le note e chi ha fatto che cosa. Il nome di una pratica compare in un'altra parte solo se l'azienda ha aperto anche le pratiche; i titoli dei documenti mai. L'azienda può aprire solo le parti del suo settore che ha accese.

**Scelte di A3-4**

| # | Domanda | Approvato | Alternativa scartata |
|---|---|---|---|
| 1 | Chi risponde per l'azienda? | Basta un amministratore che può dare deleghe; gli altri sono avvisati | Servono due amministratori |
| 2 | Quanto resta in attesa una richiesta? | 3 giorni, poi decade | 7 giorni |
| 3 | L'azienda vede chi chiede? | Sì: email e ruolo, nella richiesta e nel registro | Solo «gestore di SinfonIA» |
| 4 | Si risponde anche dalla chat? | No: in chat arriva l'avviso, si risponde dalla dashboard | Anche dalla Mini App |
| 5 | Il Titolare sa degli accessi dei Tecnici? | Sì: email quando un accesso parte, e tutto nel registro | Solo nel registro |
| 6 | Quanto si conserva il registro delle letture? | Nessuna cancellazione automatica, finché non si decide per tutti i registri | Una durata già adesso |

## La chiave del secondo fattore

`PLATFORM_FACTOR_KEY`, 32 byte in base64 o esadecimale, solo nel file di configurazione del server. La crea e la conserva il Titolare, separata dai backup.

| Caso | Che cosa succede |
|---|---|
| Manca | Nessuno entra nella console. Il resto di SinfonIA funziona |
| È cambiata o persa | I codici non sono più riconosciuti: si azzera l'app di ognuno dal server e la si attiva di nuovo |

Per azzerarla dal server: `npm run platform:admin -- --reset-factor <email>`.

## Passaggio dei gestori di oggi

- Chi oggi è amministratore della piattaforma diventa Tecnico.
- Il Titolare si imposta sul server, con l'email che indichi tu.
- Al primo ingresso ognuno attiva l'app di autenticazione.
- Il recupero dal server resta sempre possibile, quindi nessuno rimane chiuso fuori.

## Scelte approvate

| # | Domanda | Approvato | Alternativa scartata |
|---|---|---|---|
| 1 | Quanto dura l'ingresso in console? | 8 ore, poi di nuovo il secondo fattore; un nuovo codice per ogni azione critica | 12 ore come oggi |
| 2 | Che cosa succede se si perde il telefono? | 10 codici di recupero. Per il Tecnico interviene il Titolare; per il Titolare solo il server | Recupero via email: più comodo, molto più debole |
| 3 | Il Tecnico può avere un ruolo in un'azienda cliente? | No: account dedicato, senza aziende | Sì, ma non come amministratore |
| 4 | Il Titolare può avere un ruolo nella propria azienda? | Sì, ma le due aree restano separate | Account dedicato anche per lui |
| 5 | Quanti Tecnici? | Fino a 3 | Uno solo |
| 6 | Quanto dura l'assistenza? | 4 ore di base, al massimo 24 | Fino a 7 giorni |
| 7 | Con l'assistenza si scaricano file? | No: si consultano dati ed elenchi, non si aprono né si scaricano documenti | Documenti solo se l'azienda lo sceglie ogni volta |
| 8 | Emergenza senza consenso? | Non prevista: si lavora con i log e si chiede il consenso | Accesso del solo Titolare con avviso immediato |

## Quando A3 è finita

- Il Tecnico non entra nell'area del Titolare, nemmeno chiamando il server direttamente.
- Nessuno può darsi un ruolo da solo né cambiare il Titolare dall'app.
- Senza secondo fattore la console non risponde.
- Senza consenso valido nessun dato aziendale è leggibile dalla console. Con il consenso si vede solo la parte scelta e non si cambia nulla.
- Nomine, accessi e consultazioni sono nei registri.
- Le prove controllano anche che chi ha il diritto riesca.

## Limite da conoscere

Chi ha le chiavi del server può superare le regole dell'app. Per questo le chiavi restano al Titolare e l'accesso al server va tenuto separato dal ruolo di Tecnico.
