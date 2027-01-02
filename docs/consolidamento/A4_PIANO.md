# A4 – Ruoli pronti, aree, moduli per persona ed esportazioni

Stato: **approvato il 01/01/2027** con le sette scelte consigliate. Base: main `ab3fb87`, uguale allo staging.

Attua le scelte già approvate il 29 e il 30/12/2026: modelli di ruolo sui tre ruoli di base, un solo concetto di «area», moduli per persona con i ruoli su misura, esportazione dei moduli separata dalla lettura, menu secondo i permessi.

## Da dove si parte

| Tema | Oggi |
|---|---|
| Ruoli | Tre di base. Un ruolo su misura può solo togliere o restringere |
| Modelli pronti | Quattro: Agronomo, Revisore del quaderno, Auditor, Sola lettura. Uguali per ogni tipo di organizzazione |
| Invito | Si sceglie solo il ruolo di base. Il ruolo su misura si dà dopo: nel frattempo la persona ha tutto il ruolo di base |
| Moduli per persona | Il server e il menu «Settore» rispettano il ruolo su misura. Il menu Amministrazione e una quarantina di punti delle pagine guardano il ruolo di base: mostrano voci o pulsanti che poi il server rifiuta |
| Limiti possibili | Proprie, assegnate (solo pratiche, allegati, commenti), tutta l'organizzazione. Nessuna sede, settore o territorio |
| Esportare | Le pratiche hanno un permesso. Registri, rifiuti, HACCP, cantina, accise ed elenco dell'archivio seguono la lettura |

## I passi

Ogni passo è una PR con le sue prove. Push, unione, installazione e modifiche al database si approvano a parte.

### A4-1 Menu e pagine secondo i permessi
- Voci di menu, pulsanti e riquadri guardano il permesso, non il ruolo: dashboard, web app e Mini App.
- Un modulo che la persona non può leggere non compare in menu, Home, ricerca e avvisi, e dal bot riceve il solito rifiuto.
- Una prova vieta nuovi controlli sul ruolo nelle pagine, come già accade nel server. Un'altra apre le pagine con ruoli ridotti e controlla che nulla di ciò che si vede venga rifiutato.
- Nessun permesso cambia. Nessuna modifica al database.
- Com'è fatto: `GET /auth/me` dice per ogni permesso fin dove arriva (`scopes`: proprie, assegnate, tutte). Le pagine lo chiedono con `allows`, `allowsOthers` e `allowsAll` in `web/src/api/client.ts` e `mobile/src/api/practices.ts`. Il ruolo resta solo nei nomi da mostrare e con un server più vecchio.
- Prove: `tests/pages-permissions.rules.test.ts` (divieto), `tests/reduced-roles.a4.test.ts` (Home, riepilogo, avvisi), `web/e2e/roles.spec.ts` (undici ruoli aprono ogni voce del menu e la Mini App: nessun «non permesso»).

### Correzione tra A4-1 e A4-2: «solo le proprie»
- In un ruolo su misura «solo le proprie» ora vale anche per cambiare stato alle pratiche, assegnarle, scegliere per chi sono aperte e gestire le scadenze: sulle cose degli altri la risposta è «non trovato». Dashboard, bot e assistente seguono la stessa regola. Una scadenza è propria quando riguarda la persona; chi gestisce solo le proprie le aggiunge per sé.
- Ciò che è di tutta l'organizzazione (persone, impostazioni, registro attività, rete, adesioni, deleghe da concedere, comunicazioni, richieste di assistenza) si dà intero o non si dà: la scheda del ruolo non propone più «solo le proprie» e il server lo rifiuta.
- Prova: `tests/own-scope.a4.test.ts`. Nessuna modifica al database.

### A4-2 Esportare è un permesso a parte
- Un permesso «esporta» per ogni modulo e per l'elenco dell'archivio. Nella scheda del ruolo è una casella accanto a «legge» e «scrive».
- Conta come esportazione anche il dossier HACCP per i controlli. I pacchetti PAC conservano le loro regole.
- Amministratori e operatori continuano a esportare come oggi. Anche le deleghe non cambiano: hanno già l'operazione «esportare».
- L'Auditor non esporta più nemmeno i moduli, come già dice la sua descrizione.
- I ruoli su misura esistenti ricevono «esporta» dove oggi leggono: per chi li ha non cambia nulla.
- Non sono esportazioni, e restano con la lettura: aprire un singolo documento o il PDF di una singola scheda.
- Database: nessuna tabella; si aggiungono i nuovi permessi ai ruoli su misura già salvati.

Precisazioni fatte scrivendo il codice:
- Il permesso vale insieme alla lettura: un ruolo che esporta ciò che non legge è rifiutato, e un'esportazione non contiene mai più di ciò che la persona legge.
- Il dossier di rendicontazione dei bandi ha il suo permesso; i collaboratori lo conservano, perché la scelta 3 riguarda solo rifiuti, cantina e accise.
- Un ruolo su misura costruito su «Collaboratore» segue la scelta 3: non riceve l'esportazione di rifiuti, cantina e accise.
- Modelli: l'Agronomo esporta il quaderno; Revisore del quaderno, Auditor e Sola lettura non esportano. I ruoli già creati da un modello restano come sono.
- Prova: `tests/export-permission.a4.test.ts`.

### A4-3 Modelli per tipo di organizzazione e ruolo nell'invito
- Nell'invito, per email o Telegram, si sceglie subito anche il ruolo su misura: la persona entra già con i suoi limiti.
- «Nuovo ruolo» propone i modelli del proprio tipo di organizzazione. Un modello si può rinominare e cambiare; nessuno è assegnato da solo.
- La scelta dei moduli diventa una tabella semplice: modulo per modulo, «non vede», «legge», «scrive», «esporta».
- Database: una colonna facoltativa nell'invito per il ruolo su misura.

Precisazioni fatte scrivendo il codice:
- L'invito accetta solo un ruolo della stessa organizzazione, costruito sul ruolo di base scelto. Lo controlla anche il database. Chi ha un ruolo limitato può invitare solo con ruoli che stanno dentro il suo.
- I limiti valgono in ogni modo di entrare: pagina dell'invito, link Telegram, codice chiesto dalla chat.
- Chi fa già parte dell'organizzazione con lo stesso ruolo di base, o uno superiore, non perde nulla accettando un invito. Chi sale di ruolo entra con il ruolo su misura dell'invito.
- Un ruolo non si elimina finché un invito aperto lo assegna: prima si revoca l'invito.
- Gli inviti mandati dalla console e dagli import restano senza ruolo su misura.
- Auditor e Sola lettura sono proposti a tutti. Agronomo e Revisore del quaderno solo ad aziende e cooperative che possono avere il quaderno di campagna. Chi ha tipo «altro» vede i modelli dell'azienda. I ruoli già creati non cambiano.
- Chi lavora, e non solo legge, può anche usare l'assistente e chiedere aiuto. Chi scrive le comunicazioni pubblica anche i bandi: è lo stesso permesso di oggi.
- Le pratiche assegnate si leggono e si commentano; lo stato si cambia solo su quelle proprie, come già oggi nei ruoli su misura.
- Il Direttore di cooperativa parte da «Amministratore» senza persone, adesioni, deleghe da concedere e impostazioni.
- Nella tabella dei moduli «scrive» ed «esporta» comprendono «legge»; «di chi» vale per tutta la riga.
- Corretto un caso di A4-2: l'elenco dell'archivio chiede «esporta» anche a chi legge solo i propri documenti.
- Prova: `tests/templates-invites.a4.test.ts`.

### A4-4 Aree
Un'area è un nome che l'organizzazione crea da sé: «Sede di Udine», «Settore edilizia», «Reparto produzione», «Carnia».

- **Persone:** a ognuna si possono dare una o più aree.
- **Cose:** pratiche, documenti, scadenze, sedi dei rifiuti, stabilimenti HACCP, cantine e imprese aderenti possono stare in un'area. Ciò che sta dentro una sede, uno stabilimento o una cantina ne segue l'area.
- **Ruolo:** accanto a «proprie», «assegnate» e «tutta l'organizzazione» arriva «le sue aree», permesso per permesso. Solo chi ha un ruolo con questo limite è ristretto: per tutti gli altri non cambia nulla.
- **Se manca qualcosa, si vede meno:** chi è limitato ma non ha aree vede solo le cose proprie. Dove un modulo non conosce le aree, «le sue aree» non si può scegliere.
- Chi è limitato può mettere le cose solo nelle proprie aree. Se ne ha una sola, le nuove pratiche ci finiscono da sole.
- Un'area si archivia, non si cancella. Gli spostamenti restano nel registro attività.
- Elenchi, ricerche, numeri, esportazioni, avvisi, bot e assistente seguono lo stesso limite.

Si divide in due PR, installate insieme:
- **A4-4a:** tabelle, pagina «Aree», persone, pratiche, archivio, scadenze.
- **A4-4b:** rifiuti, HACCP, cantina, imprese aderenti, comunicazioni e modelli con le aree.

Le tabelle arrivano in un dettaglio a parte, da approvare prima di scrivere il codice, come per A3-4.

Fuori da A4-4: terreni, PAC, bandi, accise e registri restano per tutta l'azienda, da dare o togliere interi.

## I modelli

L'amministratore resta com'è in ogni organizzazione. «(aree)» indica i modelli che arrivano con A4-4.

| Organizzazione | Modello | Che cosa può fare |
|---|---|---|
| Azienda | Responsabile (aree) | Lavora su pratiche, archivio e scadenze delle sue aree |
| | Ufficio amministrativo | Pratiche, archivio, scadenze, accise e rifiuti, con esportazione |
| | Operatore di reparto | Registri e HACCP, pratiche proprie o assegnate |
| | Lettore / revisore | Legge tutto ciò che legge un operatore, non scrive e non esporta |
| | Agronomo, Revisore del quaderno, Auditor, Sola lettura | I quattro di oggi |
| Associazione di categoria, associazione, consorzio | Responsabile territoriale (aree) | Imprese associate e attività del suo territorio; nessun dato privato delle imprese |
| | Responsabile di settore (aree) | Come sopra, per settore |
| | Funzionario / consulente | Pratiche proprie o assegnate; aziende che l'hanno delegato |
| | Operatore di sportello | Richieste di assistenza, comunicazioni, pratiche proprie o assegnate |
| CAA | Responsabile operativo | Pratiche e aziende assistite con delega, comunicazioni, bandi pubblicati |
| | Operatore CAA | Aziende assistite per cui è nominato e approvato, pratiche proprie o assegnate |
| Cooperativa | Direttore | Lavora su tutto tranne persone, deleghe e impostazioni |
| | Responsabile di settore (aree) | Le sue aree |
| | Socio lavoratore | Le proprie attività, i registri che compila |
| | Socio non lavoratore | Solo comunicazioni e documenti propri |
| Rete d'imprese | Coordinatore | Statistiche aggregate, comunicazioni, bandi pubblicati, pratiche della rete |
| Studio professionale | Professionista | Aziende che l'hanno delegato, pratiche proprie o assegnate |
| | Segreteria | Archivio, scadenze, richieste di assistenza |

**Non sono ruoli di una persona:** impresa associata, socia o aderente sono organizzazioni, con i propri dati. Il consulente esterno resta una delega.

**Rimandati:** responsabile di progetto, referente commerciale e collaboratore di progetto aspettano i progetti di rete; la cooperativa con imprese socie è in A5.

## Scelte approvate

| # | Domanda | Approvato | Alternativa scartata |
|---|---|---|---|
| 1 | Chi è limitato alle aree vede ciò che non ha un'area? | No, solo se è suo o assegnato a lui. Lo vede chi non ha limiti, che può assegnarlo | Sì: più comodo all'inizio, ma basta dimenticare l'area per mostrarlo a tutti |
| 2 | Quante aree per una cosa? | Una sola | Più di una: più flessibile, ma è meno chiaro chi vede che cosa |
| 3 | I collaboratori esportano interi rifiuti, cantina e accise, che oggi leggono? | No. Esportano i propri registri e le proprie pratiche. È un accesso che si toglie | Sì, come oggi |
| 4 | I ruoli su misura esistenti conservano l'esportazione dove oggi leggono? | Sì: nessuno perde nulla senza saperlo | No: si riassegna a mano |
| 5 | Un operatore di associazione o rete può vedere l'elenco delle imprese aderenti? | Sì: nome, stato e area, senza contatti né altri dati. Serve al responsabile territoriale; chi ha un ruolo su misura di oggi non lo riceve. È un permesso in più | No: il responsabile territoriale dovrebbe essere un amministratore ridotto |
| 6 | «Ufficio del personale», cioè chi gestisce le persone senza vedere il resto? | Non ora. Contrasta con la regola «nessuno dà più di quanto ha»: servirebbe un invito proposto dall'ufficio e approvato da un amministratore | Aggiungerlo in A4 con un passo proprio |
| 7 | In che ordine? | A4-1, A4-2, A4-3, A4-4 | Prima le aree, se ti servono subito |

## Prove

- Ogni ruolo pronto è provato su ogni operazione del server: fa ciò che dice la sua riga e nient'altro.
- Per le aree: due aree della stessa azienda con oggetti veri. Chi è di un'area non vede, non cerca, non conta, non esporta e non riceve avvisi sull'altra; chi ne ha il diritto riesce.
- Chi non ha limiti di area riceve le stesse risposte di prima.
- Controprova: si toglie una protezione alla volta e una prova deve accorgersene.
- Aggiornata la matrice `A1_MATRICE_ACCESSI.md` a ogni passo.

## Quando A4 è finita

- Nulla di ciò che una persona vede nelle pagine le viene poi rifiutato per mancanza di permesso.
- Una persona invitata entra già con il suo ruolo.
- Chi può leggere un modulo non può esportarlo se non gli è concesso.
- Chi è limitato a un'area vede solo quella, su ogni canale.
- Nessuna persona già presente perde o guadagna accessi, salvo quanto deciso alle scelte 3 e 5.
