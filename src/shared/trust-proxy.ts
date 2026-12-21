/**
 * `TRUST_PROXY` as Fastify's `trustProxy` option; empty trusts nothing.
 *
 * Fastify validates addresses itself, but its parser reads a bare `1` as the
 * address 0.0.0.1 — a hop count would boot without error and trust no proxy.
 */
export function trustProxyFrom (raw: string | undefined): string | false {
  const value = raw?.trim()
  if (!value) return false

  if (value.split(',').some((entry) => /^\s*\d+\s*$/.test(entry))) {
    throw new Error('TRUST_PROXY takes proxy addresses or CIDR ranges, not a hop count')
  }

  return value
}
