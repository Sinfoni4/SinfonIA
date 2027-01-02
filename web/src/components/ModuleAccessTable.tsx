import { SECTOR_LABELS, WHOLE_ONLY, type PermissionScope } from '../api/members';

import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

type Permissions = Record<string, PermissionScope>;
type Level = 'none' | 'read' | 'manage';

const LEVELS: Array<{ level: Level; title: string; label: string }> = [
  { level: 'none', title: 'Non vede', label: 'non vede' },
  { level: 'read', title: 'Legge', label: 'legge' },
  { level: 'manage', title: 'Scrive', label: 'legge e scrive' },
];

/** Whether a permission is one of the table: reading, writing or exporting a module. */
export function isModulePermission(permission: string): boolean {
  const [feature, operation] = permission.split('.');
  return (
    SECTOR_LABELS[feature ?? ''] !== undefined &&
    ['read', 'manage', 'export'].includes(operation ?? '')
  );
}

/**
 * A4-3: what a role may do in each module, one row each: «non vede», «legge», «scrive»,
 * «esporta». Writing and exporting include reading. Only what the base role has is offered.
 */
export function ModuleAccessTable(props: {
  /** What the base role allows. */
  ceiling: Permissions;
  chosen: Permissions;
  onChange: (next: Permissions) => void;
}) {
  const { ceiling, chosen } = props;
  const modules = Object.keys(SECTOR_LABELS).filter((f) => ceiling[`${f}.read`] !== undefined);
  if (modules.length === 0) return null;

  const levelOf = (feature: string): Level =>
    chosen[`${feature}.manage`] ? 'manage' : chosen[`${feature}.read`] ? 'read' : 'none';
  /** The row with this level and export; the scope of the row stays, or is that of the base role. */
  const set = (feature: string, level: Level, exporting: boolean, scope?: PermissionScope) => {
    const next = { ...chosen };
    const reach = scope ?? chosen[`${feature}.read`] ?? ceiling[`${feature}.read`] ?? 'own';
    const give = (operation: string, on: boolean) => {
      const permission = `${feature}.${operation}`;
      const max = ceiling[permission];
      if (on && max) next[permission] = WHOLE_ONLY.has(permission) ? max : reach;
      else delete next[permission];
    };
    give('read', level !== 'none');
    give('manage', level === 'manage');
    give('export', exporting && level !== 'none');
    props.onChange(next);
  };

  return (
    <TableFrame>
      <Table aria-label="Accesso ai moduli">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead scope="col">Modulo</TableHead>
            {LEVELS.map((l) => (
              <TableHead
                key={l.level}
                scope="col"
                className="h-auto px-1 py-2 text-center text-xs whitespace-normal sm:px-2 sm:text-sm"
              >
                {l.title}
              </TableHead>
            ))}
            <TableHead
              scope="col"
              className="h-auto px-1 py-2 text-center text-xs whitespace-normal sm:px-2 sm:text-sm"
            >
              Esporta
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {modules.map((feature) => {
            const name = SECTOR_LABELS[feature];
            const level = levelOf(feature);
            const exporting = chosen[`${feature}.export`] !== undefined;
            return (
              <TableRow key={feature}>
                <TableHead scope="row" className="h-auto py-2 font-medium whitespace-normal">
                  {name}
                  {level === 'none' ? null : ceiling[`${feature}.read`] === 'tenant' ? (
                    <select
                      className="mt-1 w-full max-w-56"
                      aria-label={`${name}: di chi`}
                      value={chosen[`${feature}.read`] ?? 'tenant'}
                      onChange={(e) =>
                        set(feature, level, exporting, e.target.value as PermissionScope)
                      }
                    >
                      <option value="tenant">di tutti</option>
                      <option value="own">solo propri</option>
                    </select>
                  ) : (
                    <span className="muted block">solo propri</span>
                  )}
                </TableHead>
                {LEVELS.map((l) => (
                  <TableCell key={l.level} className="px-1 text-center">
                    <input
                      type="radio"
                      name={`module-${feature}`}
                      aria-label={`${name}: ${l.label}`}
                      checked={level === l.level}
                      disabled={l.level === 'manage' && !ceiling[`${feature}.manage`]}
                      onChange={() => set(feature, l.level, exporting)}
                    />
                  </TableCell>
                ))}
                <TableCell className="px-1 text-center">
                  {ceiling[`${feature}.export`] ? (
                    <input
                      type="checkbox"
                      aria-label={`${name}: esporta`}
                      checked={exporting}
                      onChange={(e) =>
                        set(
                          feature,
                          e.target.checked && level === 'none' ? 'read' : level,
                          e.target.checked,
                        )
                      }
                    />
                  ) : (
                    <span className="muted" aria-label="non previsto">
                      –
                    </span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableFrame>
  );
}
