import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/out/**', '**/dist/**', '**/release/**', '**/coverage/**', 'docs/**', '.claude/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-non-null-assertion': 'off',
      // Rule 10: never build shell strings. Spawning goes through the helpers in packages/git and the pty process.
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'node:child_process', importNames: ['exec', 'execSync'], message: 'Use execFile/spawn with an argument array.' }] },
      ],
    },
  },
  {
    // HI-17: the remote helper is plain CommonJS that runs with the remote machine's own Node; the askpass program
    // and the stand-in ssh run with a local Node.
    files: ['packages/remote/helper/**/*.cjs', 'packages/remote/askpass/**/*.cjs', 'packages/remote/test/fixtures/**/*.cjs', 'apps/desktop/resources/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // UI-R2: a bare `title` never shows on keyboard focus and hides essential words behind hover. Use the Tooltip
      // component (or visible text). Components with their own `title` prop (Modal, EmptyState, Section) are fine.
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXOpeningElement[name.name=/^(?!iframe$|abbr$)[a-z]/] > JSXAttribute[name.name='title']",
          message: 'Do not use a bare title attribute (UI-R2): wrap the element in <Tooltip label> or show the words.',
        },
        {
          selector: "JSXOpeningElement[name.name=/^(Button|Badge|ToggleButton)$/] > JSXAttribute[name.name='title']",
          message: 'Do not use a bare title attribute (UI-R2): wrap the element in <Tooltip label> or show the words.',
        },
      ],
    },
  },
);
