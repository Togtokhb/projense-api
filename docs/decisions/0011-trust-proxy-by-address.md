# 0011. Trust the reverse proxy by address

- Status: Accepted
- Date: 2026-12-21

## Context

In production the API sits behind a proxy (ALB, or a CloudFront VPC origin), so `request.ip` is the proxy's address. Per-address rate limiting of unauthenticated routes then puts every caller in one bucket, and the audit log records the proxy.

## Decision

`TRUST_PROXY` is a comma-separated list of proxy IPs or CIDR ranges, passed to Fastify's `trustProxy` in `app.ts`. Empty, the default, trusts no `X-Forwarded-*` header. A malformed list stops the boot: Fastify rejects bad addresses, and `src/shared/trust-proxy.ts` rejects bare numbers, which Fastify would read as an address.

## Alternatives

- Hop count (`1`): Fastify 5 treats a number as trusting nothing, and as a string reads it as the address 0.0.0.1, so it boots and changes nothing.
- `true`: believes the leftmost `X-Forwarded-For` entry, which the client controls.

## Consequences

The operator must know the proxy's source range, and should list the proxy's subnets rather than the whole VPC, since any host inside the range can set `X-Forwarded-For`. `TRUST_PROXY` is the only supported knob: fastify-cli's `FASTIFY_TRUST_PROXY_*` variables override it unvalidated, so a deployment must not set them. A peer outside the list cannot spoof its address even when port 3000 is reachable. A public CloudFront origin has no stable range to list; use a VPC origin. If Docker's userland proxy makes the peer the bridge gateway, do not add that address.

## History

- 2026-12-21: created.
