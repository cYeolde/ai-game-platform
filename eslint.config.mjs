import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', 'playwright-report/**', 'test-results/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  { languageOptions: { globals: globals.node } },
  {
    files: ['apps/web/src/**/*', 'packages/runtime-shell/src/**/*', 'db/seeds/**/*.js'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['db/seeds/**/*.js'],
    languageOptions: { globals: { defineGame: 'readonly' } },
  },
);
