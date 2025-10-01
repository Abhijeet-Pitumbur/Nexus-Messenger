import eslintPluginReact from 'eslint-plugin-react';
import eslintPluginReactHooks from 'eslint-plugin-react-hooks';
import eslintPluginImport from 'eslint-plugin-import';
import eslintPluginPrettier from 'eslint-plugin-prettier';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// eslint-disable-next-line import/no-unresolved
import tseslint from 'typescript-eslint';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { configs: tsConfigs } = tseslint;

export default [
    ...tsConfigs.recommended,
    {
        files: ['**/*.ts', '**/*.tsx'],
        languageOptions: {
            parser: tseslint.parser,
            parserOptions: {
                tsconfigRootDir: __dirname,
                project: ['./tsconfig.eslint.json'],
            },
        },
        rules: {
            '@typescript-eslint/no-unsafe-argument': 'off',
            '@typescript-eslint/no-unsafe-assignment': 'off',
            '@typescript-eslint/no-unsafe-member-access': 'off',
            '@typescript-eslint/no-unsafe-call': 'off',
            '@typescript-eslint/no-unsafe-return': 'off',
            'react/react-in-jsx-scope': 'off',
        },
    },
    {
        plugins: { react: eslintPluginReact, 'react-hooks': eslintPluginReactHooks },
        files: ['client/**/*.{ts,tsx}'],
        settings: {
            react: { version: 'detect' },
            'import/resolver': {
                typescript: {
                    project: ['./tsconfig.eslint.json'],
                    extensions: ['.ts', '.tsx', '.js', '.jsx'],
                },
            },
        },
        rules: {
            ...eslintPluginReact.configs.recommended.rules,
            ...eslintPluginReactHooks.configs.recommended.rules,
            'react/react-in-jsx-scope': 'off',
            'react/prop-types': 'off',
        },
    },
    {
        plugins: { import: eslintPluginImport, prettier: eslintPluginPrettier },
        rules: {
            ...eslintPluginImport.configs.recommended.rules,
            'prettier/prettier': 'error',
            '@typescript-eslint/no-misused-promises': 'off',
            '@typescript-eslint/no-base-to-string': 'off',
        },
    },
    {
        ignores: ['**/node_modules/**', '**/dist/**', 'client/dist/**', 'server/dist/**'],
    },
];
