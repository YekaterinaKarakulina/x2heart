// The options that are set, so that a default fills each undefined one when
// the result is spread over the defaults.
export function Defined<T extends object>(opts: T): Partial<T> {
  return Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) as Partial<T>
}
