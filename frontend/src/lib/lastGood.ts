/**
 * Keeps the last good answer of a secondary request across refreshes of the same view (review of
 * #277): one failed /charging-economics call during a live refresh used to resolve to null and
 * unmount every economics panel. A failure now returns the previous answer for the same key; a
 * failure on the first load of a key (or after the view changed) is still null, so nothing from
 * another period is shown.
 */
export interface LastGoodSlot<T> {
  key: string | null;
  value: T | null;
  /** Requests started / the newest one settled (answered or failed). A late answer for an older
   *  request never overwrites a newer one (reviews of #277 and #278). */
  started?: number;
  written?: number;
}

export async function keepLastGood<T>(request: Promise<T>, slot: LastGoodSlot<T>, key: string): Promise<T | null> {
  const mine = (slot.started = (slot.started ?? 0) + 1);
  try {
    const value = await request;
    if (mine > (slot.written ?? 0)) {
      slot.written = mine;
      slot.key = key;
      slot.value = value;
      return value;
    }
    // Lost the race to a newer request: answer like a failure, never with another view's data (review of #278).
    return slot.key === key ? slot.value : null;
  } catch {
    // A newer request that failed still counts as the newest settled one, so an older answer that
    // lands later cannot overwrite the slot (review of #278).
    if (mine > (slot.written ?? 0)) slot.written = mine;
    return slot.key === key ? slot.value : null;
  }
}
