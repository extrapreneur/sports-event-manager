import { logger } from '@/lib/logger'
import { createSupabaseServerClient } from '@/lib/supabase/server'

// N68f: names for the ids in a restore preview's access lists. The report
// holds ids only (decision 5); names come from live at display time. A user
// removed after the backup often has no live row left with their user_id, so
// a missing name is normal and the page falls back to a short id.
//
// The session client: the system admin reads every tenant's officials,
// participants and events through is_system_admin() in their policies.

export interface AccessNames {
  users: Map<string, string>
  events: Map<string, string>
  /** A lookup failed: some names may be missing that live does have. */
  failed: boolean
}

const OP = 'GET /admin/backups/preview'

export async function resolveAccessNames(
  tenantId: string,
  userIds: string[],
  eventIds: string[]
): Promise<AccessNames> {
  const supabase = await createSupabaseServerClient()
  const users = [...new Set(userIds)]
  const events = [...new Set(eventIds)]

  const [officials, participants, eventRows] = await Promise.all([
    users.length
      ? supabase
          .from('officials')
          .select('user_id, name')
          .eq('tenant_id', tenantId)
          .in('user_id', users)
      : null,
    users.length
      ? supabase
          .from('participants')
          .select('user_id, name')
          .eq('tenant_id', tenantId)
          .in('user_id', users)
      : null,
    events.length
      ? supabase.from('events').select('id, name').eq('tenant_id', tenantId).in('id', events)
      : null,
  ])

  const failed = [officials, participants, eventRows].some((r) => r?.error)
  if (failed) {
    logger.error('Looking up names for a restore preview failed', undefined, {
      op: OP,
      tenantId,
      officials: officials?.error?.code,
      participants: participants?.error?.code,
      events: eventRows?.error?.code,
    })
  }

  const userNames = new Map<string, string>()
  // The roster name first: it is what admins see elsewhere for the person.
  for (const row of [...(officials?.data ?? []), ...(participants?.data ?? [])]) {
    if (row.user_id && row.name && !userNames.has(row.user_id)) userNames.set(row.user_id, row.name)
  }
  const eventNames = new Map((eventRows?.data ?? []).map((row) => [row.id, row.name]))

  return { users: userNames, events: eventNames, failed }
}
