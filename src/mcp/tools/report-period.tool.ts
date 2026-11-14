import { z } from 'zod'
import { McpToolDefinition } from './tool.types'
import { instantOnDate, reportWeeks, weekBounds } from '../../shared/time'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/**
 * The dates a weekly report is written for, worked out here because a model
 * counting weeks across month ends gets them wrong.
 */
const tool: McpToolDefinition = {
  name: 'get_report_period',
  title: 'Weekly report period',
  description:
    'The dates of a weekly report: the reporting week, Monday to Sunday, the plan week after it, ' +
    'and which week of the project the reporting week is, counted from the week the project ' +
    'started. Call this first and pass the dates it returns to the other tools, rather than ' +
    'working any of them out.',
  inputShape: {
    weeksAgo: z.number().int().min(0).max(52).default(1)
      .describe('0 is the week in progress, 1 the last complete one, 2 the one before that'),
    weekOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
      .describe('Any day of a particular week, YYYY-MM-DD. Takes precedence over weeksAgo')
  },

  async run ({ scope, models, timeZone }, args) {
    const project = await models.Project.findOne({ _id: scope.projectId, orgId: scope.orgId }).select('startDate')
    if (!project) throw new Error('Project not found')

    const now = new Date()
    const { reporting, plan } = reportWeeks(now, timeZone, {
      weekOf: args.weekOf as string | undefined,
      weeksAgo: args.weeksAgo as number | undefined
    })

    // The week the project started in is its first, whichever day it started.
    let projectWeek: number | null = null
    if (project.startDate) {
      const first = weekBounds(instantOnDate(project.startDate.toISOString().slice(0, 10), timeZone), timeZone)
      const week = Math.round((reporting.start.getTime() - first.start.getTime()) / WEEK_MS) + 1
      projectWeek = week >= 1 ? week : null
    }

    return {
      reporting: { from: reporting.firstDay, to: reporting.lastDay },
      plan: { from: plan.firstDay, to: plan.lastDay },
      projectWeek,
      // A week still running has only part of its days measured, and a report
      // that does not say so reads as a whole week's figures.
      complete: reporting.end <= now
    }
  }
}

export default tool
