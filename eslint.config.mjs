import neostandard, { plugins } from 'neostandard'

export default [
  { ignores: ['dist/**', 'coverage/**'] },
  ...neostandard({ ts: true }),
  {
    plugins: { '@stylistic': plugins['@stylistic'] },
    rules: {
      // TypeBox schemas share a name with their type (`const X` / `type X`);
      // the compiler already rejects a real redeclaration.
      '@typescript-eslint/no-redeclare': 'off',
      '@stylistic/no-extra-semi': 'error'
    }
  }
]
