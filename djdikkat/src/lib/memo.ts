/************************************************************
 * DJ DIKKAT - Music Bot
 * Promise memo
 * One shared promise per key (banners drawn once per language).
 * A rejected promise is dropped, so one failed draw doesn't
 * fail every later message until the next restart.
 * Author: Yanoee
 ************************************************************/

export function memoPromise<K, V>(map: Map<K, Promise<V>>, key: K, make: () => Promise<V>): Promise<V> {
  const hit = map.get(key);
  if (hit) return hit;
  const made = make();
  map.set(key, made);
  made.catch(() => { if (map.get(key) === made) map.delete(key); });
  return made;
}
