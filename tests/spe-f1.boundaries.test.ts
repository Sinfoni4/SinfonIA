/**
 * SPE F1a (ADR-002): the perception module (src/ai/perception) never imports a domain module. The
 * domain modules depend on it, and register their schemas, layouts, checks and consumers in it.
 * The same rule is in eslint.config.js; this test also covers files ESLint is not run on.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'src');
const PERCEPTION = path.join(SRC, 'ai', 'perception');

/** The parts of src/core that are shared infrastructure, not a domain. */
const CORE_ALLOWED = ['audit', 'authz', 'delegation', 'errors', 'features', 'outbox', 'usage'];

function filesOf(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesOf(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

/** Every module specifier of `import … from`, `export … from` and `import('…')`, in order. */
export function specifiersOf(source: string): string[] {
  const found = [
    ...source.matchAll(/^\s*(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]/gm),
    ...source.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm),
    ...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
  ];
  return found.sort((x, y) => (x.index ?? 0) - (y.index ?? 0)).map((m) => m[1]);
}

/** Why an import from `file` is not allowed, or null. */
export function violation(file: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null; // packages and node: modules
  const target = path.relative(SRC, path.resolve(path.dirname(file), specifier));
  const [top, second] = target.split(path.sep);
  if (top === 'modules' || top === 'interface') return `src/${top}`;
  if (top === 'core' && !CORE_ALLOWED.includes(second)) return `src/core/${second}`;
  return null;
}

describe('the perception module and the domain modules', () => {
  it('has files to check', () => {
    expect(filesOf(PERCEPTION).length).toBeGreaterThan(0);
  });

  it('imports no domain module', () => {
    const offending = filesOf(PERCEPTION).flatMap((file) =>
      specifiersOf(readFileSync(file, 'utf8')).flatMap((specifier) => {
        const why = violation(file, specifier);
        return why ? [`${path.relative(ROOT, file)} → ${specifier} (${why})`] : [];
      }),
    );
    expect(offending).toEqual([]);
  });

  it('would catch an import of a domain module, and allows the shared infrastructure', () => {
    const file = path.join(PERCEPTION, 'documents', 'reader.ts');
    const source = [
      "import { normalizePlate } from '../../../core/excise/excise-engine.js';",
      "import type { Grant } from '../../../core/delegation/delegation.service.js';",
      "export { recordUsage } from '../../../core/usage/usage.service.js';",
      "const registry = await import('../../../modules/registry.js');",
      "import { z } from 'zod';",
    ].join('\n');
    const found = specifiersOf(source).map((s) => violation(file, s));
    expect(found).toEqual(['src/core/excise', null, null, 'src/modules', null]);
  });
});
