import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/**
 * Authenticated encryption for values that must survive in the database but
 * never be readable from it: integration credentials and cached provider
 * tokens. AES-256-GCM detects tampering as well as hiding the plaintext.
 */
export interface EncryptedValue {
  /** Which key wrote this. See `fingerprint`. */
  keyId: string;
  ciphertext: string;
  iv: string;
  authTag: string;
}

/**
 * The keys this deployment can read, and the one it writes with.
 *
 * More than one so a key can be replaced without every stored credential
 * becoming unreadable at the same moment. New values are written with the
 * first; older ones keep working until the next write moves them over, and the
 * previous key can be dropped once nothing names it any more.
 */
export interface KeyRing {
  current: { id: string; key: Buffer };
  byId: Map<string, Buffer>;
}

const ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12

/**
 * Names a key without revealing any of it.
 *
 * A prefix of the key itself would do the same job and would put four bytes of
 * it in the database beside the data it protects — not enough to break
 * anything, and exactly the sort of thing that ends up in a backup, a support
 * ticket or a screenshot. A hash says which key without saying what it is.
 */
export function fingerprint (key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 12)
}

/** Parses the hex keys once so a malformed one fails at boot, not at first use. */
export function keyRing (hexKeys: string): KeyRing {
  const keys = hexKeys.split(',').map((entry) => entry.trim()).filter(Boolean)
  if (keys.length === 0) throw new Error('CREDENTIAL_KEY must name at least one key')

  const parsed = keys.map((hexKey) => {
    const key = Buffer.from(hexKey, 'hex')
    if (key.length !== 32) {
      throw new Error('CREDENTIAL_KEY must be 32 bytes encoded as 64 hex characters')
    }
    return key
  })

  return {
    current: { id: fingerprint(parsed[0]), key: parsed[0] },
    byId: new Map(parsed.map((key) => [fingerprint(key), key]))
  }
}

export function encrypt (ring: KeyRing, plaintext: string): EncryptedValue {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGORITHM, ring.current.key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])

  return {
    keyId: ring.current.id,
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64')
  }
}

export function decrypt (ring: KeyRing, value: EncryptedValue): string {
  const key = ring.byId.get(value.keyId)
  if (!key) {
    // Named rather than vague: "unable to authenticate data" would send
    // somebody looking for a corrupted record when the record is fine and the
    // key it was written with is simply not configured here any more.
    throw new Error(`No key ${value.keyId} is configured; it may have been retired too early`)
  }

  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(value.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(value.authTag, 'base64'))

  return Buffer.concat([
    decipher.update(Buffer.from(value.ciphertext, 'base64')),
    decipher.final()
  ]).toString('utf8')
}

export function encryptJson (ring: KeyRing, value: unknown): EncryptedValue {
  return encrypt(ring, JSON.stringify(value))
}

export function decryptJson<T> (ring: KeyRing, value: EncryptedValue): T {
  return JSON.parse(decrypt(ring, value)) as T
}

/**
 * Shows the last few characters instead of the first.
 *
 * API keys begin with a fixed prefix — every OpenAI key would mask to the same
 * thing — so the end is the only part that identifies one. Providers show their
 * keys the same way, which is what makes it possible to check that the key
 * installed here is the one intended.
 */
export function maskTail (value: string, visible = 4): string {
  if (value.length <= visible) return '*'.repeat(value.length)
  return `…${value.slice(-visible)}`
}
