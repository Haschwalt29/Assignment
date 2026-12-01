export default [
  {
    files: [
      'src/app.js',
      'src/server.js',
      'test/test.js',
      'test/demo.js',
      'test/library-failing-scenario.js'
    ],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        console: 'readonly',
        process: 'readonly',
        module: 'readonly',
        require: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        Buffer: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly'
      }
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^next$|^_' }],
      'no-undef': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
      'eqeqeq': ['error', 'always'],
      'semi': ['error', 'always'],
      'no-unreachable': 'error',
      'no-constant-condition': 'error'
    }
  }
];
