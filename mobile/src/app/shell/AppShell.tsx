import { Outlet } from 'react-router';

import { BottomNav } from './BottomNav';

export function AppShell({ off }: { off?: readonly string[] }) {
  return (
    <div className="app-shell">
      <a className="gg-skip" href="#contenuto">
        Vai al contenuto
      </a>
      <div id="contenuto" className="app-shell__main">
        <Outlet />
      </div>
      <BottomNav off={off} />
    </div>
  );
}
