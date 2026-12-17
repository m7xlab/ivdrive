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
}

export async function keepLastGood<T>(request: Promise<T>, slot: LastGoodSlot<T>, key: string): Promise<T | null> {
  try {
    const value = await request;
    slot.key = key;
    slot.value = value;
    return value;
  } catch {
    return slot.key === key ? slot.value : null;
  }
}
