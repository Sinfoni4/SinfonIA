# SinfonIA Mobile M10e: «Dati raccolti» nella dashboard

Stato: **approvato il 28/12/2026 con le scelte consigliate (1a-6a)**; M10e-1 unita e installata su staging il 28/12/2026; M10e-2 scritta. Origine: scelte 5a e 6a di `docs/mobile/PIANO_M10D.md`. Viene prima di M11. Punto di partenza: main `69e3ca1`.

## Obiettivo
Chi è sul lavoro registra dal telefono. Il responsabile apre una sola pagina della dashboard e risponde a tre domande:
1. **Che cosa è arrivato**, da chi, in quale modulo.
2. **Che cosa manca** o aspetta lui.
3. Per chi segue più aziende con una delega: **a che punto è ciascuna**.

La pagina raccoglie e porta al posto giusto. Correzioni, approvazioni ed esportazioni restano nei moduli.

## Che cosa c'è già
| Pagina | Che cosa dice | Che cosa non dice |
|---|---|---|
| **Home** | Pratiche, scadenze, documenti da controllare | Nulla dei registri né dei moduli |
| **Pagine dei moduli** | Le voci di un modulo, con chi le ha scritte | Bisogna aprirle una a una |
| **Da verificare** | Documenti da controllare | Voci da approvare, fatture, controlli |
| **Attività** | Ogni evento, solo per gli amministratori | È un registro tecnico: non dice che cosa manca |
| **Il lavoro sulle aziende** | Le campagne PAC delle aziende assistite, solo per i CAA | Gli altri moduli; reti, associazioni e cooperative non ce l'hanno |

**Che cosa è registrato oggi nel database**
- **Chi e quando**: in tutti i moduli da mostrare.
- **Da dove** (telefono, Mini App, dashboard): solo nei sette registri. L'archivio ha una provenienza sua. HACCP, rifiuti, accise e cantina non lo registrano: per le voci già scritte non si può ricostruire.
- **Il nome della persona**: SinfonIA conosce solo l'email.

## Che cosa si vede
**1. Da completare**: una riga per tipo, con il numero e il collegamento. Dove non c'è nulla la riga non compare.

| Modulo | Che cosa manca |
|---|---|
| Quaderno di campagna | Bozze, voci incomplete con il motivo, voci da approvare |
| HACCP | Controlli attesi e non fatti, non conformità aperte |
| Rifiuti | Quarte copie non arrivate, depositi vicini al limite |
| Rimborso accise | Fatture da rivedere, mezzi da confermare, km del trimestre mancanti |
| Campagne PAC | Richieste senza risposta, anomalie aperte |
| Archivio | Documenti da controllare |

I conti sono quelli che i moduli fanno già, così la pagina e il modulo non si contraddicono. Per gli altri sei registri, la cantina e i terreni non esiste una regola che dica che cosa manca: la pagina non la inventa.

**2. Arrivati**: elenco dal più recente con giorno, modulo, che cosa, chi, stato. Filtri per periodo (7, 30, 90 giorni), modulo e persona. Un clic apre il modulo. Le voci annullate si riconoscono.

**3. Aziende che seguo**: per chi ha ricevuto deleghe, una riga per azienda con ciò che manca e la data dell'ultimo dato arrivato, solo per i moduli compresi nella delega.

## Scelte da approvare
La **a** è quella consigliata.

| # | Domanda | Opzioni |
|---|---|---|
| 1 | Che cosa entra in «Arrivati»? | **a)** I sette registri, HACCP, rifiuti, accise, cantina e i documenti dell'archivio. Pratiche, terreni, PAC e bandi restano nelle loro pagine: sono lavoro d'ufficio, non dati raccolti sul campo. **b)** Anche le pratiche. **c)** Solo i sette registri |
| 2 | Chi apre la pagina? | **a)** Amministratori e operatori, ognuno per i soli moduli che può già leggere per intero. Il collaboratore continua a vedere le sue voci nei moduli. **b)** Solo gli amministratori |
| 3 | Si contano le voci per persona? | **a)** No: accanto a ogni voce c'è chi l'ha scritta e si può filtrare, ma niente totali né classifiche. **b)** Sì, una tabella per persona: può diventare un controllo a distanza dei dipendenti (art. 4 dello Statuto dei lavoratori), da vedere prima con il consulente del lavoro |
| 4 | Si mostra da dove è arrivata la voce? | **a)** Solo nei sette registri, dove è già registrato, e la provenienza dei documenti. Nessuna migrazione. **b)** In tutti i moduli: una migrazione su più tabelle, e vale solo per le voci nuove |
| 5 | Che cosa vede chi segue più aziende? | **a)** Per azienda, ciò che manca e l'ultimo arrivo, nei moduli delle deleghe che può usare; per le singole voci si apre il modulo tramite la delega. **b)** Un elenco unico con le voci di tutte le aziende: più comodo, ma mescola i dati di aziende diverse e mostra insieme le email dei loro dipendenti |
| 6 | Esportazione | **a)** Non ora: ogni modulo ha già la sua. **b)** Un CSV di «Arrivati» |

## Regole che non cambiano
- **D3 e D4**: senza delega, associazione, cooperativa e rete vedono solo le statistiche aggregate da almeno 5 aziende. L'associato senza delega non compare in «Aziende che seguo», nemmeno con il nome.
- La delega vale per la persona indicata e approvata dall'azienda, non per tutta l'associazione. Scaduta o revocata, l'azienda sparisce dalla pagina.
- La lettura tramite delega resta nell'attività dell'azienda, una volta al giorno, come già fa «Il lavoro sulle aziende».
- Un modulo spento o non leggibile non compare. Decide il server, non la pagina.
- Nell'attività e nei log non finiscono i contenuti delle voci.

## Fasi
Ogni fase è una PR, con i suoi via libera per push, unione e installazione.

**M10e-1: la propria organizzazione**
- Voce di menu «Dati raccolti» nel gruppo «Lavoro», con «Da completare» e «Arrivati».
- In Home una riga con quante cose sono da completare, che porta alla pagina.

**M10e-2: le aziende con delega**
- «Aziende che seguo» nella stessa pagina, per ogni tipo di organizzazione che ha ricevuto deleghe.
- «Il lavoro sulle aziende» dei CAA resta com'è, con un collegamento fra le due pagine.

## Come
- Un servizio nuovo di sola lettura sul server e due o tre percorsi di lettura. Nessuna scrittura, nessuna copia dei dati, nessuna libreria nuova.
- Nessuna migrazione prevista. Se con molti dati l'elenco è lento serviranno indici, quindi una piccola migrazione: lo misuro in M10e-1 con 10.000 voci di prova e te lo dico prima.
- «Arrivati» si ordina per quando la voce è stata scritta; accanto c'è il giorno a cui si riferisce, che può essere precedente.
- Se la parte di un modulo non si legge, le altre si vedono e quella dice l'errore.
- Web app, Mini App e bot non cambiano.

## Limiti da sapere
- Si vede l'email, non nome e cognome. Aggiungere il nome alle persone è un lavoro a sé.
- La pagina non può dire che un collaboratore «non ha registrato nulla» se nessuna regola prevede che dovesse farlo. Lo può dire solo dove c'è una frequenza o una scadenza, come in HACCP o nei km.
- L'elenco non si aggiorna da solo: si ricarica aprendo la pagina o tornandoci.

## Finito quando
Una voce scritta dal telefono compare in «Arrivati» con chi l'ha scritta; una bozza del quaderno compare in «Da completare» e sparisce quando è approvata; un collaboratore non apre la pagina nemmeno con l'indirizzo diretto; un operatore con un ruolo limitato vede solo i suoi moduli; chi ha una delega per il solo quaderno non vede nulla degli altri moduli; un'azienda associata senza delega non compare; i numeri coincidono con quelli dei moduli; a 390 px la pagina si legge senza sovrapposizioni.

## Che cosa c'è (M10e-1)
- **Pagina** «Dati raccolti» (`/dati-raccolti`), seconda voce del gruppo «Lavoro»; in Home una riga con quante cose sono da completare, solo se ce ne sono.
- **Server**: `GET /dashboard/pending` e `GET /dashboard/arrivals`, sola lettura. Entra chi legge per intero almeno un modulo; il collaboratore riceve un rifiuto. Nessuna migrazione, nessuna libreria nuova.
- **Da completare**: ogni riga apre la pagina dove si completa; per il quaderno il registro si apre già filtrato (`?revisione=DRAFT`). Le voci rettificate dopo l'approvazione hanno una riga loro. I km mancanti si contano solo nella finestra della domanda di rimborso, finché la dichiarazione non è inviata, come negli avvisi.
- **Arrivati**: 25 righe per volta, filtri nell'indirizzo. Una foto di un controllo HACCP e il file di una fattura non compaiono due volte: li racconta il loro modulo; scegliendo «Archivio» si vedono tutti i file.
- **Quarte copie**: il ritorno di un formulario non ha una riga in «Arrivati», perché il database non registra chi l'ha inserito né quando. Il FIR si vede dallo scarico.
- **Chi**: l'email di chi fa o ha fatto parte dell'organizzazione. Chi agisce con una delega compare come «Tramite delega», chi manda un file da un link come «Persona esterna».
- **Accesi solo per il telefono**: i registri accesi solo nella Mini App non sono nella dashboard; la pagina li nomina, perché non sembri che manchino dati.
- **Velocità**: con 10.000 voci, 10.000 documenti e 10.000 controlli di prova, meno di 0,1 secondi (0,33 alla prima lettura). Nessun indice da aggiungere.
- Test: `tests/mobile-m10e1.collected.test.ts`, `web/src/pages/collected-m10e1.test.tsx`. Provata in Chrome a 1280, 390, 360 e 320 px.

## Che cosa c'è (M10e-2)
- **Sezione** «Aziende che seguo» in «Dati raccolti», fra «Da completare» e «Arrivati», per ogni tipo di organizzazione. Chi non ha deleghe utilizzabili non la vede; a CAA, reti, associazioni e cooperative la pagina spiega quando compare un'azienda.
- **Server**: `GET /dashboard/followed`, con il permesso `grant.use`; il collaboratore riceve un rifiuto anche se è nominato in una delega. Nessuna migrazione, nessuna libreria nuova.
- **Per azienda**: che cosa manca, con gli stessi conti dell'azienda; data e modulo dell'ultimo arrivo; la scadenza della delega. Mai voci, titoli o persone.
- **Più deleghe della stessa azienda**: una scheda sola. Ogni modulo si apre con la delega che lo comprende (se sono due, quella che dura di più); la scadenza mostrata è la prima.
- **Non compresi**: i documenti per soli amministratori e quelli delle pratiche. I moduli delegati ma spenti nella dashboard dell'azienda sono solo nominati.
- **Attività dell'azienda**: «Accesso per delega (riepilogo dei dati raccolti)», una volta al giorno per persona e per delega usata. La stessa regola vale ora per «Il lavoro sulle aziende», che prima contava per azienda.
- **Molte aziende**: prima le 9 con qualcosa da completare, poi «Mostra tutte»; quelle senza nulla da completare stanno in un elenco richiuso. Un'azienda che non si è potuta leggere non finisce mai lì.
- **CAA**: collegamenti nei due sensi con «Il lavoro sulle aziende».
- **Velocità**: 40 aziende inventate, con 250 voci in tre su quattro, circa 1 secondo (2 alla prima lettura). Il resto della pagina non aspetta.
- Test: `tests/mobile-m10e2.followed.test.ts`, `web/src/pages/followed-m10e2.test.tsx`. Provata in Chrome a 1280, 390, 360 e 320 px.
