import { useEffect, useState } from 'react';

const NEAR_BOTTOM_PX = 64;

/** Chi sta rileggendo i messaggi vecchi non va riportato in fondo. */
export function isNearConversationBottom(thread: HTMLElement, threshold = NEAR_BOTTOM_PX): boolean {
  return thread.scrollHeight - thread.scrollTop - thread.clientHeight <= threshold;
}

function keyboardInset(): number {
  const viewport = window.visualViewport;
  if (!viewport) return 0;
  return Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
}

/** Quanto spazio copre la tastiera del telefono, in pixel. */
export function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    const update = () => setInset(keyboardInset());
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  return inset;
}
