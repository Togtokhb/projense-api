import fp from 'fastify-plugin'
import env from '@fastify/env'

/**
 * Application configuration, loaded and validated from environment variables.
 *
 * Validation happens at boot time: a missing or malformed variable stops the
 * process instead of surfacing as an obscure failure later on.
 */
export interface ProjenseConfig {
  NODE_ENV: string;
  PORT: number;
  LOG_LEVEL: string;
  MONGODB_URI: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN: string;
  CREDENTIAL_KEY: string;
  TIMEZONE: string;
  SCHEDULER_ENABLED: boolean;
  /**
   * Internal hostnames and ranges an operator permits Projense to call, as a
   * comma-separated list. Empty means public addresses only.
   */
  OUTBOUND_ALLOWED_HOSTS: string;
  RATE_LIMIT_ENABLED: boolean;
  /**
   * How mail leaves this deployment: `resend` over HTTP, or `smtp` through a
   * mail server. Named rather than inferred, so an operator can read which one
   * is in use rather than work it out from which credentials are filled in.
   */
  MAIL_TRANSPORT: string;
  /** Empty means alerts are recorded but nothing is sent. */
  RESEND_API_KEY: string;
  SMTP_HOST: string;
  SMTP_PORT: number;
  SMTP_USER: string;
  SMTP_PASSWORD: string;
  MAIL_FROM: string;
  /** Used in links inside messages. */
  APP_URL: string;
  /** Whether the API reference at /api/docs is served. */
  DOCS_ENABLED: boolean;
  /**
   * Browser origins allowed to call the API, comma separated.
   *
   * Empty is the ordinary case: the interface is served from the same host as
   * the API, so the browser never makes a cross-origin request.
   */
  CORS_ORIGINS: string;
  /**
   * Addresses or CIDR ranges of the reverse proxies in front of the API, comma
   * separated; `X-Forwarded-For` is believed only from these. Empty trusts
   * nothing. Applied in app.ts, because it is a server option.
   */
  TRUST_PROXY: string;
}

const schema = {
  type: 'object',
  required: ['MONGODB_URI', 'JWT_SECRET', 'CREDENTIAL_KEY'],
  properties: {
    NODE_ENV: { type: 'string', default: 'development' },
    PORT: { type: 'number', default: 3000 },
    LOG_LEVEL: { type: 'string', default: 'info' },
    MONGODB_URI: { type: 'string' },
    // Signing key for access tokens. Short keys are rejected at boot rather
    // than silently weakening every token the service issues.
    JWT_SECRET: { type: 'string', minLength: 32 },
    JWT_EXPIRES_IN: { type: 'string', default: '12h' },
    // One or more 32-byte keys as 64 hex characters, comma separated. The
    // first writes; the rest are kept so values written with an older key stay
    // readable while they move over. The pattern is checked here so a
    // malformed key stops the boot, rather than surfacing as a failure the
    // first time a credential is encrypted.
    CREDENTIAL_KEY: { type: 'string', pattern: '^[0-9a-fA-F]{64}(,[0-9a-fA-F]{64})*$' },
    // Day boundaries and "overdue" are decided in this zone: the provider
    // reports dates without one, and they mean the local day.
    TIMEZONE: { type: 'string', default: 'Asia/Ulaanbaatar' },
    // Off in tests, which drive the scheduler directly instead of waiting for
    // a background timer in every application instance they build.
    SCHEDULER_ENABLED: { type: 'boolean', default: true },
    // A customer's system may be on a private network, so internal addresses
    // are permitted when an operator names them — but never by whoever fills
    // in the connection form.
    OUTBOUND_ALLOWED_HOSTS: { type: 'string', default: '' },
    // Off in most tests, which register and sign in far more often than a real
    // caller would; one test turns it on and checks the limit holds.
    RATE_LIMIT_ENABLED: { type: 'boolean', default: true },
    // Email is optional: without a key the dispatcher records what it would
    // have sent, so a deployment without mail is visibly incomplete rather
    // than quietly silent.
    MAIL_TRANSPORT: { type: 'string', enum: ['resend', 'smtp'], default: 'resend' },
    RESEND_API_KEY: { type: 'string', default: '' },
    // A mail server of the deployment's own — what a customer running this on
    // their own hardware usually has, and what makes the invitation flows work
    // on a machine where no sending domain has been verified anywhere.
    SMTP_HOST: { type: 'string', default: '' },
    SMTP_PORT: { type: 'number', default: 587 },
    SMTP_USER: { type: 'string', default: '' },
    SMTP_PASSWORD: { type: 'string', default: '' },
    MAIL_FROM: { type: 'string', default: 'Projense <no-reply@projense.app>' },
    APP_URL: { type: 'string', default: 'http://localhost:3000' },
    // Off by default. Nothing outside the interface calls this API, so a
    // deployment has no reason to publish a map of itself; a developer turns
    // it on locally.
    DOCS_ENABLED: { type: 'boolean', default: false },
    CORS_ORIGINS: { type: 'string', default: '' },
    TRUST_PROXY: { type: 'string', default: '' }
  }
} as const

/** Exported so a test can compare the schema with the example file. */
export const configSchema = schema

export default fp(async (fastify) => {
  await fastify.register(env, {
    confKey: 'config',
    schema,
    dotenv: true
  })
}, { name: 'config' })

declare module 'fastify' {
  export interface FastifyInstance {
    config: ProjenseConfig;
  }
}
