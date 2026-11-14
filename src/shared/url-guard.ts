import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'

/**
 * Checks that an outbound address is one we are willing to call.
 *
 * Internal addresses are not wrong in themselves — a customer's task system may
 * well live at `jira.internal` or on a private network — so they are allowed
 * when the operator names them. What is never allowed is the cloud metadata
 * service: no project tool lives there, and a request to it returns the
 * credentials of the whole deployment.
 */
export class UrlNotAllowedError extends Error {}

/** Addresses that hand out infrastructure credentials. Never reachable. */
const METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  'fd00:ec2::254'
])

export interface UrlGuardOptions {
  /** Hostnames and CIDR ranges the operator has chosen to permit. */
  allowedHosts?: string[];
}

/** Splits the setting into the hostnames and the CIDR ranges it names. */
export function parseAllowList (value?: string): string[] {
  if (!value) return []
  return value.split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean)
}

/**
 * Rejects anything that is not an http(s) URL, and returns the parsed form.
 * Parsing first means later checks work on a real host rather than on text.
 */
export function parseHttpUrl (value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new UrlNotAllowedError('The address is not a valid URL')
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UrlNotAllowedError('The address must be an http or https URL')
  }

  return url
}

/** Whether an IPv4 address belongs to a range that is not routed on the internet. */
function isPrivateIpv4 (ip: string): boolean {
  const [a, b] = ip.split('.').map(Number)

  return a === 10 ||                        // 10/8
    a === 127 ||                            // loopback
    (a === 172 && b >= 16 && b <= 31) ||    // 172.16/12
    (a === 192 && b === 168) ||             // 192.168/16
    (a === 169 && b === 254) ||             // link-local, incl. metadata
    (a === 100 && b >= 64 && b <= 127) ||   // carrier-grade NAT
    a === 0 || a >= 224                     // unspecified, multicast, reserved
}

function isPrivateIpv6 (ip: string): boolean {
  const normalised = ip.toLowerCase()

  return normalised === '::1' ||
    normalised.startsWith('fc') || normalised.startsWith('fd') ||   // unique local
    normalised.startsWith('fe80') ||                                // link-local
    normalised === '::'
}

export function isPrivateAddress (ip: string): boolean {
  if (isIP(ip) === 4) return isPrivateIpv4(ip)
  if (isIP(ip) === 6) return isPrivateIpv6(ip)
  return false
}

/** Whether an IPv4 address falls inside a `10.0.0.0/8`-style range. */
function inCidr (ip: string, cidr: string): boolean {
  const [range, bitsText] = cidr.split('/')
  if (isIP(range) !== 4 || isIP(ip) !== 4) return false

  const bits = Number(bitsText)
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false

  const toInt = (value: string) =>
    value.split('.').reduce((total, part) => (total << 8) + Number(part), 0) >>> 0

  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0

  return (toInt(ip) & mask) === (toInt(range) & mask)
}

function isAllowed (host: string, ip: string, allowedHosts: string[]): boolean {
  return allowedHosts.some((entry) =>
    entry === host || entry === ip || (entry.includes('/') && inCidr(ip, entry)))
}

/**
 * Resolves the host and decides whether the request may be made.
 *
 * Called when a connection is configured and again before every sync, because
 * a name can point somewhere harmless while it is checked and somewhere
 * internal a moment later. Neither check closes that gap entirely — a name can
 * move between the lookup and the request — but one check at configuration
 * time would leave it open for as long as the connection lives.
 */
export async function assertUrlAllowed (
  value: string,
  options: UrlGuardOptions = {}
): Promise<URL> {
  const url = parseHttpUrl(value)
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')

  if (METADATA_HOSTS.has(host)) {
    throw new UrlNotAllowedError('That address is not permitted')
  }

  const addresses = isIP(host)
    ? [host]
    : (await resolveHost(host)).map((entry) => entry.address)

  if (addresses.length === 0) {
    throw new UrlNotAllowedError('The address could not be resolved')
  }

  const allowedHosts = options.allowedHosts ?? []

  for (const address of addresses) {
    if (METADATA_HOSTS.has(address)) {
      throw new UrlNotAllowedError('That address is not permitted')
    }

    if (isPrivateAddress(address) && !isAllowed(host, address, allowedHosts)) {
      throw new UrlNotAllowedError(
        'That address is on an internal network. An operator can permit it with OUTBOUND_ALLOWED_HOSTS'
      )
    }
  }

  return url
}

async function resolveHost (host: string): Promise<{ address: string }[]> {
  try {
    return await lookup(host, { all: true })
  } catch {
    throw new UrlNotAllowedError('The address could not be resolved')
  }
}
