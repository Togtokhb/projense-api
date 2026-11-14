import { Language } from '../shared/language'
import { MetricDefinition } from '../shared/metric'

/** A phrase in every language the product writes in. */
export type Phrases = Record<Language, string>

/** One of the provider's figures as the weekly report shows it. */
export interface ReportLine<K extends string> {
  key: K;
  label: Phrases;
}

/**
 * Everything about the metrics only this provider has: what they are and when
 * they mean trouble.
 *
 * Keyed by the provider's own metric names rather than the catalogue's, which
 * is built from these and so cannot be referred to here.
 */
export interface ProviderCatalog<K extends string = string> {
  /**
   * Each metric says everything about itself in one entry: what it measures,
   * when it means trouble, whether the weekly report shows it, and how its
   * movement is worded. What the rest of the product needs is read off these
   * rather than listed again beside them — so a provider is its metrics.
   */
  metrics: Record<K, MetricDefinition>;
}
