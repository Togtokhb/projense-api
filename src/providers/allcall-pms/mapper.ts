import {
  MappedAction,
  MappedAttachment,
  MappedTask,
  Mapper,
  ReviewState,
  TaskStatus
} from './records'
import { FlatNode } from './flatten'
import { RawAction, RawTaskStatus, RawWorkflowStatus } from './api.types'

/**
 * AllCall's three statuses onto the three this provider stores.
 *
 * A value outside these is not guessed at: the task is left unstored and
 * counted, so a status the provider adds later shows up in the sync's warnings
 * rather than as work that quietly went missing.
 */
const STATUS_MAP: Record<RawTaskStatus, TaskStatus> = {
  NOT_STARTED: 'todo',
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'done'
}

const REVIEW_MAP: Record<RawWorkflowStatus, ReviewState> = {
  PENDING: 'pending',
  APPROVED: 'accepted',
  REJECTED: 'rejected'
}

function toStatus (value: unknown): TaskStatus | undefined {
  return typeof value === 'string' ? STATUS_MAP[value as RawTaskStatus] : undefined
}

/** Dates arrive as `2026-08-20` or as an ISO timestamp; both parse the same way. */
function toDate (value: unknown): Date | undefined {
  if (typeof value !== 'string' || value === '') return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function toNumber (value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function toAttachments (action: RawAction): MappedAttachment[] {
  if (!Array.isArray(action.files)) return []

  return action.files
    .filter((file) => typeof file?.name === 'string')
    .map((file) => ({
      name: String(file.name),
      contentType: file.content_type,
      sizeBytes: file.size_bytes
    }))
}

const mapper: Mapper = {
  mapTask (raw) {
    const flat = raw as unknown as FlatNode
    const task = flat.node
    const externalId = task.id !== undefined ? String(task.id) : task.wbs
    const status = toStatus(task.status)

    // Without an identity or a status there is nothing meaningful to store.
    if (!externalId || !status) return undefined

    const item: MappedTask = {
      source: {
        externalId: String(externalId),
        externalKey: task.wbs
      },
      // A heading and a piece of work are the same type here; which one it is
      // is said by `isContainer`, because that is what decides whether it is
      // counted, and a type is for display.
      type: 'task',
      title: task.name ?? `Task ${task.wbs ?? externalId}`,
      description: task.description,
      status,
      startDate: toDate(task.start_date),
      dueDate: toDate(task.finish_date),
      // Reported-but-unaccepted progress is derived from the actions and is
      // computed where metrics are, not stored here.
      progress: toNumber(task.progress_percent),
      pendingCount: toNumber(task.pending_updates) ?? 0,
      parentExternalId: flat.parentExternalId,
      stageExternalId: flat.stageExternalId,
      groupLabel: flat.groupLabel,
      // Taken from the walk rather than read off `type` again. The walk sees
      // the children; by the time a node gets here they have been left behind,
      // so a heading that is only a heading by having children could not be
      // recognised from this side.
      isContainer: flat.isContainer
    }

    return item
  },

  mapActions (raw) {
    const task = (raw as unknown as FlatNode).node
    const taskExternalId = task.id !== undefined ? String(task.id) : task.wbs
    if (!taskExternalId || !Array.isArray(task.actions)) return []

    return task.actions.flatMap((action) => {
      if (action?.id === undefined) return []

      const reviewState = action.workflow_status
        ? REVIEW_MAP[action.workflow_status] ?? 'none'
        : 'none'

      const mapped: MappedAction = {
        source: {
          externalId: String(action.id),
          createdAt: toDate(action.created_at)
        },
        taskExternalId: String(taskExternalId),
        // The only type this provider emits today is a progress report.
        type: action.type === 'PROGRESS_CHANGED' ? 'progress_reported' : 'comment',
        author: {
          externalId: action.user_id !== undefined ? String(action.user_id) : undefined,
          name: action.user_name,
          organization: action.organization
        },
        comment: action.comment,
        reportedProgress: toNumber(action.progress_percent),
        reviewState,
        sourceReviewState: action.workflow_status,
        attachments: toAttachments(action)
      }

      // The provider reports the decision explicitly, so how long a report
      // waited is measured rather than inferred from when it was last seen.
      if (reviewState === 'accepted' || reviewState === 'rejected') {
        mapped.resolvedAt = toDate(action.reviewed_at)
        mapped.reviewComment = action.review_comment
        mapped.reviewer = { name: action.reviewer_name }
      }

      return [mapped]
    })
  }
}

export default mapper
