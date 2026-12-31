# Protezione aggiuntiva nel database (RLS): proposta

Stato: **proposta da decidere**. Niente è stato cambiato nel database.

## Di che cosa si tratta

Oggi è il programma a chiedere al database solo le righe dell'azienda giusta. PostgreSQL può fare un secondo controllo da solo, chiamato «sicurezza a livello di riga» (RLS): anche se il programma dimenticasse il filtro, il database non darebbe le righe di un'altra azienda.

È una rete di sicurezza in più. Non sostituisce i permessi per persona (collaboratore, operatore, delegato), che restano nel programma.

## Che cosa protegge già oggi

- Le prove di isolamento A2 con due aziende, su ogni operazione letta dal server.
- `tests/owner-filter.rules.test.ts`: legge tutto il programma (1418 chiamate al database) e pretende che ognuna dica di chi sono le righe. Quelle in cui non è evidente sono state riviste e scritte con il motivo; una nuova fa fallire i controlli.
- Il programma si collega con un ruolo a permessi ridotti, che non può cambiare le tabelle né riscrivere i registri.

## Che cosa comporta

- 128 tabelle hanno la colonna dell'azienda: ognuna avrebbe la sua regola. Le altre sono cataloghi comuni, accessi o righe che dipendono da un'altra tabella.
- Il programma deve dire al database per quale azienda sta lavorando, a ogni richiesta e dentro la stessa transazione: le connessioni sono condivise, quindi l'indicazione non deve restare a chi viene dopo.
- Alcuni lavori riguardano più aziende: console, promemoria programmati, invio degli avvisi, accesso con email, deleghe, reti e statistiche. Servirebbe un secondo ruolo, usato solo da questi.
- Se l'indicazione manca, il database non dà righe: un errore diventa una pagina vuota. È sicuro, ma va provato pagina per pagina.
- Il costo in velocità non è noto: va misurato prima di decidere.

## Le strade

| Strada | Vantaggi | Svantaggi |
|---|---|---|
| A. Nessuna RLS | Nessun lavoro, nessun rischio | Un solo livello di difesa, sorvegliato dalle prove |
| B. RLS sulle tabelle più delicate | Protegge pratiche, documenti, file e fatture con un lavoro contenuto | Le altre tabelle restano con la sola difesa del programma |
| C. RLS su tutte le tabelle | Protezione più ampia | Lavoro lungo; tocca tutto il programma |

## Consiglio

**Strada B, dopo A5 e prima di aprire a molte aziende vere.** A3, A4 e A5 cambiano ruoli, aree e deleghe: fare prima le regole nel database vorrebbe dire scriverle due volte.

Passi, ognuno con la sua approvazione:

1. Prova solo sul PC con pratiche, documenti, allegati e fatture, misurando la velocità prima e dopo.
2. Secondo ruolo per i lavori che riguardano più aziende.
3. Attivazione su staging dopo un backup, con il modo per spegnerla subito.
4. Decisione sulle altre tabelle, con i risultati davanti.
