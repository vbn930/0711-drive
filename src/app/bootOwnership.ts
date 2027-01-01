/** A fulfilled boot resource must be owned immediately or freed if its boot is obsolete.
 * Promise.all may reject while sibling loaders are still running. */
export async function adoptBootResource<T>(
  load: Promise<T>,
  stale: () => boolean,
  adopt: (value: T) => void,
  dispose: (value: T) => void,
): Promise<T> {
  const value = await load;
  if (stale()) dispose(value);
  else adopt(value);
  return value;
}
