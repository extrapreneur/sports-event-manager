import { describe, expect, it } from 'vitest'
import { hasBearerSecret } from './bearer-secret'

const SECRET = 's3cr3t-value-0123456789'

describe('hasBearerSecret', () => {
  it('accepts the right secret', () => {
    expect(hasBearerSecret(`Bearer ${SECRET}`, SECRET)).toBe(true)
  })

  it('fails closed when the secret is unset or empty', () => {
    expect(hasBearerSecret('Bearer ', undefined)).toBe(false)
    expect(hasBearerSecret('Bearer ', '')).toBe(false)
    expect(hasBearerSecret('Bearer undefined', undefined)).toBe(false)
  })

  it('rejects a missing header', () => {
    expect(hasBearerSecret(null, SECRET)).toBe(false)
    expect(hasBearerSecret('', SECRET)).toBe(false)
  })

  it('rejects a wrong value of the same length', () => {
    const wrong = SECRET.slice(0, -1) + (SECRET.endsWith('9') ? '8' : '9')
    expect(hasBearerSecret(`Bearer ${wrong}`, SECRET)).toBe(false)
  })

  it('rejects a wrong length without throwing', () => {
    expect(hasBearerSecret(`Bearer ${SECRET}x`, SECRET)).toBe(false)
    expect(hasBearerSecret(`Bearer ${SECRET.slice(1)}`, SECRET)).toBe(false)
  })

  it('rejects the bare secret and other schemes', () => {
    expect(hasBearerSecret(SECRET, SECRET)).toBe(false)
    expect(hasBearerSecret(`bearer ${SECRET}`, SECRET)).toBe(false)
    expect(hasBearerSecret(`Basic ${SECRET}`, SECRET)).toBe(false)
  })
})
