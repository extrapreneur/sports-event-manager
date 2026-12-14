import type { Database } from './database'

// Row types (what you read from the DB)
type DbTables = Database['public']['Tables']

export type Tenant = DbTables['tenants']['Row']
// status/action/target_type are plain text at the DB level (CHECK
// constraints, not Postgres enums) — narrowed here (SEC-07).
export type AuditEvent = Omit<
  DbTables['audit_events']['Row'],
  'actor_role' | 'action' | 'target_type'
> & {
  actor_role: AuditActorRole
  action: AuditAction
  target_type: AuditTargetType
}
export type AuditEventInsert = DbTables['audit_events']['Insert']
export type AuthEvent = Omit<DbTables['auth_events']['Row'], 'event'> & {
  event: AuthEventType
}
export type UserRole = DbTables['user_roles']['Row']
export type Event = DbTables['events']['Row']
export type EventStage = DbTables['event_stages']['Row']
export type EventDistance = DbTables['event_distances']['Row']
export type EventInfoSection = DbTables['event_info_sections']['Row']
export type Workstation = DbTables['workstations']['Row']
export type WorkstationOperatingWindow = DbTables['workstation_operating_windows']['Row']
// item_type is a CHECK constraint, not a Postgres enum, so the generated Row
// type has it as `string` — narrow it here (same pattern as SmsQueueItem).
export type ChecklistItemType = 'info' | 'checkbox'
export type WorkstationTodo = Omit<DbTables['workstation_todos']['Row'], 'item_type'> & {
  item_type: ChecklistItemType
}
export type ChecklistItemCheck = DbTables['checklist_item_checks']['Row']
// Match migration 20260930084957's CHECK constraint. Deliberately NOT part of
// AuditAction: checklist_item_events is a separate table from audit_events
// because the actor is an official (audit_events.actor_role admits only
// admins) and fellow officials must be able to read it.
export type ChecklistItemEventAction = 'checked' | 'unchecked'
export type ChecklistItemEvent = Omit<DbTables['checklist_item_events']['Row'], 'action'> & {
  action: ChecklistItemEventAction
}
// N72: to-dos per stage. Written through save_task / set_task_done.
export type Task = DbTables['tasks']['Row']
export type TaskAssignee = DbTables['task_assignees']['Row']
// Match migration 20261127152421's CHECK constraint.
export type TaskEventAction = 'done' | 'undone'
export type TaskEvent = Omit<DbTables['task_events']['Row'], 'action'> & {
  action: TaskEventAction
}
// N86: checklist items under a task. Written through save_task_with_items /
// set_task_item_ticked; save_task_items is internal (no grant).
export type TaskItem = DbTables['task_items']['Row']
export type TaskItemTick = DbTables['task_item_ticks']['Row']
// Match migration 20261211152730's CHECK constraint.
export type TaskItemEventAction = 'ticked' | 'unticked'
export type TaskItemEvent = Omit<DbTables['task_item_events']['Row'], 'action'> & {
  action: TaskItemEventAction
}
export type Official = DbTables['officials']['Row']
// Client-safe projection: excludes invite_token and invite_token_expires_at,
// which are single-use bearer credentials that must never reach the browser (F-SEC-06).
// Also excludes privacy_accepted_at/gdpr_warning_sent_at (SEC-09) — internal GDPR
// bookkeeping the admin officials list has no use for.
export type OfficialListItem = Omit<
  Official,
  'invite_token' | 'invite_token_expires_at' | 'privacy_accepted_at' | 'gdpr_warning_sent_at'
>
// N23: an official's membership in an event. invite_status stays on Official.
export type OfficialEvent = DbTables['official_events']['Row']
export type Participant = DbTables['participants']['Row']
export type Assignment = DbTables['assignments']['Row']
export type Announcement = DbTables['announcements']['Row']
// N31: one Web Push subscription per device. Sent in addition to SMS.
export type PushSubscriptionRow = DbTables['push_subscriptions']['Row']
export type UserIceContactRow = DbTables['user_ice_contacts']['Row']
// status is plain text at the DB level (CHECK constraint, not a Postgres
// enum), so the generated Row type has it as `string` — narrow it here.
export type SmsQueueItem = Omit<DbTables['sms_queue']['Row'], 'status'> & {
  status: SmsQueueStatus
}

// Insert types (what you send to the DB when creating)
export type TenantInsert = DbTables['tenants']['Insert']
export type EventInsert = DbTables['events']['Insert']
export type EventStageInsert = DbTables['event_stages']['Insert']
export type WorkstationInsert = DbTables['workstations']['Insert']
export type WorkstationOperatingWindowInsert = DbTables['workstation_operating_windows']['Insert']
export type WorkstationTodoInsert = DbTables['workstation_todos']['Insert']
export type OfficialInsert = DbTables['officials']['Insert']
export type OfficialEventInsert = DbTables['official_events']['Insert']
export type ParticipantInsert = DbTables['participants']['Insert']
export type AssignmentInsert = DbTables['assignments']['Insert']
export type AnnouncementInsert = DbTables['announcements']['Insert']

// Update types (for partial updates)
export type EventUpdate = DbTables['events']['Update']
export type EventDistanceInsert = DbTables['event_distances']['Insert']
export type EventInfoSectionInsert = DbTables['event_info_sections']['Insert']
export type WorkstationUpdate = DbTables['workstations']['Update']
// ...add more as you need them

// Domain enums — stricter than the DB's plain text columns
// These match the CHECK constraints in migrations 0003 + 0007 + 0008
export type TenantRole = 'system_admin' | 'tenant_admin' | 'official' | 'participant'
export type EventStatus = 'draft' | 'published' | 'archived'
export type RaceType = 'distance' | 'time'
export type StageType = 'race' | 'non_race'
// All four values the assignments status CHECK allows
// (0003_phase6_schema.sql:244). Declared as a const tuple, with the type
// derived from it, so there is exactly one list: a zod enum or a UI dropdown
// can iterate the value and still be type-identical to anything annotated
// with AssignmentStatus. The previous two-value type had drifted from the
// CHECK, and actions.ts had forked its own four-value zod enum rather than
// deriving from it.
export const ASSIGNMENT_STATUSES = ['assigned', 'available', 'on_break', 'blocked'] as const
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number]
// N71 feedback — match the CHECK constraints in migration 20261127094110.
// Const tuples (same reason as ASSIGNMENT_STATUSES): the zod schema, the type
// picker and the system admin's three columns all iterate the same list.
export const FEEDBACK_TYPES = ['question', 'bug', 'feature'] as const
export type FeedbackType = (typeof FEEDBACK_TYPES)[number]
export const FEEDBACK_STATUSES = ['new', 'in_progress', 'done', 'declined'] as const
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number]
export type Feedback = Omit<DbTables['feedback']['Row'], 'type' | 'status' | 'user_role'> & {
  type: FeedbackType
  status: FeedbackStatus
  user_role: TenantRole
}
export type AnnouncementChannel = 'officials' | 'participants'
export type OfficialInviteStatus = 'invited' | 'confirmed' | 'removed'
export type SmsQueueStatus = 'pending' | 'sending' | 'sent' | 'failed'
// Match migration 0037's CHECK constraints (SEC-07).
// 'participant' (N74, migration 20261126144947) is written only by the
// leave_own_participant_entry RPC: the INSERT policy still admits admins only,
// so logAuditEvent() cannot write a participant row from app code.
export type AuditActorRole = 'system_admin' | 'tenant_admin' | 'participant'
export type AuditAction =
  | 'role_revoked'
  | 'tenant_created'
  | 'tenant_activated'
  | 'tenant_deactivated'
  | 'tenant_tier_changed'
  | 'official_invited'
  | 'announcement_published'
  // N20 (migration 20261015122735): SYS-02 admin management. Distinct from
  // 'role_revoked', which is the officials-removal path — keeping them apart
  // is what makes "who was made an admin, and by whom" answerable from the
  // log alone.
  | 'tenant_admin_granted'
  | 'tenant_admin_revoked'
  // N28 (migration 20261026134923): the global role, so these rows carry a
  // null tenant_id and no tenant admin can read them.
  | 'system_admin_granted'
  | 'system_admin_revoked'
  // N13 (migration 20261027143113): a system admin set or cleared a tenant's
  // alphanumeric SMS sender name.
  | 'tenant_sms_sender_changed'
  // N74 (migration 20261126144947): a participant cleared their own record
  // from the Account page, as opposed to an admin unlinking it.
  | 'participant_left_event'
  // N88 (migration 20261209145011): a system admin moved the start of a
  // tenant's SMS subscription year (tenants.sms_period_start).
  | 'tenant_sms_period_changed'
export type AuditTargetType = 'user_role' | 'tenant' | 'official' | 'announcement' | 'participant'
// Match migration 0038's CHECK constraint (SEC-07-rest). Separate from
// AuditAction/audit_events — see docs/adr/0001 category 5.
export type AuthEventType =
  | 'otp_send_succeeded'
  | 'otp_send_failed'
  | 'otp_send_rate_limited'
  | 'otp_send_rate_limit_error'
  | 'otp_verify_succeeded'
  | 'otp_verify_failed'
  | 'otp_verify_rate_limited'
  | 'otp_verify_rate_limit_error'
  // Match migration 0042's extended CHECK constraint (SEC-07 role-grant gap).
  | 'role_granted_via_invite_confirmation'

// Useful aggregate types for queries that join data
export type WorkstationWithDetails = Workstation & {
  operating_windows: WorkstationOperatingWindow[]
  todos: WorkstationTodo[]
}

export type AssignmentWithRefs = Assignment & {
  workstation: Workstation | null
  todo: WorkstationTodo | null
  official: Official
}
