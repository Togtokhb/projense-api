import { test } from 'node:test'
import * as assert from 'node:assert'
import { flattenProject, nodeExternalId } from '../../../src/providers/allcall-pms/flatten'
import { RawProjectData } from '../../../src/providers/allcall-pms/api.types'

/**
 * A plan small enough to read that still has every shape the real one has: a
 * group whose entries are plain work, a heading with children, a heading
 * nested inside another heading, and a leaf carrying actions.
 */
const project: RawProjectData = {
  progress_percent: 14,
  stage_count: 2,
  process_count: 4,
  stages: [
    {
      id: 1,
      name: 'I үе шат',
      weight_percent: 10,
      progress_percent: 100,
      weighted_progress: 10,
      process_count: 1,
      groups: [
        {
          id: 6,
          name: 'Requirement',
          modules: [
            { id: 25, type: 'PROCESS', wbs: '1.1', name: 'Төслийг нээх', status: 'COMPLETED', progress_percent: 100 }
          ]
        }
      ]
    },
    {
      id: 2,
      name: 'II үе шат',
      weight_percent: 20,
      progress_percent: 21,
      weighted_progress: 4.2,
      process_count: 3,
      groups: [
        {
          id: 7,
          name: 'Architecture & Technical Design',
          modules: [
            {
              id: 1,
              type: 'MODULE',
              wbs: '3',
              name: 'Architecture & Design',
              status: 'IN_PROGRESS',
              progress_percent: 34,
              children: [
                {
                  id: 2,
                  parent_id: 1,
                  type: 'PROCESS',
                  wbs: '3.1',
                  name: 'Business Architecture',
                  status: 'COMPLETED',
                  progress_percent: 100,
                  actions: [
                    { id: 5, user_name: 'Батбэх', workflow_status: 'PENDING', progress_percent: 100 }
                  ]
                },
                {
                  id: 9,
                  parent_id: 1,
                  type: 'MODULE',
                  wbs: '3.8',
                  name: 'Technical Verification',
                  status: 'NOT_STARTED',
                  progress_percent: 17,
                  children: [
                    { id: 10, parent_id: 9, type: 'PROCESS', wbs: '3.8.1', name: 'Dev Environment', status: 'IN_PROGRESS', progress_percent: 90 },
                    { id: 11, parent_id: 9, type: 'PROCESS', wbs: '3.8.2', name: 'PBX Prototype', status: 'IN_PROGRESS', progress_percent: 65 }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  ]
}

const byId = (flat: ReturnType<typeof flattenProject>, id: string) =>
  flat.find((entry) => nodeExternalId(entry.node) === id)!

test('returns every node in the tree, headings included', async () => {
  const flat = flattenProject(project)

  assert.deepStrictEqual(
    flat.map((entry) => nodeExternalId(entry.node)).sort(),
    ['1', '10', '11', '2', '25', '9']
  )
})

test('the nodes that are work match the count the provider states', async () => {
  const flat = flattenProject(project)
  const work = flat.filter((entry) => !entry.isContainer)

  assert.strictEqual(work.length, project.process_count)
})

test('a node is told which phase and division it sits in', async () => {
  const flat = flattenProject(project)

  // The phase by its id, which a rename does not move; the division by its
  // name, because nothing stores a row for one.
  assert.strictEqual(byId(flat, '25').stageExternalId, '1')
  assert.strictEqual(byId(flat, '25').groupLabel, 'Requirement')
  // Not 'Architecture & Design': a heading is a task of its own, so it is
  // named as a parent rather than repeated as a container.
  assert.strictEqual(byId(flat, '10').groupLabel, 'Architecture & Technical Design')
})

test('a heading is named as the parent of its children', async () => {
  const flat = flattenProject(project)

  assert.strictEqual(byId(flat, '1').parentExternalId, undefined)
  assert.strictEqual(byId(flat, '2').parentExternalId, '1')
  assert.strictEqual(byId(flat, '9').parentExternalId, '1')
  assert.strictEqual(byId(flat, '10').parentExternalId, '9')
})

test('depth counts from the group down', async () => {
  const flat = flattenProject(project)

  assert.strictEqual(byId(flat, '1').depth, 0)
  assert.strictEqual(byId(flat, '2').depth, 1)
  assert.strictEqual(byId(flat, '10').depth, 2)
})

test('a heading is a container and a leaf is not', async () => {
  const flat = flattenProject(project)

  assert.strictEqual(byId(flat, '1').isContainer, true)
  assert.strictEqual(byId(flat, '9').isContainer, true)
  assert.strictEqual(byId(flat, '10').isContainer, false)
  assert.strictEqual(byId(flat, '25').isContainer, false)
})

test('anything with children is a container whatever it calls itself', async () => {
  const flat = flattenProject({
    stages: [{
      name: 'Шат',
      groups: [{
        name: 'Групп',
        modules: [{
          id: 1,
          // Says it is work, yet has children. Counting it alongside them
          // would count the same work twice.
          type: 'PROCESS',
          name: 'Mislabelled',
          children: [{ id: 2, type: 'PROCESS', name: 'Child' }]
        }]
      }]
    }]
  })

  assert.strictEqual(byId(flat, '1').isContainer, true)
  assert.strictEqual(byId(flat, '2').isContainer, false)
})

test('children are left behind, so a node carries only itself', async () => {
  const flat = flattenProject(project)

  assert.ok(!('children' in byId(flat, '1').node))
  assert.strictEqual(byId(flat, '1').node.name, 'Architecture & Design')
})

test('actions travel with the node that owns them', async () => {
  const flat = flattenProject(project)

  assert.strictEqual(byId(flat, '2').node.actions?.length, 1)
  assert.strictEqual(byId(flat, '10').node.actions, undefined)
})

test('a heading with no identity passes its own parent down', async () => {
  const flat = flattenProject({
    stages: [{
      name: 'Шат',
      groups: [{
        name: 'Групп',
        modules: [{
          id: 1,
          type: 'MODULE',
          name: 'Named',
          children: [{
            // No id and no wbs: it cannot be pointed at.
            type: 'MODULE',
            name: 'Anonymous',
            children: [{ id: 3, type: 'PROCESS', name: 'Grandchild' }]
          }]
        }]
      }]
    }]
  })

  // The branch is kept and the grandchild hangs from the heading that can be
  // named, rather than being dropped along with the level that cannot.
  assert.strictEqual(byId(flat, '3').parentExternalId, '1')
  assert.strictEqual(byId(flat, '3').depth, 2)
})

test('a node that points back at itself does not walk for ever', async () => {
  const loop: Record<string, unknown> = { id: 1, type: 'MODULE', name: 'Loop' }
  loop.children = [loop]

  const flat = flattenProject({
    stages: [{ name: 'Шат', groups: [{ name: 'Групп', modules: [loop] }] }]
  })

  // It terminates, and the depth it stopped at is the stated limit.
  assert.ok(flat.length > 0 && flat.length <= 14)
  assert.ok(flat.every((entry) => entry.depth <= 12))
})

test('nothing to walk is an empty list, not a failure', async () => {
  assert.deepStrictEqual(flattenProject(undefined), [])
  assert.deepStrictEqual(flattenProject({}), [])
  assert.deepStrictEqual(flattenProject({ stages: [{ name: 'Шат', groups: [] }] }), [])
})

test('a group with no name leaves the division unnamed', async () => {
  const flat = flattenProject({
    stages: [{ id: 9, name: 'Шат', groups: [{ modules: [{ id: 1, type: 'PROCESS', name: 'Ажил' }] }] }]
  })

  assert.strictEqual(byId(flat, '1').stageExternalId, '9')
  // Absent rather than empty: a division that exists and has no name would
  // read the same as one that was never there.
  assert.strictEqual(byId(flat, '1').groupLabel, undefined)
})

test('a group may hold work and headings side by side', async () => {
  const flat = flattenProject({
    stages: [{
      name: 'III үе шат',
      groups: [{
        name: 'Software',
        modules: [
          {
            id: 29,
            type: 'MODULE',
            wbs: '4.1',
            name: 'Core Platform',
            children: [{ id: 61, parent_id: 29, type: 'PROCESS', wbs: '4.1.1', name: 'Authentication' }]
          },
          // A long-running piece of work sitting next to the headings rather
          // than inside one. The array's name says nothing about this.
          { id: 44, type: 'PROCESS', wbs: '4.6', name: 'Quality assurance' }
        ]
      }]
    }]
  })

  assert.strictEqual(byId(flat, '44').isContainer, false)
  assert.strictEqual(byId(flat, '44').parentExternalId, undefined)
  assert.strictEqual(byId(flat, '44').depth, 0)
  assert.strictEqual(byId(flat, '44').groupLabel, 'Software')

  assert.strictEqual(byId(flat, '61').parentExternalId, '29')
  assert.strictEqual(flat.filter((entry) => !entry.isContainer).length, 2)
})
