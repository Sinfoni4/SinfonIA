import { useSyncExternalStore } from 'react';

/** L'evento con cui Chrome su Android offre l'installazione; gli altri browser non ce l'hanno. */
type InstallPrompt = Event & {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

let offered: InstallPrompt | null = null;
const listeners = new Set<() => void>();
function change(next: InstallPrompt | null) {
  offered = next;
  for (const tell of listeners) tell();
}

/** Arriva poco dopo l'apertura, prima che la persona entri in Account: si ascolta da subito. */
export function listenForInstall() {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    change(event as InstallPrompt);
  });
  window.addEventListener('appinstalled', () => change(null));
}

export function useInstallPrompt(): (() => Promise<void>) | null {
  const prompt = useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    () => offered,
  );
  if (!prompt) return null;
  return async () => {
    await prompt.prompt();
    await prompt.userChoice;
    // Vale una volta sola, anche se la persona ci ripensa.
    change(null);
  };
}

/** L'app è già aperta come app, non dentro il browser. */
export function isInstalled(): boolean {
  const apple = (navigator as { standalone?: boolean }).standalone === true;
  return apple || (window.matchMedia?.('(display-mode: standalone)').matches ?? false);
}

/** Un iPad recente si presenta come un Mac, ma ha lo schermo da toccare. */
export function isApple(): boolean {
  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)
  );
}
