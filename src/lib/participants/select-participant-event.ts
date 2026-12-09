// N85: which of a participant's events the participant view shows.

export interface SelectableEvent {
  id: string
  startDate: string | null
  endDate: string | null
}

export function selectParticipantEvent(
  storedId: string | null,
  events: ReadonlyArray<SelectableEvent>,
  today: string
): string | null {
  if (events.length === 0) return null
  if (events.length === 1) return events[0].id
  if (storedId && events.some((e) => e.id === storedId)) return storedId

  // Upcoming = not over yet. An event that is running today still counts:
  // it is the one the participant is racing in.
  const upcoming = events
    .filter((e) => e.startDate !== null && (e.endDate ?? e.startDate) >= today)
    .sort((a, b) => (a.startDate! < b.startDate! ? -1 : a.startDate! > b.startDate! ? 1 : 0))
  if (upcoming.length > 0) return upcoming[0].id

  // No dates yet usually means not planned yet, so still ahead of anything
  // that is over.
  const undated = events.find((e) => e.startDate === null)
  if (undated) return undated.id

  // Everything is over: the latest one is the one the participant last raced.
  // Every event here is dated (undated ones returned above).
  return events.reduce((latest, e) => (e.startDate! > latest.startDate! ? e : latest)).id
}
