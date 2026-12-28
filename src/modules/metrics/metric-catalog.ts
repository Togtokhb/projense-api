import { PROVIDER_CATALOGS } from '../../providers/catalogs'
import { MetricDefinition, MetricUnit, TrendMetric } from '../../shared/metric'
import { ReportLine } from '../../providers/catalog.types'
import { HealthRuleDefinition, scheduleGap } from '../../shared/health'

/**
 * What Projense works out from its own records rather than asking anybody for.
 *
 * Empty: everything measured today comes from a provider. It stays as a block
 * of its own because where a metric is declared is what says who produces it —
 * a flag could be left off, a block cannot.
 */
const CORE_METRICS = {} as const satisfies Record<string, MetricDefinition>

/**
 * What every provider that tracks tasks has to measure for itself.
 *
 * The rest of the product is built on these: the health rules, the schedule
 * against the calendar, the portfolio's percentage. A tasks provider that
 * leaves one out leaves a hole in every one of them — and one it sends that is
 * not here, nor among its own, is dropped on arrival.
 *
 * A metric only one provider has a concept for is defined by that provider, in
 * its own catalogue, and joins these below.
 */
const TASKS_PROVIDER_METRICS = {
  // ---- Structure -------------------------------------------------------
  tasks_total: {
    kind: 'level',
    unit: 'count',
    direction: 'neutral',
    description: 'Active tasks, excluding cancelled ones and ones the source stopped returning'
  },
  tasks_done: {
    kind: 'level',
    unit: 'count',
    direction: 'up_is_good',
    description: 'Tasks the source reports as finished'
  },
  progress_ratio: {
    kind: 'level',
    unit: 'ratio',
    direction: 'up_is_good',
    description: 'How far the work has got, as the task system measures it',
    trend: {
      title: {
        mn: (from, to, rising) =>
          `Төслийн явц ${from} байснаа ${to} болж ${rising ? 'өслөө' : 'буурлаа'}`,
        en: (from, to, rising) =>
          `Progress ${rising ? 'rose' : 'fell'} from ${from} to ${to} over the last week`
      },
      meaning: {
        mn: (rising) => rising
          ? 'Ажил дууссан, эсвэл ажлын явц ахисан байж болно.'
          : 'Шинэ ажил нэмэгдсэн, эсвэл дууссан ажлыг дахин нээсэн байж болно.',
        en: (rising) => rising
          ? 'Work may have been finished, or moved further along.'
          : 'New work may have been added, or finished work reopened.'
      }
    }
  },
  // ---- Schedule --------------------------------------------------------
  tasks_overdue: {
    kind: 'level',
    unit: 'count',
    direction: 'down_is_good',
    description: 'Unfinished tasks whose due date has passed',
    report: { mn: 'Хугацаа хэтэрсэн ажил', en: 'Overdue work' },
    trend: {
      title: {
        mn: (from, to, rising) =>
          `Хугацаа хэтэрсэн ажил ${from} байснаа ${to} болж ${rising ? 'өслөө' : 'буурлаа'}`,
        en: (from, to, rising) =>
          `Overdue work ${rising ? 'rose' : 'fell'} from ${from} to ${to} over the last week`
      },
      meaning: {
        mn: (rising) => rising
          ? 'Дуусах хугацаа нь өнгөрсөн ч дуусаагүй ажил нэмэгдэж байна.'
          : 'Ажил дууссан, дуусах хугацааг нь хойшлуулсан эсвэл ажил төлөвлөгөөнөөс хасагдсан байж болно.',
        en: (rising) => rising
          ? 'More work is passing its due date unfinished.'
          : 'Work may have been finished, had its due date moved later, or been dropped from the plan.'
      }
    }
  },
  tasks_due_soon: {
    kind: 'level',
    unit: 'count',
    direction: 'neutral',
    description: 'Unfinished tasks whose due date falls in the week after the measured day',
    report: { mn: 'Энэ долоо хоногт дуусах ажил', en: 'Due this week' }
  },
  tasks_start_overdue: {
    kind: 'level',
    unit: 'count',
    direction: 'down_is_good',
    description: 'Tasks not yet started whose start date has passed and whose due date has not; once that passes too they are counted as overdue instead',
    report: { mn: 'Эхлээгүй хоцорсон ажил', en: 'Late to start' },
    trend: {
      title: {
        mn: (from, to, rising) =>
          `Эхлэх хугацаа өнгөрсөн ч эхлээгүй ажил ${from} байснаа ${to} болж ${rising ? 'өслөө' : 'буурлаа'}`,
        en: (from, to, rising) =>
          `Work late to start ${rising ? 'rose' : 'fell'} from ${from} to ${to} over the last week`
      },
      meaning: {
        mn: (rising) => rising
          ? 'Эхлэх хугацаа нь өнгөрсөн ажил эхлээгүй хэвээр байна. Дуусах хугацаа нь өнгөрвөл хугацаа хэтэрсэн ажилд тоологдоно.'
          : 'Ажил эхэлсэн, эхлэх хугацааг нь хойшлуулсан, эсвэл дуусах хугацаа нь өнгөрч хугацаа хэтэрсэн ажилд шилжсэн байж болно.',
        en: (rising) => rising
          ? 'Work past its start date has not begun. Once its due date passes it counts as overdue.'
          : 'Work may have started, had its start moved later, or passed its due date and become overdue.'
      }
    }
  },
  tasks_undated: {
    kind: 'level',
    unit: 'count',
    direction: 'down_is_good',
    description: 'Unfinished tasks with no due date, which can be neither overdue nor planned for a week',
    trend: {
      title: {
        mn: (from, to, rising) =>
          `Дуусах хугацаа тавиагүй ажил ${from} байснаа ${to} болж ${rising ? 'өслөө' : 'буурлаа'}`,
        en: (from, to, rising) =>
          `Work with no due date ${rising ? 'rose' : 'fell'} from ${from} to ${to} over the last week`
      },
      meaning: {
        mn: (rising) => rising
          ? 'Дуусах хугацаагүй ажил хэзээ ч хугацаа хэтэрсэнд тоологдохгүй тул хоцролт харагдахгүй болно.'
          : 'Ажилд дуусах хугацаа тавьсан, эсвэл ажил дууссан байж болно.',
        en: (rising) => rising
          ? 'Work with no due date never counts as overdue, so delays in it go unseen.'
          : 'Due dates may have been set, or the work finished.'
      }
    }
  },
  overdue_ratio: {
    kind: 'level',
    unit: 'ratio',
    direction: 'down_is_good',
    description: 'Overdue tasks as a share of the active ones',
    health: {
      signal: 'overdue',
      op: '>',
      // Where a project starts. Every threshold here is a guess that the first
      // weeks of real data should correct, on the project rather than here.
      atRisk: 0.1,
      critical: 0.25,
      message: {
        mn: (value) => `Ажлын ${Math.round(value * 100)}% нь хугацаа хэтэрсэн`,
        en: (value) => `${Math.round(value * 100)}% of tasks are past their due date`
      }
    }
  },
  expected_progress_ratio: {
    kind: 'level',
    unit: 'ratio',
    direction: 'neutral',
    description: "How far the work should have got by now, by the plan's own dates where it has them and the project's span where it does not"
  },
  schedule_variance: {
    kind: 'level',
    unit: 'ratio',
    direction: 'up_is_good',
    description: 'Actual progress minus expected progress; negative means behind plan',
    health: {
      signal: 'schedule',
      op: '<',
      atRisk: -0.1,
      critical: -0.25,
      message: {
        mn: (value, context) => `Төлөвлөгөөнөөс ${scheduleGap(value, context)}% хоцорч байна`,
        en: (value, context) => `Progress is ${scheduleGap(value, context)}% behind the elapsed plan`
      }
    }
  }
} as const satisfies Record<string, MetricDefinition>

/** Every metric there is, in the order a reader meets them. */
export const METRIC_CATALOG = {
  ...CORE_METRICS,
  ...TASKS_PROVIDER_METRICS,
  ...PROVIDER_CATALOGS.allcall_pms.metrics
}

export type MetricKey = keyof typeof METRIC_CATALOG

export const METRIC_KEYS = Object.keys(METRIC_CATALOG) as MetricKey[]

export function metricDefinition (key: MetricKey): MetricDefinition {
  return METRIC_CATALOG[key]
}

/**
 * The watched metrics and the report's rows, read off the catalogue rather
 * than listed again beside it.
 *
 * A metric says once what it is and how it is spoken of; which lists it joins
 * follows from that. The core's and every provider's are already merged above,
 * so neither place is named here, and the report's order is the order the
 * metrics are declared in.
 */
/** The contract itself, as the collector checks a sync against it. */
export const TASKS_REQUIRED_METRICS = Object.keys(TASKS_PROVIDER_METRICS) as MetricKey[]

/** The metrics every project has, whichever provider is behind it. */
export const SHARED_KEYS = [
  ...Object.keys(CORE_METRICS),
  ...TASKS_REQUIRED_METRICS
] as MetricKey[]

export const TREND_METRICS: TrendMetric<MetricKey>[] = METRIC_KEYS
  .flatMap((key) => {
    const trend = metricDefinition(key).trend
    return trend ? [{ key, title: trend.title, meaning: trend.meaning }] : []
  })

export const HEALTH_RULES: HealthRuleDefinition<MetricKey>[] = METRIC_KEYS
  .flatMap((key) => {
    const health = metricDefinition(key).health
    return health ? [{ ...health, metricKey: key }] : []
  })

export const REPORT_ROWS: ReportLine<MetricKey>[] = METRIC_KEYS
  .flatMap((key) => {
    const label = metricDefinition(key).report
    return label ? [{ key, label }] : []
  })

/**
 * The unit a metric is read in, for every answer that carries a bare number.
 *
 * The one place it is looked up. A stored row keeps the unit it was written
 * with, which is what judges a figure against the measurement behind it; this
 * says what a number means now, which is what a reader needs to write it down.
 *
 * `null` for a key the catalog no longer has: old rows outlive the metrics
 * they were written under, and a guess would be worse than saying nothing.
 */
export function metricUnit (key: string): MetricUnit | null {
  return METRIC_CATALOG[key as MetricKey]?.unit ?? null
}
