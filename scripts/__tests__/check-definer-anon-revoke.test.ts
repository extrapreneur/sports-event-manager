import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// B32: scripts/check-definer-anon-revoke.mjs fails CI when a migration creates
// a SECURITY DEFINER function without revoking EXECUTE from anon in the same
// file. Each case writes a migration to a temp dir and runs the script on it.

const SCRIPT = path.resolve(import.meta.dirname, '../check-definer-anon-revoke.mjs')
const AFTER_FLOOR = '20261203090000_test.sql'
const BEFORE_FLOOR = '20261201090000_test.sql'

let dir: string | undefined

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

function run(files: Record<string, string>) {
  dir = mkdtempSync(path.join(tmpdir(), 'definer-guard-'))
  for (const [name, sql] of Object.entries(files)) writeFileSync(path.join(dir, name), sql)
  const result = spawnSync('node', [SCRIPT, dir], { encoding: 'utf8' })
  return { status: result.status, out: result.stdout + result.stderr }
}

const definer = (name = 'f', extra = '') => `
create or replace function public.${name}(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  -- revoke execute on function public.${name}(uuid) from anon;  (inside the body)
  return '{}'::jsonb;
end
$$;
${extra}`

describe('check-definer-anon-revoke.mjs', () => {
  it('passes on the real migrations', () => {
    const result = spawnSync('node', [SCRIPT], {
      encoding: 'utf8',
      cwd: path.resolve(import.meta.dirname, '../..'),
    })
    expect(result.stdout + result.stderr).toContain('Every SECURITY DEFINER function revokes anon')
    expect(result.status).toBe(0)
  })

  it('fails on a definer function with no revoke', () => {
    const { status, out } = run({ [AFTER_FLOOR]: definer() })
    expect(status).toBe(1)
    expect(out).toMatch(/20261203090000_test\.sql:\d+\s+f/)
  })

  it('passes when the revoke names anon', () => {
    const { status } = run({
      [AFTER_FLOOR]: definer(
        'f',
        'revoke execute on function public.f(uuid) from public, anon;\ngrant execute on function public.f(uuid) to authenticated;'
      ),
    })
    expect(status).toBe(0)
  })

  it('does not count a revoke that leaves anon out', () => {
    const { status } = run({
      [AFTER_FLOOR]: definer('f', 'revoke all on function public.f(uuid) from public;'),
    })
    expect(status).toBe(1)
  })

  it('does not count a revoke that is only in a comment or the body', () => {
    const { status } = run({
      [AFTER_FLOOR]: definer('f', '-- revoke execute on function public.f(uuid) from anon;'),
    })
    expect(status).toBe(1)
  })

  it('does not count a revoke for a different function', () => {
    const { status } = run({
      [AFTER_FLOOR]: definer('f', 'revoke execute on function public.f_other(uuid) from anon;'),
    })
    expect(status).toBe(1)
  })

  it('sees security definer written after the body', () => {
    const sql = `create function public.g() returns int as $fn$ select 1 $fn$ language sql security definer;`
    expect(run({ [AFTER_FLOOR]: sql }).status).toBe(1)
  })

  it('ignores invoker functions', () => {
    const sql = `create function public.g() returns int language sql security invoker as $$ select 1 $$;`
    expect(run({ [AFTER_FLOOR]: sql }).status).toBe(0)
  })

  it('accepts a declared anon-execute helper', () => {
    const { status } = run({
      [AFTER_FLOOR]: `-- anon-execute: f — RLS helper on a table anon can read\n${definer()}`,
    })
    expect(status).toBe(0)
  })

  it('skips migrations older than the floor', () => {
    expect(run({ [BEFORE_FLOOR]: definer() }).status).toBe(0)
  })
})
