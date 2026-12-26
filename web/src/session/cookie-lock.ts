/**
 * One request at a time on the login cookie, among all the windows of this browser (SinfonIA
 * Mobile M8). Every renewal replaces the refresh token, and an old one presented again looks
 * stolen: the server closes the session. Two windows renewing in the same instant would do just
 * that, so each waits for the other's answer, which carries the new cookie.
 *
 * The dashboard (web/) and SinfonIA Mobile (mobile/) share the cookie: the same file is in both,
 * with the same name of the lock (tests/mobile-m8.session.test.ts).
 */
export const COOKIE_LOCK = 'sinfonia-session-cookie';

let queue: Promise<unknown> = Promise.resolve();

export function withCookieLock<T>(run: () => Promise<T>): Promise<T> {
  // Absent in old browsers and in pages without HTTPS.
  const locks = (navigator as { locks?: LockManager }).locks;
  if (locks) return locks.request(COOKIE_LOCK, run) as Promise<T>;
  // At least the requests of this window wait for each other.
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
