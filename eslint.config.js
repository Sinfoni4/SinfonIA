import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import importPlugin from 'eslint-plugin-import';
import unusedImports from 'eslint-plugin-unused-imports';
import prettier from 'eslint-config-prettier';

const TYPED = [
  'src/**/*.ts',
  'tests/**/*.ts',
  'web/src/**/*.{ts,tsx}',
  'web/vite.config.ts',
  'mobile/src/**/*.{ts,tsx}',
  'mobile/vite*.config.ts',
  'mobile/build/*.ts',
];

export default [
  js.configs.recommended,
  // Keep base TS rules global, but type-aware rules only for TS sources/tests.
  ...tseslint.configs.recommended,
  prettier,
  ...tseslint.configs.recommendedTypeChecked.map((c) => ({
    ...c,
    files: TYPED,
  })),
  {
    // The dashboard (web/) and SinfonIA Mobile (mobile/): own tsconfig and packages, same rules.
    files: TYPED,
    languageOptions: {
      parserOptions: {
        project: [
          './tsconfig.json',
          './web/tsconfig.json',
          './mobile/tsconfig.app.json',
          './mobile/tsconfig.node.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      import: importPlugin,
      'unused-imports': unusedImports,
    },
    rules: {
      // Enterprise defaults: keep types explicit & codebase clean.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],

      // Unused code is a liability in audited systems.
      'unused-imports/no-unused-imports': 'error',
      'unused-imports/no-unused-vars': [
        'error',
        { vars: 'all', varsIgnorePattern: '^_', args: 'after-used', argsIgnorePattern: '^_' },
      ],

      // Deterministic, readable imports.
      'import/order': [
        'error',
        {
          'newlines-between': 'always',
          alphabetize: { order: 'asc', caseInsensitive: true },
          groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index', 'type'],
        },
      ],
    },
    settings: {
      'import/resolver': {
        typescript: true,
      },
    },
  },
  {
    // Production code logs through pino (src/shared/log.ts or the injected logger): structured,
    // levelled and redacted. Command-line tools in src/devtools may print to the console.
    files: ['src/**/*.ts'],
    ignores: ['src/devtools/**'],
    rules: {
      'no-console': 'error',
    },
  },
  {
    // SPE (ADR-002): the perception module never imports a domain module; the domain modules
    // register their schemas, layouts, checks and consumers in it. Also checked by
    // tests/spe-f1.boundaries.test.ts.
    files: ['src/ai/perception/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              // Allowed from src/core: the shared infrastructure only.
              regex:
                '(^|/)(core/(?!(audit|authz|delegation|errors|features|outbox|usage)/)|modules/|interface/)',
              message:
                'SPE non importa dai moduli di dominio (ADR-002): sono i moduli a registrarsi in SPE.',
            },
          ],
        },
      ],
    },
  },
  {
    // V4: two clicks in the same moment send once.
    files: ['web/src/**/*.{ts,tsx}', 'mobile/src/**/*.{ts,tsx}'],
    ignores: ['web/src/hooks/use-mutation.ts', 'mobile/src/lib/useSend.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@tanstack/react-query',
              importNames: ['useMutation'],
              message: 'Usa @/hooks/use-mutation (dashboard) o @/lib/useSend (web app).',
            },
          ],
        },
      ],
    },
  },
  {
    // The service workers of the dashboard and of SinfonIA Mobile: the browser's worker scope.
    files: ['web/public/sw.js', 'mobile/public/sw.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        self: 'readonly',
        caches: 'readonly',
        fetch: 'readonly',
        Request: 'readonly',
        Response: 'readonly',
        URL: 'readonly',
      },
    },
  },
  {
    files: ['mobile/scripts/*.mjs'],
    languageOptions: { globals: { console: 'readonly' } },
  },
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'web/dist/**',
      'web/node_modules/**',
      'mobile/dist/**',
      'mobile/release/**',
      'mobile/node_modules/**',
    ],
  },
];
