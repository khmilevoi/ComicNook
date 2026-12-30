import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';

export default defineConfig(
  js.configs.recommended,
  {
    files: ['**/*.mjs', '**/*.cjs', 'sync/client.js'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/**/*.js', 'sync/client.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.serviceworker,
        ...globals.commonjs,
        PanelArcs: 'readonly',
        PanelSync: 'readonly',
      },
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },
  {
    files: ['src/offline/offline.js'],
    // ID validation rejects control characters. Public errors mask storage details.
    rules: { 'no-control-regex': 'off', 'preserve-caught-error': 'off' },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [ts.configs.recommended],
    languageOptions: { parserOptions: { jsxPragma: 'jsx', jsxFragmentName: 'jsx' } },
  },
);
