import dotenv from 'dotenv';
import { configDefaults, defineConfig } from 'vitest/config';

// Tests must not depend on shell state. Load the dedicated test env first,
// then fall back to the regular local env if no test file exists.
dotenv.config({ path: '.env.test' });
dotenv.config();

/** They compare whole organizations (or the whole platform) before and after: nothing else may run. */
const ALONE = 'tests/isolation*.a[23].test.ts';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 20_000,
    hookTimeout: 20_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'server',
          include: ['tests/**/*.test.ts'],
          exclude: [...configDefaults.exclude, ALONE],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: { name: 'isolation', include: [ALONE], maxWorkers: 1, sequence: { groupOrder: 1 } },
      },
    ],
  },
});
