#!/usr/bin/env node
// B32: every SECURITY DEFINER function a migration creates must carry an
// explicit `revoke execute on function public.f(...) from ... anon` in the
// same file.
//
// Why a guard on top of the default privileges that migration
// 20261202140818 fixed: those defaults only cover a function when it is
// CREATED. `create or replace` on a function that already exists keeps its old
// ACL, so replacing one of the older functions keeps whatever EXECUTE grants
// it had. A DEFINER function runs with its owner's rights and bypasses RLS,
// so a forgotten grant is an unauthenticated API endpoint (B30:
// get_user_id_by_phone, confirm_official_invite). Writing the revoke next to
// the function makes the decision visible in review, whatever the database's
// defaults are.
//
// A function that anon must be able to call on purpose (an RLS helper on a
// table anon can read, see 20261202140818) is declared with a comment in the
// same file instead:
//
//   -- anon-execute: <function_name> — <why>
//
// Scope: migrations whose version is at or above FLOOR. Older ones predate the
// rule and are already applied; the ones that matter were fixed by B30/B32.
// Whole-tree scan from disk rather than a diff, like
// check-guc-transaction-local.mjs, so there is no base ref to get wrong.
//
// Usage: node scripts/check-definer-anon-revoke.mjs [migrationsDir]

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DIR = process.argv[2] ?? 'supabase/migrations'
const FLOOR = '20261202140818'

// Blanks `--` line comments (outside single-quoted strings) so a revoke that is
// only documented, or commented out, does not count. Keeps newlines so line
// numbers stay true to the file.
function stripLineComments(sql) {
  let out = ''
  let inString = false
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]
    if (inString) {
      out += c
      if (c === "'") inString = false
      continue
    }
    if (c === "'") {
      inString = true
      out += c
      continue
    }
    if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') {
        out += ' '
        i++
      }
      out += '\n'
      continue
    }
    out += c
  }
  return out
}

// Returns the text of one CREATE FUNCTION statement with its dollar-quoted body
// removed: the header and the trailing options, which is where `security
// definer` can appear (before or after the body). `start` is the index just
// after the argument list.
function statementOptions(sql, start) {
  let out = ''
  let i = start
  while (i < sql.length) {
    const c = sql[i]
    if (c === ';') break
    if (c === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))
      if (tag) {
        const close = sql.indexOf(tag[0], i + tag[0].length)
        if (close === -1) break
        i = close + tag[0].length
        out += ' '
        continue
      }
    }
    if (c === "'") {
      // A single-quoted body (`as 'select 1'`).
      const close = sql.indexOf("'", i + 1)
      if (close === -1) break
      i = close + 1
      out += ' '
      continue
    }
    out += c
    i++
  }
  return out
}

function closingParen(sql, open) {
  let depth = 0
  for (let i = open; i < sql.length; i++) {
    if (sql[i] === '(') depth++
    else if (sql[i] === ')' && --depth === 0) return i
  }
  return -1
}

function lineOf(sql, index) {
  return sql.slice(0, index).split('\n').length
}

const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .filter((f) => (f.match(/^(\d+)_/)?.[1] ?? '') >= FLOOR)
  .sort()

const violations = []

for (const file of files) {
  const raw = readFileSync(join(DIR, file), 'utf8')
  const sql = stripLineComments(raw)

  const declaredPublic = new Set(
    [...raw.matchAll(/^--\s*anon-execute:\s*(?:public\.)?([a-z_][a-z0-9_]*)/gim)].map((m) =>
      m[1].toLowerCase()
    )
  )

  const createRe =
    /\bcreate\s+(?:or\s+replace\s+)?function\s+(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?\s*\(/gi
  let m
  while ((m = createRe.exec(sql)) !== null) {
    const name = m[1].toLowerCase()
    const open = m.index + m[0].length - 1
    const close = closingParen(sql, open)
    if (close === -1) continue
    if (!/\bsecurity\s+definer\b/i.test(statementOptions(sql, close + 1))) continue
    if (declaredPublic.has(name)) continue

    const revokeRe = new RegExp(
      String.raw`\brevoke\b[^;]*\bon\s+function\s+(?:"?public"?\.)?"?${name}"?\b[^;]*\bfrom\b[^;]*\banon\b`,
      'i'
    )
    if (!revokeRe.test(sql)) {
      violations.push({ file, line: lineOf(sql, m.index), name })
    }
  }
}

if (violations.length > 0) {
  console.error('SECURITY DEFINER function without an explicit revoke from anon:\n')
  for (const v of violations) {
    console.error(`  ${DIR}/${v.file}:${v.line}  ${v.name}`)
  }
  console.error(
    '\nA SECURITY DEFINER function bypasses RLS. If anon can execute it, anyone\n' +
      'with the public anon key can call it through /rest/v1/rpc without signing\n' +
      "in. `create or replace` keeps an existing function's grants, so the\n" +
      'database defaults are not enough. Add, in the same migration:\n\n' +
      '  revoke execute on function public.<name>(<arg types>) from public, anon;\n\n' +
      'and grant what the function is for (`to authenticated` for an RPC that\n' +
      'signed-in users call, `to service_role` for a service-client-only one).\n' +
      'If anon must call it on purpose (an RLS helper on a table anon reads),\n' +
      'say so with a comment line instead:\n\n' +
      '  -- anon-execute: <name> — <why>\n\n' +
      'See B32 and migration 20261202140818.'
  )
  process.exit(1)
}

console.log(
  `Every SECURITY DEFINER function revokes anon. Checked ${files.length} migration${files.length === 1 ? '' : 's'}.`
)
