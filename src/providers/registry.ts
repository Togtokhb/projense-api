import { ProviderConfigError, ProviderDefinition, ProviderRuntime, RuntimeDependencies } from './types'
import PMS from './allcall-pms'

/**
 * The providers this installation can connect to, and the single source of
 * truth for which ones exist: `PROVIDERS_REGISTRY` is typed by this list, so a
 * provider added here without a definition is a compile error.
 *
 * Adding one means adding a directory under `providers/`, one entry in each of
 * these two places, and nothing at all in `modules/`.
 */
export const PROVIDERS = ['allcall_pms'] as const
export type Provider = (typeof PROVIDERS)[number]

export const PROVIDERS_REGISTRY: Record<Provider, ProviderDefinition> = {
  allcall_pms: PMS
}

export function providerDefinition (provider: Provider): ProviderDefinition {
  const definition = PROVIDERS_REGISTRY[provider]
  if (!definition) throw new ProviderConfigError(`Unsupported provider: ${provider}`)
  return definition
}

/** Every provider bound to one database, keyed like the registry. */
export function createRuntimes (dependencies: RuntimeDependencies): Record<Provider, ProviderRuntime> {
  return Object.fromEntries(
    PROVIDERS.map((provider) => [provider, providerDefinition(provider).createRuntime(dependencies)])
  ) as Record<Provider, ProviderRuntime>
}
