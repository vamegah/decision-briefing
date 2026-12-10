// ESLint flat config (ESLint 9). The app is plain ES modules for Node 24 (the
// Forge runtime), so the recommended rules plus Node globals are enough.
// `npm run lint` runs this; `npm run lint:forge` runs Forge's own manifest linter.
import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['node_modules/**', 'coverage/**', '.forge/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      // Arguments are often unused on purpose (Forge passes payload and context);
      // a leading underscore marks that. `ignoreRestSiblings` allows the copy-without-a-field
      // pattern `({ text, ...page }) => page`, used to drop page excerpts and sort keys.
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
];
