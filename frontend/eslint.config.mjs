import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/ui/**', 'src/theme/**'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['@mantine/*', '@mantine/*/**'],
          message: 'Use the branded primitives exported by @/ui.',
        }],
      }],
    },
  },
];
