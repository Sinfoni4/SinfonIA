import { Component, type ReactNode } from 'react';

/**
 * A screen that breaks leaves this page instead of a blank one (M11), in the dashboard and in the
 * Telegram Mini App. Nothing is sent anywhere: the browser's console has the error.
 */
export class CrashGuard extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  render() {
    if (!this.state.broken) return this.props.children;
    return (
      <main className="auth">
        <section className="card auth-card" role="alert">
          <h1>Qualcosa non ha funzionato</h1>
          <p>Ricarica la pagina. Quello che avevi già salvato non si perde.</p>
          <button type="button" onClick={() => window.location.reload()}>
            Ricarica
          </button>
        </section>
      </main>
    );
  }
}
