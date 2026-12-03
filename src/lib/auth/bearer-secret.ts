import { timingSafeEqual } from 'node:crypto'

/**
 * Whether an Authorization header carries `Bearer <secret>` (B36).
 *
 * For the machine-called routes that have no session and a shared secret as
 * their only guard: the two cron routes (CRON_SECRET, called by pg_cron via
 * pg_net) and the tournament engine's officials list
 * (TOURNAMENT_ENGINE_SECRET).
 *
 * Fails closed: an unset or empty secret, or a missing header, is false,
 * never "no auth configured, proceed".
 *
 * Constant time, so the response time does not reveal how much of a guess
 * was right. timingSafeEqual needs equal lengths, and a length mismatch is a
 * plain no; that reveals the secret's length, which is not secret (the
 * values are long random strings).
 */
export function hasBearerSecret(header: string | null, secret: string | undefined): boolean {
  if (!secret || !header) return false
  const expected = Buffer.from(`Bearer ${secret}`)
  const actual = Buffer.from(header)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}
