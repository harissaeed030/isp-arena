/**
 * ESLint flat config (see `npm run lint` and the CI lint step).
 *
 * Scope: server JavaScript + this config. The client keeps its own toolchain
 * (Vite/Vitest) and is intentionally excluded for now.
 *
 * Two regression guards encode findings from the 2026-12 security review:
 *  - update handlers must never `delete record.id` (it corrupted every
 *    plan/subscription/node/inventory/lead on edit — server/routes.js history);
 *  - handlers must never bulk-copy `req.body` onto a stored record
 *    (mass assignment), so unknown fields are allow-listed instead.
 */
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/**', 'client/**', 'coverage/**', 'dist/**', 'build/**', 'server/data/**'] },
  js.configs.recommended,
  {
    files: ['server/**/*.js', '*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'commonjs',
      globals: { ...globals.node, ...globals.es2021 },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
      'no-restricted-syntax': [
        'error',
        {
          selector: "UnaryExpression[operator='delete'][argument.property.name='id']",
          message: "Never `delete record.id` in an update handler — it corrupts the record. Assign allow-listed fields instead.",
        },
        {
          selector: "CallExpression[callee.object.name='Object'][callee.property.name='Assign'][arguments.length=2][arguments.1.type='MemberExpression'][arguments.1.object.name='req'][arguments.1.property.name='body']",
          message: 'Never `Object.assign(record, req.body)` — mass assignment. Copy an allow-list of fields instead.',
        },
      ],
    },
  },
];
