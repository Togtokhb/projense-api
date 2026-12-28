import { FastifyInstance } from 'fastify'
import { LANGUAGES, Language, inLanguage } from '../../shared/language'
import { Integration } from '../integrations/integration.model'
import { AlertMessages, dispatch } from './dispatcher.service'
import { DeliveryMessage } from './delivery.model'
import { eventText } from '../mail/templates/events'

/**
 * Written in every language rather than asking who reads it first: these cost
 * no model, and each reader is then sent their own.
 */
function everyMessage (write: (language: Language) => DeliveryMessage): AlertMessages {
  return Object.fromEntries(LANGUAGES.map((language) => [language, write(language)]))
}

/**
 * Turns what the last sync produced into events people asked to hear about.
 *
 * Read from what was stored rather than passed along from each stage: a
 * notification then describes what is actually recorded, and cannot claim a
 * verdict or a finding that failed to be written.
 */
export async function notifyAfterSync (
  fastify: FastifyInstance,
  integration: Integration,
  outcome: { status: 'success' | 'partial' | 'failed'; errorMessage?: string },
  at: Date = new Date()
): Promise<void> {
  const scope = { orgId: integration.orgId, projectId: integration.projectId }
  const project = await fastify.models.Project.findOne({ _id: scope.projectId, orgId: scope.orgId })
  if (!project) return

  // An archived project is not being watched any more. A sync can still be run
  // against it by hand — the final figures are worth refreshing — but there is
  // nobody left to tell, and a closed project sending "health is now critical"
  // is the kind of message that teaches people to ignore the rest.
  //
  // Checked here as well as in the scheduler, because a sync started by hand
  // never passes through the scheduler at all.
  if (project.archived) return

  if (outcome.status === 'failed') {
    await dispatch(fastify, {
      ...scope,
      trigger: 'integration_failed',
      subject: 'integration_failed',
      messages: everyMessage((language) => {
        const t = eventText(language)
        return {
          title: t.connectionFailed(project.name),
          body: t.connectionBody(
            integration.name,
            outcome.errorMessage ?? t.reasonUnknown
          ).join('\n\n')
        }
      })
    }, at)

    // A failed run wrote no verdict and no findings, so the failure itself is
    // the only thing worth reporting.
    return
  }

  // Past here is news about the work, and only a project somebody says is
  // under way has any. A connection that stops working is reported above
  // whatever the project's state, because that is news about the connection —
  // and a project being set up is exactly when it matters most.
  //
  // The state is somebody's own statement, not a reading: it is left to a
  // person because nothing measurable tells a project paused from one between
  // phases. Syncing carries on regardless, so the figures are whole when it
  // starts again.
  if (project.status !== 'active') return

  const evaluation = await fastify.models.HealthEvaluation
    .findOne(scope)
    .sort({ periodStart: -1 })

  // Only a real transition, and never the first verdict: "we have measured this
  // for the first time" is news about the data, not about the project.
  if (evaluation?.changed && evaluation.previousStatus && evaluation.previousStatus !== 'unknown') {
    const { previousStatus, status, signals } = evaluation

    await dispatch(fastify, {
      ...scope,
      trigger: 'health_changed',
      // The identity is the state it moved to, so one change produces one
      // message however often the sync runs that day.
      subject: `health_changed:${evaluation.status}`,
      status,
      messages: everyMessage((language) => {
        const t = eventText(language)
        const reasons = signals.map((signal) => inLanguage(signal.message, language))
        return {
          title: t.healthChanged(project.name, status),
          body: [
            t.healthBody(project.name, previousStatus, status),
            reasons.length > 0 ? reasons.join('\n') : t.noSignal
          ].join('\n\n')
        }
      })
    }, at)
  }

  const openedToday = await fastify.models.Insight.find({
    ...scope,
    status: 'open',
    occurrences: 1
  })

  for (const insight of openedToday) {
    await dispatch(fastify, {
      ...scope,
      trigger: 'insight_opened',
      subject: `insight:${insight.dedupKey}`,
      severity: insight.severity,
      // The finding's own words, in each reader's language.
      messages: everyMessage((language) => {
        const t = eventText(language)
        return {
          title: t.insight(project.name, inLanguage(insight.title, language)),
          body: [
            inLanguage(insight.body, language),
            insight.suggestedAction ? t.suggested(inLanguage(insight.suggestedAction, language)) : '',
            insight.evidence.map((entry) => `${entry.metricKey}: ${entry.to}`).join('\n')
          ].filter(Boolean).join('\n\n')
        }
      })
    }, at)
  }
}
