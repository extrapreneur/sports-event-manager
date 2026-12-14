-- ============================================================================
-- Migration 20261211152730: checklist items under a task (N86)
-- ============================================================================
--
-- N72 made a task a single checkbox (tasks.done). N86 adds a checklist under
-- it: admins define the items in the task dialog, the task's assignees tick
-- them. Ticking the last unticked item sets the task done. A task with no
-- items behaves exactly as in N72.
--
-- ADDITIVE ONLY. save_task, set_task_done and the task_events action check
-- are not touched. The new RPCs write tasks.done* and task_events with the
-- same values and actions ('done'/'undone') set_task_done writes.
--
-- THREE TABLES:
--   task_items       — the checklist rows, ordered by position.
--   task_item_ticks  — current state: a row means ticked, one per item (the
--                      primary key is the idempotency guarantee). Shared by
--                      every assignee of the task; no timeslot, unlike
--                      checklist_item_checks, because a task is not a shift.
--   task_item_events — write-once trail of ticked/unticked, like task_events.
--
-- CONSISTENCY IS IN THE FOREIGN KEYS, as in N72:
--   (event_id, tenant_id)          -> events (id, tenant_id)        all three
--   task_items (task_id, event_id) -> tasks (id, event_id)
--   ticks/events (item_id, task_id, event_id) -> task_items (id, task_id, event_id)
-- RLS reads tenant_id and task_id, the archive lock reads event_id: none of
-- them can disagree with the item or the task.
--
-- READS mirror N72, not event_member_read_<table>: officials read only the
-- items and ticks of tasks they are assigned to (is_task_assignee), since they
-- cannot see other tasks at all. task_item_events is admin-only, like
-- task_events; officials see "ticked by Anna" through task_item_ticks.
--
-- WRITES go through RPCs only; authenticated gets SELECT and nothing else.
--   save_task_with_items() — the task dialog's single call: save_task() and
--                            save_task_items() in one transaction (REL-01).
--   save_task_items()      — internal, no grant: one write path for items.
--   set_task_item_ticked() — an assignee or admin ticks or unticks one item.
--
-- AUTO-COMPLETE. "All ticked" = the task has at least one item and every item
-- has a tick. The task's done flag follows only when that value FLIPS during
-- the call (a tick, an untick, or a list edit), so a Done set by hand is
-- never silently reverted: unticking an item reverts done only if every item
-- was ticked before the untick, and the dialog's own Done checkbox survives
-- the item save. An empty list after a save leaves done alone. Each RPC
-- locks the task row first, so two assignees ticking the last two items at
-- once, or an admin saving the list while an official ticks, are serialised
-- and see each other's write.
--
-- ARCHIVE LOCK (z_archive_lock, 20261029085340):
--   task_items        every write — the event's setup.
--   task_item_ticks   every write — unticking is a delete.
--   task_item_events  insert and update.
--
-- Forward-fix: additive
--   Rollback: in a new timestamped migration:
--             drop function if exists public.save_task_with_items(uuid, uuid, uuid, uuid, text, text, text, timestamptz, timestamptz, boolean, uuid[], jsonb);
--             drop function if exists public.set_task_item_ticked(uuid, boolean);
--             drop function if exists public.save_task_items(uuid, uuid, uuid, jsonb);
--             drop table if exists public.task_item_events;
--             drop table if exists public.task_item_ticks;
--             drop table if exists public.task_items;
--   Data:     no data loss — new tables and functions only. The rows the new
--             RPCs write to tasks and task_events have the same shape
--             set_task_done() writes; dropping the new objects leaves them
--             valid.
--   Blast:    none for the currently deployed code, which does not know any
--             of these objects exist.
--   Window:   compatible — nothing deployed reads or writes them yet.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tables
-- ----------------------------------------------------------------------------

create table if not exists public.task_items (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants (id) on delete cascade,
  event_id   uuid not null,
  task_id    uuid not null,
  label      text not null check (char_length(btrim(label)) between 1 and 500),
  position   integer not null check (position >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint task_items_event_tenant_fkey
    foreign key (event_id, tenant_id) references public.events (id, tenant_id)
    on delete cascade,
  constraint task_items_task_event_fkey
    foreign key (task_id, event_id) references public.tasks (id, event_id)
    on delete cascade,
  -- Target for task_item_ticks and task_item_events (item_id, task_id, event_id).
  constraint task_items_id_task_event_key unique (id, task_id, event_id)
);

-- The dialog and MYSCH-01: one task's items in order. Also serves the cascade
-- from tasks.
create index if not exists task_items_task_id_position_idx on public.task_items (task_id, position);
-- Serves the cascade from events.
create index if not exists task_items_event_id_idx on public.task_items (event_id);

comment on table public.task_items is
  'N86: checklist items under a task. Written only through save_task_with_items().';

create table if not exists public.task_item_ticks (
  item_id        uuid primary key,
  task_id        uuid not null,
  event_id       uuid not null,
  tenant_id      uuid not null references public.tenants (id) on delete cascade,
  -- Who ticked it, for "ticked by Anna 14:02". The name is denormalised like
  -- tasks.done_by_name so it survives the account and needs no join.
  ticked_by      uuid references auth.users (id) on delete set null,
  ticked_by_name text,
  ticked_at      timestamptz not null default now(),
  constraint task_item_ticks_event_tenant_fkey
    foreign key (event_id, tenant_id) references public.events (id, tenant_id)
    on delete cascade,
  constraint task_item_ticks_item_fkey
    foreign key (item_id, task_id, event_id) references public.task_items (id, task_id, event_id)
    on delete cascade
);

create index if not exists task_item_ticks_task_id_idx on public.task_item_ticks (task_id);
create index if not exists task_item_ticks_event_id_idx on public.task_item_ticks (event_id);

comment on table public.task_item_ticks is
  'N86: current tick state of task items; a row means ticked. Written only by set_task_item_ticked().';

create table if not exists public.task_item_events (
  id            uuid primary key default gen_random_uuid(),
  item_id       uuid not null,
  task_id       uuid not null,
  event_id      uuid not null,
  tenant_id     uuid not null references public.tenants (id) on delete cascade,
  actor_user_id uuid references auth.users (id) on delete set null,
  -- Denormalised at write time, like task_events.actor_name.
  actor_name    text,
  action        text not null check (action in ('ticked', 'unticked')),
  created_at    timestamptz not null default now(),
  constraint task_item_events_event_tenant_fkey
    foreign key (event_id, tenant_id) references public.events (id, tenant_id)
    on delete cascade,
  constraint task_item_events_item_fkey
    foreign key (item_id, task_id, event_id) references public.task_items (id, task_id, event_id)
    on delete cascade
);

create index if not exists task_item_events_item_id_created_at_idx
  on public.task_item_events (item_id, created_at desc);
create index if not exists task_item_events_tenant_id_idx on public.task_item_events (tenant_id);
create index if not exists task_item_events_event_id_idx on public.task_item_events (event_id);

comment on table public.task_item_events is
  'N86: write-once trail of task item ticks. Written only by set_task_item_ticked().';

-- ----------------------------------------------------------------------------
-- 2. Grants
-- ----------------------------------------------------------------------------
-- REVOKE FIRST: Supabase's default privileges hand every new public table ALL
-- to authenticated and SELECT to anon (see 20261127094110_feedback.sql).
-- service_role keeps its default; the local seed.sql restores it after reset.

revoke all on public.task_items from anon, authenticated;
revoke all on public.task_item_ticks from anon, authenticated;
revoke all on public.task_item_events from anon, authenticated;

grant select on public.task_items to authenticated;
grant select on public.task_item_ticks to authenticated;
grant select on public.task_item_events to authenticated;

-- ----------------------------------------------------------------------------
-- 3. RLS
-- ----------------------------------------------------------------------------

alter table public.task_items enable row level security;
alter table public.task_item_ticks enable row level security;
alter table public.task_item_events enable row level security;

drop policy if exists tenant_admin_manage_task_items on public.task_items;
create policy tenant_admin_manage_task_items on public.task_items
  for all to authenticated
  using (public.get_user_role(tenant_id) = 'tenant_admin' or public.is_system_admin())
  with check (public.get_user_role(tenant_id) = 'tenant_admin' or public.is_system_admin());

drop policy if exists assignee_read_task_items on public.task_items;
create policy assignee_read_task_items on public.task_items
  for select to authenticated
  using (public.is_task_assignee(task_id));

drop policy if exists tenant_admin_manage_task_item_ticks on public.task_item_ticks;
create policy tenant_admin_manage_task_item_ticks on public.task_item_ticks
  for all to authenticated
  using (public.get_user_role(tenant_id) = 'tenant_admin' or public.is_system_admin())
  with check (public.get_user_role(tenant_id) = 'tenant_admin' or public.is_system_admin());

drop policy if exists assignee_read_task_item_ticks on public.task_item_ticks;
create policy assignee_read_task_item_ticks on public.task_item_ticks
  for select to authenticated
  using (public.is_task_assignee(task_id));

drop policy if exists tenant_admin_manage_task_item_events on public.task_item_events;
create policy tenant_admin_manage_task_item_events on public.task_item_events
  for all to authenticated
  using (public.get_user_role(tenant_id) = 'tenant_admin' or public.is_system_admin())
  with check (public.get_user_role(tenant_id) = 'tenant_admin' or public.is_system_admin());

-- ----------------------------------------------------------------------------
-- 4. Archive lock
-- ----------------------------------------------------------------------------

drop trigger if exists z_archive_lock on public.task_items;
create trigger z_archive_lock before insert or update or delete on public.task_items
  for each row execute function public.enforce_child_archive_lock();

drop trigger if exists z_archive_lock on public.task_item_ticks;
create trigger z_archive_lock before insert or update or delete on public.task_item_ticks
  for each row execute function public.enforce_child_archive_lock();

drop trigger if exists z_archive_lock on public.task_item_events;
create trigger z_archive_lock before insert or update on public.task_item_events
  for each row execute function public.enforce_child_archive_lock();

-- ----------------------------------------------------------------------------
-- 5. save_task_items — internal: replace a task's item list, diffed by id
-- ----------------------------------------------------------------------------
-- p_items is an array of { id?: uuid, label: text } in display order. An
-- element with an id updates that item (keeping its tick and trail); one
-- without inserts a new item; an existing item missing from the list is
-- deleted with its tick and trail (cascade).
--
-- Returns { ids, task_done, task_done_changed }; ids in list order.
--
-- No grant: only save_task_with_items() calls it, so items have one write
-- path and one return shape to keep stable. The admin check stays as defense
-- in depth in case a grant is ever added back.

create or replace function public.save_task_items(
  p_tenant_id uuid,
  p_event_id  uuid,
  p_task_id   uuid,
  p_items     jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_keep    uuid[];
  v_before  boolean;
  v_after   boolean;
  v_count   integer;
  v_changed boolean := false;
  v_done    boolean;
  v_actor   text;
  v_ids     uuid[];
begin
  if auth.uid() is null or not (
    coalesce(public.is_system_admin(), false)
    or exists (
      select 1 from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.tenant_id = p_tenant_id
        and ur.role = 'tenant_admin'
    )
  ) then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Invalid task items payload' using errcode = '22023';
  end if;

  -- Lock the task first: serialises against set_task_item_ticked on the same
  -- task, so the "all ticked" before/after below sees every committed tick.
  perform 1
  from public.tasks t
  where t.id = p_task_id
    and t.tenant_id = p_tenant_id
    and t.event_id = p_event_id
  for update;

  if not found then
    raise exception 'task not found' using errcode = 'P0002';
  end if;

  -- Shape: every element an object with a non-blank label of at most 500
  -- characters, and an id that is absent, null or a uuid.
  if exists (
    select 1
    from jsonb_array_elements(p_items) as e(v)
    where jsonb_typeof(e.v) <> 'object'
       or jsonb_typeof(e.v -> 'label') is distinct from 'string'
       or char_length(btrim(e.v ->> 'label')) not between 1 and 500
       or (
         e.v ->> 'id' is not null
         and (e.v ->> 'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       )
  ) then
    raise exception 'Invalid task items payload' using errcode = '22023';
  end if;

  select coalesce(array_agg((e.v ->> 'id')::uuid), '{}'::uuid[])
  into v_keep
  from jsonb_array_elements(p_items) as e(v)
  where e.v ->> 'id' is not null;

  -- Every id must be an item of this task, and appear once.
  if cardinality(v_keep) <> (select count(distinct k) from unnest(v_keep) as k)
     or exists (
       select 1
       from unnest(v_keep) as k(id)
       where not exists (
         select 1 from public.task_items i
         where i.id = k.id and i.task_id = p_task_id
       )
     )
  then
    raise exception 'Invalid task items payload' using errcode = '22023';
  end if;

  select count(*) > 0 and count(*) = count(k.item_id)
  into v_before
  from public.task_items i
  left join public.task_item_ticks k on k.item_id = i.id
  where i.task_id = p_task_id;

  delete from public.task_items
  where task_id = p_task_id
    and not (id = any (v_keep));

  update public.task_items i
  set label      = btrim(e.v ->> 'label'),
      position   = e.ord - 1,
      updated_at = now()
  from jsonb_array_elements(p_items) with ordinality as e(v, ord)
  where e.v ->> 'id' is not null
    and i.id = (e.v ->> 'id')::uuid
    and (i.label is distinct from btrim(e.v ->> 'label') or i.position <> e.ord - 1);

  insert into public.task_items (tenant_id, event_id, task_id, label, position)
  select p_tenant_id, p_event_id, p_task_id, btrim(e.v ->> 'label'), e.ord - 1
  from jsonb_array_elements(p_items) with ordinality as e(v, ord)
  where e.v ->> 'id' is null;

  select count(*), count(*) > 0 and count(*) = count(k.item_id),
         coalesce(array_agg(i.id order by i.position), '{}'::uuid[])
  into v_count, v_after, v_ids
  from public.task_items i
  left join public.task_item_ticks k on k.item_id = i.id
  where i.task_id = p_task_id;

  -- The done flag follows only a flip of "all ticked" caused by this edit,
  -- and an empty list leaves it alone (a task without items is N72's).
  if v_count > 0 and v_before is distinct from v_after then
    select o.name into v_actor
    from public.officials o
    where o.user_id = auth.uid() and o.tenant_id = p_tenant_id
    -- A re-invited official holds a 'removed' and a 'confirmed' row for the
    -- same user (migration 0020); take the live one (Sentry VIADAL-EVENT-PROD-6).
    order by (o.invite_status = 'confirmed') desc
    limit 1;

    update public.tasks
    set done         = v_after,
        done_at      = case when v_after then now() end,
        done_by      = case when v_after then auth.uid() end,
        done_by_name = case when v_after then v_actor end,
        updated_at   = now()
    where id = p_task_id
      and done is distinct from v_after;

    v_changed := found;

    if v_changed then
      insert into public.task_events (task_id, event_id, tenant_id, actor_user_id, actor_name, action)
      values (
        p_task_id, p_event_id, p_tenant_id, auth.uid(), v_actor,
        case when v_after then 'done' else 'undone' end
      );
    end if;
  end if;

  select t.done into v_done from public.tasks t where t.id = p_task_id;

  return jsonb_build_object(
    'ids', to_jsonb(v_ids),
    'task_done', v_done,
    'task_done_changed', v_changed
  );
end;
$$;

comment on function public.save_task_items(uuid, uuid, uuid, jsonb) is
  'N86: internal, called only by save_task_with_items(). Replaces a task''s item list, diffed by id, '
  'and sets the task''s done flag when "all items ticked" flips. Returns { ids, task_done, '
  'task_done_changed }. Raises 42501, 22023 (bad payload or foreign item id), P0002 (task not '
  'found), P0004 (archived event).';

revoke execute on function public.save_task_items(uuid, uuid, uuid, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6. save_task_with_items — the task dialog's single write
-- ----------------------------------------------------------------------------
-- save_task() then save_task_items(), in one transaction (REL-01): a new task
-- can no longer be saved without its items, and a retry cannot create a
-- second task.
--
-- KEEP IN STEP WITH save_task: the first eleven parameters are save_task's,
-- passed through unchanged. Whenever save_task's signature changes, this
-- function must change with it in the same migration.
--
-- p_items null leaves the item list alone (like p_done null leaves the flag
-- alone); an empty array removes every item.
--
-- Returns { id, item_ids, task_done, task_done_changed }. task_done_changed
-- is the net change over the whole call — the dialog's Done checkbox and the
-- item reconcile together — and false for a new task left undone. grep every
-- .rpc('save_task_with_items' call site before changing the shape (RPC
-- return-shape contracts, migrations.md).

create or replace function public.save_task_with_items(
  p_tenant_id    uuid,
  p_event_id     uuid,
  p_task_id      uuid,
  p_stage_id     uuid,
  p_name         text,
  p_description  text,
  p_color        text,
  p_starts_at    timestamptz,
  p_deadline     timestamptz,
  p_done         boolean,
  p_assignee_ids uuid[],
  p_items        jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_done_before boolean := false;
  v_task_id     uuid;
  v_item_ids    uuid[];
  v_done        boolean;
begin
  -- save_task() does the authorisation; this read only feeds the
  -- task_done_changed comparison and is never returned on its own.
  if p_task_id is not null then
    select t.done into v_done_before
    from public.tasks t
    where t.id = p_task_id
      and t.tenant_id = p_tenant_id
      and t.event_id = p_event_id;
  end if;

  v_task_id := (public.save_task(
    p_tenant_id, p_event_id, p_task_id, p_stage_id, p_name, p_description,
    p_color, p_starts_at, p_deadline, p_done, p_assignee_ids
  ) ->> 'id')::uuid;

  if p_items is not null then
    perform public.save_task_items(p_tenant_id, p_event_id, v_task_id, p_items);
  end if;

  select coalesce(array_agg(i.id order by i.position), '{}'::uuid[])
  into v_item_ids
  from public.task_items i
  where i.task_id = v_task_id;

  select t.done into v_done from public.tasks t where t.id = v_task_id;

  return jsonb_build_object(
    'id', v_task_id,
    'item_ids', to_jsonb(v_item_ids),
    'task_done', v_done,
    'task_done_changed', v_done is distinct from coalesce(v_done_before, false)
  );
end;
$$;

comment on function public.save_task_with_items(uuid, uuid, uuid, uuid, text, text, text, timestamptz, timestamptz, boolean, uuid[], jsonb) is
  'N86: save_task() and save_task_items() in one transaction. Tenant admins and system admins only. '
  'p_items null leaves the items alone. Returns { id, item_ids, task_done, task_done_changed }. '
  'Raises what save_task() and save_task_items() raise. Must change with save_task''s signature.';

revoke execute on function public.save_task_with_items(uuid, uuid, uuid, uuid, text, text, text, timestamptz, timestamptz, boolean, uuid[], jsonb) from public, anon;
grant execute on function public.save_task_with_items(uuid, uuid, uuid, uuid, text, text, text, timestamptz, timestamptz, boolean, uuid[], jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- 7. set_task_item_ticked — tick or untick one item
-- ----------------------------------------------------------------------------
-- Admins of the task's tenant and its confirmed assignees. Setting the state
-- it already has is a no-op that writes no trail row. The task's done flag
-- follows only a flip of "all ticked": ticking the last item sets done, and
-- an untick reverts done only if every item was ticked before it.
--
-- Returns { id, ticked, ticked_at, ticked_by_name, task_done,
-- task_done_changed }.

create or replace function public.set_task_item_ticked(p_item_id uuid, p_ticked boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task_id        uuid;
  v_event_id       uuid;
  v_tenant_id      uuid;
  v_before         boolean;
  v_after          boolean;
  v_task_changed   boolean := false;
  v_actor          text;
  v_ticked         boolean;
  v_ticked_at      timestamptz;
  v_ticked_by_name text;
  v_done           boolean;
begin
  if auth.uid() is null or p_ticked is null then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  select i.task_id, i.event_id, i.tenant_id
  into v_task_id, v_event_id, v_tenant_id
  from public.task_items i
  where i.id = p_item_id;

  if v_task_id is null then
    raise exception 'task item not found' using errcode = 'P0002';
  end if;

  if not (
    coalesce(public.is_system_admin(), false)
    or exists (
      select 1 from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.tenant_id = v_tenant_id
        and ur.role = 'tenant_admin'
    )
    or public.is_task_assignee(v_task_id)
  ) then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  -- Lock the task: two assignees ticking the last two items at once would
  -- otherwise each miss the other's uncommitted tick and neither set done.
  perform 1 from public.tasks t where t.id = v_task_id for update;

  -- The item may have been deleted by a list save that held the lock.
  if not exists (select 1 from public.task_items i where i.id = p_item_id) then
    raise exception 'task item not found' using errcode = 'P0002';
  end if;

  select count(*) = count(k.item_id)
  into v_before
  from public.task_items i
  left join public.task_item_ticks k on k.item_id = i.id
  where i.task_id = v_task_id;

  select o.name into v_actor
  from public.officials o
  where o.user_id = auth.uid() and o.tenant_id = v_tenant_id
  -- A re-invited official holds a 'removed' and a 'confirmed' row for the
  -- same user (migration 0020); take the live one (Sentry VIADAL-EVENT-PROD-6).
  order by (o.invite_status = 'confirmed') desc
  limit 1;

  if p_ticked then
    insert into public.task_item_ticks (item_id, task_id, event_id, tenant_id, ticked_by, ticked_by_name)
    values (p_item_id, v_task_id, v_event_id, v_tenant_id, auth.uid(), v_actor)
    on conflict (item_id) do nothing;
  else
    delete from public.task_item_ticks where item_id = p_item_id;
  end if;

  if found then
    insert into public.task_item_events (item_id, task_id, event_id, tenant_id, actor_user_id, actor_name, action)
    values (
      p_item_id, v_task_id, v_event_id, v_tenant_id, auth.uid(), v_actor,
      case when p_ticked then 'ticked' else 'unticked' end
    );
  end if;

  select count(*) = count(k.item_id)
  into v_after
  from public.task_items i
  left join public.task_item_ticks k on k.item_id = i.id
  where i.task_id = v_task_id;

  if v_before is distinct from v_after then
    update public.tasks
    set done         = v_after,
        done_at      = case when v_after then now() end,
        done_by      = case when v_after then auth.uid() end,
        done_by_name = case when v_after then v_actor end,
        updated_at   = now()
    where id = v_task_id
      and done is distinct from v_after;

    v_task_changed := found;

    if v_task_changed then
      insert into public.task_events (task_id, event_id, tenant_id, actor_user_id, actor_name, action)
      values (
        v_task_id, v_event_id, v_tenant_id, auth.uid(), v_actor,
        case when v_after then 'done' else 'undone' end
      );
    end if;
  end if;

  select true, k.ticked_at, k.ticked_by_name
  into v_ticked, v_ticked_at, v_ticked_by_name
  from public.task_item_ticks k
  where k.item_id = p_item_id;

  select t.done into v_done from public.tasks t where t.id = v_task_id;

  return jsonb_build_object(
    'id', p_item_id,
    'ticked', coalesce(v_ticked, false),
    'ticked_at', v_ticked_at,
    'ticked_by_name', v_ticked_by_name,
    'task_done', v_done,
    'task_done_changed', v_task_changed
  );
end;
$$;

comment on function public.set_task_item_ticked(uuid, boolean) is
  'N86: ticks or unticks a task item and records a task_item_events row in one transaction; sets the '
  'task''s done flag when "all items ticked" flips. Tenant admins, system admins and the task''s '
  'confirmed assignees only. Returns { id, ticked, ticked_at, ticked_by_name, task_done, '
  'task_done_changed }. No-op when the item already has the state. Raises 42501, P0002, P0004.';

revoke execute on function public.set_task_item_ticked(uuid, boolean) from public, anon;
grant execute on function public.set_task_item_ticked(uuid, boolean) to authenticated;

-- ============================================================================
-- DONE
-- ============================================================================
-- Verify with:
--   select tgrelid::regclass, tgtype from pg_trigger
--   where tgname = 'z_archive_lock' and tgrelid::regclass::text like 'task_item%';
--   select tablename, policyname, cmd from pg_policies
--   where tablename like 'task_item%' order by 1, 2;
--   select grantee, table_name, privilege_type from information_schema.role_table_grants
--   where table_name like 'task_item%' order by 1, 2, 3;
--   select has_function_privilege('authenticated', 'public.save_task_items(uuid, uuid, uuid, jsonb)', 'execute');  -- false
