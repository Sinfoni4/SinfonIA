import { SinfoniaLogo } from './SinfoniaLogo';

type ScreenHeaderProps = {
  organizationName: string;
};

/** Header condiviso: organizzazione attiva a sinistra, marchio ufficiale a destra. */
export function ScreenHeader({ organizationName }: ScreenHeaderProps) {
  return (
    <header className="screen-header">
      <div className="screen-header__identity">
        <p className="screen-header__org">{organizationName}</p>
        <p className="screen-header__kicker">Organizzazione attiva</p>
      </div>
      <div className="screen-header__brand">
        <SinfoniaLogo size={36} />
        <span className="screen-header__brand-name">SinfonIA</span>
      </div>
    </header>
  );
}
