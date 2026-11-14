/**
 * The shapes this provider returns. They are described here rather than being
 * treated as unknown objects so the mapper has something to check against, and
 * are deliberately permissive: fields the provider adds are ignored, and fields
 * it omits must be handled by the mapper.
 */
/** What this provider authenticates with. */
export interface Credentials {
  username: string;
  password: string;
}

export type RawWorkflowStatus = 'PENDING' | 'APPROVED' | 'REJECTED'

export type RawTaskStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED'

/**
 * Whether a node is work or a container for work.
 *
 * The provider counts only `PROCESS` nodes in its own `process_count`, so a
 * `MODULE` is a heading whose figures are rolled up from its children rather
 * than reported about itself.
 */
export type RawNodeType = 'MODULE' | 'PROCESS'

export interface RawFile {
  id?: number;
  name?: string;
  content_type?: string;
  size_bytes?: number;
  /** Points at a different host and is never followed; see the client. */
  download_url?: string;
}

export interface RawAction {
  id?: number;
  user_id?: number;
  user_name?: string;
  organization?: string;
  type?: string;
  comment?: string;
  progress_percent?: number;
  created_at?: string;
  workflow_status?: RawWorkflowStatus;
  /** Present once a decision has been made, for approvals and rejections alike. */
  reviewed_at?: string;
  reviewer_name?: string;
  review_comment?: string;
  files?: RawFile[];
}

/**
 * One entry in the plan, at any depth.
 *
 * The tree is recursive and the same shape describes every level of it: a
 * heading with children and a leaf carrying actions differ only by `type`
 * and by whether `children` has anything in it.
 */
export interface RawNode {
  id?: number;
  /** Absent at the top of a branch, so it is not a reliable way in. */
  parent_id?: number;
  type?: RawNodeType;
  wbs?: string;
  name?: string;
  description?: string;
  start_date?: string;
  finish_date?: string;
  duration_days?: number;
  status?: RawTaskStatus;
  planned_status?: RawTaskStatus;
  planned_status_date?: string;
  deliverable?: string;
  progress_percent?: number;
  pending_updates?: number;
  actions?: RawAction[];
  children?: RawNode[];
}

/**
 * A named division within a stage.
 *
 * `modules` is the array's name rather than a statement about its contents:
 * the entries in it are ordinary nodes, and whether one is a heading or a piece
 * of work is said by its own `type`.
 */
export interface RawGroup {
  id?: number;
  name?: string;
  progress_percent?: number;
  process_count?: number;
  modules?: RawNode[];
}

/**
 * A phase of the project, carrying the weight it contributes to the whole.
 *
 * `weight_percent` is a commercial decision that lives only here — testing
 * counting for four times as much as the opening meeting is a term of the
 * contract, not something that can be worked out from the tasks.
 */
export interface RawStage {
  id?: number;
  name?: string;
  weight_percent?: number;
  /**
   * The phase's own schedule.
   *
   * Dates rather than timestamps, and the finish is the last day of the phase
   * rather than the moment it ends.
   */
  start_date?: string;
  finish_date?: string;
  progress_percent?: number;
  /** `progress_percent` scaled by this stage's weight. */
  weighted_progress?: number;
  process_count?: number;
  groups?: RawGroup[];
}

export interface RawProjectData {
  /** The sum of every stage's `weighted_progress`; the figure of record. */
  progress_percent?: number;
  stage_count?: number;
  /** Counts `PROCESS` nodes only, headings excluded. */
  process_count?: number;
  stages?: RawStage[];
}

export interface RawProjectResponse {
  /** Who the credentials belong to. Describes the caller, not the project. */
  user?: Record<string, unknown>;
  data?: RawProjectData;
}

export interface RawLoginResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
}
