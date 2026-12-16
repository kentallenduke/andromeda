// GJS-aware lint rules for tools/lint.sh (ESLint 9 flat config). InternalError is SpiderMonkey's.
const gjs = {global: 'readonly', log: 'readonly', logError: 'readonly', print: 'readonly', printerr: 'readonly',
    ARGV: 'readonly', imports: 'readonly', console: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly',
    InternalError: 'readonly', _: 'readonly', C_: 'readonly', N_: 'readonly', ngettext: 'readonly', globalThis: 'readonly'};
export default [{
    files: ['**/*.js'],
    ignores: ['lib/material-color-utilities/**', 'lib/qrcodegen/**'],
    languageOptions: {ecmaVersion: 2024, sourceType: 'module', globals: gjs},
    rules: {
        'no-undef': 'error', 'no-unused-vars': ['warn', {args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_'}],
        'no-dupe-keys': 'error', 'no-dupe-class-members': 'error', 'no-unreachable': 'error', 'no-redeclare': 'error',
        'no-self-assign': 'error', 'no-const-assign': 'error', 'no-func-assign': 'error', 'no-import-assign': 'error',
        'no-cond-assign': ['error', 'except-parens'], 'no-constant-condition': ['warn', {checkLoops: false}],
        'no-fallthrough': 'warn', 'no-use-before-define': ['error', {functions: false, classes: false, variables: false}],
        'use-isnan': 'error', 'valid-typeof': 'error', 'no-unsafe-finally': 'error', 'no-unsafe-negation': 'error',
        'no-sparse-arrays': 'warn', 'no-loss-of-precision': 'error', 'no-compare-neg-zero': 'error',
        'no-async-promise-executor': 'error', 'require-yield': 'error', 'getter-return': 'error', 'no-setter-return': 'error',
        'no-dupe-else-if': 'error', 'no-duplicate-case': 'error', 'no-empty-pattern': 'error', 'no-unused-private-class-members': 'warn',
        'no-restricted-globals': ['error', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'fetch'],
    },
}, {
    // Shell code never waits for dconf: a sign-out can stop dconf-service first, and systemd then kills the frozen Shell.
    // dconf stores one process's writes in order without it. These files run in their own processes.
    files: ['**/*.js'],
    ignores: ['tools/**', 'tips/**', 'lib/uninstall.js', 'lib/updatePreferences.js'],
    rules: {
        'no-restricted-syntax': ['error', {
            selector: 'MemberExpression:matches([property.name="sync"], [property.value="sync"])' +
                ':matches([object.name="Settings"], [object.property.name="Settings"], [object.property.value="Settings"])',
            message: 'Gio.Settings.sync() blocks Shell until dconf answers.',
        }],
    },
}];
