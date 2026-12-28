import { useEffect, useState } from 'react';

/**
 * Una versione nuova mentre l'app è aperta (M11, scelta 2a). I file hanno il contenuto nel nome:
 * se la pagina del server ne nomina altri, l'app è cambiata. Non serve il service worker.
 */
const CHECK_EVERY_MS = 30 * 60_000;
/** Tornando nell'app più volte in pochi minuti si chiede una volta sola. */
const CHECK_AGAIN_MS = 5 * 60_000;

const FILE = /assets\/[\w.-]+\.(?:js|css)/g;

/** I file di programma e di stile nominati da una pagina, in ordine. */
export function filesOf(html: string): string {
  return [...new Set(html.match(FILE) ?? [])].sort().join(' ');
}

function filesInUse(): string {
  const used = document.querySelectorAll(
    'script[type="module"][src], link[rel="stylesheet"][href]',
  );
  return filesOf(
    [...used].map((el) => el.getAttribute('src') ?? el.getAttribute('href')).join(' '),
  );
}

export function useNewVersion(): boolean {
  const [found, setFound] = useState(false);
  useEffect(() => {
    const mine = filesInUse();
    // In sviluppo i file non hanno il contenuto nel nome: non c'è niente da confrontare.
    if (!mine || found) return;
    let checkedAt = Date.now();
    let stopped = false;
    const check = async () => {
      checkedAt = Date.now();
      try {
        const response = await fetch(import.meta.env.BASE_URL, { cache: 'no-store' });
        if (!response.ok) return;
        const theirs = filesOf(await response.text());
        if (!stopped && theirs && theirs !== mine) setFound(true);
      } catch {
        /* senza rete si riprova la prossima volta */
      }
    };
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - checkedAt > CHECK_AGAIN_MS) void check();
    };
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void check();
    }, CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', back);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [found]);
  return found;
}
