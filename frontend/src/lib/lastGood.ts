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
  /** Requests started, the newest one settled (answered or failed), and that request's view.
   *  An older answer may never overwrite a newer view's data, but an answer for the same view as
   *  the newest settled request is that view's data and is kept (reviews of #277 and #278). */
  started?: number;
  written?: number;
  settledKey?: string | null;
  /** The newest request whose answer was stored: an older answer never replaces a newer one. */
  stored?: number;
}

export async function keepLastGood<T>(request: Promise<T>, slot: LastGoodSlot<T>, key: string): Promise<T | null> {
  const mine = (slot.started = (slot.started ?? 0) + 1);
  const settle = () => {
    if (mine > (slot.written ?? 0)) {
      slot.written = mine;
      slot.settledKey = key;
    }
  };
  try {
    const value = await request;
    const newest = mine > (slot.written ?? 0);
    settle();
    if (newest || (slot.settledKey === key && mine > (slot.stored ?? 0))) {
      slot.stored = mine;
      slot.key = key;
      slot.value = value;
      return value;
    }
    // Lost the race to a newer request for another view: never hand out this view's stale data there.
    return slot.key === key ? slot.value : null;
  } catch {
    settle();   // a newer request that failed still blocks older answers for other views
    return slot.key === key ? slot.value : null;
  }
}
