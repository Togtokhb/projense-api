import { ProviderCatalog } from '../catalog.types'

type Metric = 'pending_actions' | 'oldest_pending_hours'

/**
 * AllCall's approval step, as metrics: progress here is reported, then
 * accepted or sent back, and work can be done and still wait days to count.
 *
 * Both are levels: what is waiting on a decision right now. Measuring how long
 * a decision took needs a window that does not depend on when the sync runs,
 * which falls just after midnight and would see almost none of them.
 *
 * Neither carries a health rule: whether an update is waiting on somebody is a
 * fact about the reporting step, not a verdict on the project.
 */
const catalog = {
  metrics: {
    pending_actions: {
      kind: 'level',
      unit: 'count',
      direction: 'down_is_good',
      description: 'Work reported as finished and still waiting on a decision',
      report: { mn: 'Батлалт хүлээж буй ажил', en: 'Work waiting for approval' },
      trend: {
        title: {
          mn: (from, to, rising) =>
            `Батлалт хүлээж буй ажил ${from} байснаа ${to} болж ${rising ? 'өслөө' : 'буурлаа'}`,
          en: (from, to, rising) =>
            `Work waiting for approval ${rising ? 'rose' : 'fell'} from ${from} to ${to} over the last week`
        },
        meaning: {
          mn: (rising) => rising
            ? 'Мэдэгдсэн явц шийдвэр хүлээж байна. Батлагдах хүртэл явцад тоологдохгүй.'
            : 'Хүлээгдэж байсан ажил батлагдсан, эсвэл буцаагдсан байж болно.',
          en: (rising) => rising
            ? 'Reported progress is waiting on a decision, and does not count towards progress until approved.'
            : 'Waiting work may have been approved or sent back.'
        }
      }
    },
    oldest_pending_hours: {
      kind: 'level',
      unit: 'hours',
      direction: 'down_is_good',
      description: 'How long the longest-waiting update has been waiting',
      // Reported, but with no trend wording and so no arrow: a wait that
      // nobody ends grows by a day every day, and an arrow that is always red
      // says nothing about the week it appears in.
      report: { mn: 'Хамгийн эртний батлалт хүлээж буй ажил', en: 'Longest wait for approval' }
    }
  }
} as const satisfies ProviderCatalog<Metric>

export default catalog
