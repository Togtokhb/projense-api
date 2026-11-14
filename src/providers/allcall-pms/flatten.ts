import { RawNode, RawProjectData } from './api.types'

/**
 * One node of the plan, lifted out of the tree with the context it needs.
 *
 * Walking the tree and reading a node's fields are separate jobs, so they are
 * separate steps: this one knows the shape of the response and nothing about
 * what the fields mean, and the mapper knows what the fields mean and nothing
 * about how they were reached.
 */
export interface FlatNode {
  /** The node as the provider returned it, its children removed. */
  node: Omit<RawNode, 'children'>;
  /**
   * The phase this node sits in, by the phase's own id.
   *
   * The id rather than the name, because the name is what a phase is called
   * today and the figures that group work by phase must survive a rename.
   */
  stageExternalId?: string;
  /**
   * The division within the phase, as it is called. A label rather than a
   * reference: AllCall numbers its groups but Projense stores none of them,
   * so there is nothing to point at.
   */
  groupLabel?: string;
  /** The heading this node hangs from, by that heading's external id. */
  parentExternalId?: string;
  /** How far below the group this node sits; a group's own entries are 0. */
  depth: number;
  /**
   * Whether this node is a container rather than a piece of work.
   *
   * True for a declared `MODULE`, and also for anything that has children
   * whatever it calls itself. A node counted alongside its own children would
   * be counted twice, and of the two ways to be wrong, leaving a heading out
   * of the totals is the recoverable one.
   */
  isContainer: boolean;
}

/**
 * How deep the walk will go.
 *
 * The response nests to three levels today. The limit is not about the plan
 * getting deeper but about the walk ending: a payload whose `children` points
 * back at an ancestor would otherwise be followed until memory ran out.
 */
const MAX_DEPTH = 12

/** The identity a node is addressed by, matching what the mapper reads. */
export function nodeExternalId (node: RawNode): string | undefined {
  if (node.id !== undefined) return String(node.id)
  return node.wbs !== undefined && node.wbs !== '' ? node.wbs : undefined
}

/**
 * Turns the stage/group/node tree into a flat list, innermost context kept.
 *
 * Nothing is dropped and nothing is judged: a node with no identity is still
 * returned, because deciding what is unusable is the mapper's job and doing it
 * here would hide it from the mapper's tests.
 */
export function flattenProject (data: RawProjectData | undefined): FlatNode[] {
  const flat: FlatNode[] = []

  for (const stage of data?.stages ?? []) {
    const stageExternalId = stage.id === undefined ? undefined : String(stage.id)

    for (const group of stage.groups ?? []) {
      // An empty name is left out rather than stored, since it would read as
      // a division that exists and has none.
      const groupLabel = group.name !== undefined && group.name !== '' ? group.name : undefined

      walk(group.modules ?? [], stageExternalId, groupLabel, undefined, 0, flat)
    }
  }

  return flat
}

function walk (
  nodes: RawNode[],
  stageExternalId: string | undefined,
  groupLabel: string | undefined,
  parentExternalId: string | undefined,
  depth: number,
  into: FlatNode[]
): void {
  if (depth > MAX_DEPTH) return

  for (const node of nodes) {
    const { children, ...rest } = node
    const hasChildren = Array.isArray(children) && children.length > 0

    into.push({
      node: rest,
      stageExternalId,
      groupLabel,
      parentExternalId,
      depth,
      isContainer: node.type === 'MODULE' || hasChildren
    })

    if (!hasChildren) continue

    // A heading with no identity cannot be named as a parent, so its children
    // are recorded as belonging to whatever the heading itself belonged to.
    // Losing one level of nesting keeps the branch; dropping it loses the work.
    walk(children, stageExternalId, groupLabel, nodeExternalId(node) ?? parentExternalId, depth + 1, into)
  }
}
