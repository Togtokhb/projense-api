import allcallPms from './allcall-pms/catalog'

/**
 * Each provider's own metrics, rules and report lines, keyed like the registry.
 *
 * Apart from the registry because the metric catalogue is built from these:
 * reaching them through the registry would load every provider's client and
 * runtime just to learn a metric's name. A test keeps the two lists the same.
 */
export const PROVIDER_CATALOGS = {
  allcall_pms: allcallPms
} as const
