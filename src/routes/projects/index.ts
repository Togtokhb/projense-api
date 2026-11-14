import { FastifyPluginAsync } from 'fastify'
import aiSummaryRoutes from './ai-summaries'
import healthRoutes from './health'
import insightRoutes from './insights'
import metricRoutes from './metrics'
import {
  CreateProjectBody,
  ListProjectsQuery,
  ProjectListResponse,
  DeleteProjectResponse,
  ProjectParams,
  ProjectResponse,
  UpdateProjectBody
} from '../../modules/projects/project.schema'
import {
  archiveProject,
  deleteProject,
  unarchiveProject,
  createProject,
  getProject,
  listProjects,
  updateProject
} from '../../modules/projects/project.service'

// Mounted at /projects by autoload, which derives the prefix from this directory.
const projects: FastifyPluginAsync = async (fastify): Promise<void> => {
  // Autoload only reads the index file of a directory, so sibling route files
  // are registered from here. They inherit the /projects prefix.
  await fastify.register(metricRoutes)
  await fastify.register(healthRoutes)
  await fastify.register(insightRoutes)
  await fastify.register(aiSummaryRoutes)

  // Reading is open to every member of the organization; writing needs a manager.
  const canRead = fastify.authorize('viewer')
  const canWrite = fastify.authorize('manager')

  fastify.get('/', {
    onRequest: canRead,
    schema: {
      tags: ['Projects'],
      querystring: ListProjectsQuery,
      response: { 200: ProjectListResponse }
    }
  }, async (request) => {
    return listProjects(fastify, request.user.orgId, request.query as ListProjectsQuery)
  })

  fastify.post('/', {
    config: { audit: { action: 'project.created', resource: 'project' } },
    onRequest: canWrite,
    schema: {
      tags: ['Projects'],
      body: CreateProjectBody,
      response: { 201: ProjectResponse }
    }
  }, async (request, reply) => {
    const project = await createProject(fastify, request.user.orgId, request.body as CreateProjectBody)
    return reply.code(201).send(project)
  })

  fastify.get('/:id', {
    onRequest: canRead,
    schema: {
      tags: ['Projects'],
      params: ProjectParams,
      response: { 200: ProjectResponse }
    }
  }, async (request) => {
    return getProject(fastify, request.user.orgId, (request.params as ProjectParams).id)
  })

  fastify.patch('/:id', {
    config: { audit: { action: 'project.updated', resource: 'project' } },
    onRequest: canWrite,
    schema: {
      tags: ['Projects'],
      params: ProjectParams,
      body: UpdateProjectBody,
      response: { 200: ProjectResponse }
    }
  }, async (request) => {
    return updateProject(
      fastify,
      request.user.orgId,
      (request.params as ProjectParams).id,
      request.body as UpdateProjectBody
    )
  })

  fastify.post('/:id/archive', {
    config: { audit: { action: 'project.archived', resource: 'project' } },
    onRequest: canWrite,
    schema: {
      tags: ['Projects'],
      summary: 'Take a project out of the way, keeping its history',
      params: ProjectParams,
      response: { 200: ProjectResponse }
    }
  }, async (request) => {
    return archiveProject(fastify, request.user.orgId, (request.params as ProjectParams).id)
  })

  fastify.post('/:id/unarchive', {
    config: { audit: { action: 'project.unarchived', resource: 'project' } },
    onRequest: canWrite,
    schema: {
      tags: ['Projects'],
      summary: 'Put it back, saying what it was saying before',
      params: ProjectParams,
      response: { 200: ProjectResponse }
    }
  }, async (request) => {
    return unarchiveProject(fastify, request.user.orgId, (request.params as ProjectParams).id)
  })

  // Refused for anything that has collected measurements: those are written
  // once a day and cannot be rebuilt, so a project with history is archived
  // instead. What is left is the project created by mistake.
  fastify.delete('/:id', {
    config: { audit: { action: 'project.deleted', resource: 'project' } },
    onRequest: canWrite,
    schema: {
      tags: ['Projects'],
      summary: 'Delete a project that never collected anything',
      params: ProjectParams,
      response: { 200: DeleteProjectResponse }
    }
  }, async (request) => {
    return deleteProject(fastify, request.user.orgId, (request.params as ProjectParams).id)
  })
}

export default projects
