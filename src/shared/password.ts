import argon2 from 'argon2'

/**
 * Password hashing, in one place so the parameters can be changed in one place.
 *
 * argon2id with the OWASP defaults. Kept beside `crypto.ts` rather than in the
 * auth module because it is the same kind of thing — a primitive with no
 * knowledge of what it protects — and because more of its callers live outside
 * that module than in it: an invitation and a password reset both set a
 * password, and neither is signing in.
 */
const options: argon2.HashOptions & { raw?: false } = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1
}

export function hashPassword (plain: string): Promise<string> {
  return argon2.hash(plain, options)
}

export function verifyPassword (hash: string, plain: string): Promise<boolean> {
  return argon2.verify(hash, plain)
}
