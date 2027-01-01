/**
 * Reading stored settings that this version's checks refuse, without losing the rest. One refused value (an option a
 * newer or older version writes differently, a field added since) must never cost the connections and models, so the
 * refused places are replaced by this version's defaults, one round at a time, and everything else stays as stored.
 */
export type ConfigIssue = { path: PropertyKey[] };
export type ConfigCheck<T> = { success: true; data: T } | { success: false; issues: ConfigIssue[] };

const MAX_ROUNDS = 12;
const isObject = (value: unknown): value is Record<PropertyKey, unknown> => Boolean(value) && typeof value === "object";
const at = (value: unknown, path: PropertyKey[]) => path.reduce<unknown>((current, key) => isObject(current) ? current[key] : undefined, value);

export function salvageConfig<T>(stored: unknown, defaults: unknown, check: (value: unknown) => ConfigCheck<T>): { config: T; replaced: string[] } | undefined {
  if (!isObject(stored) || Array.isArray(stored)) return undefined;
  const draft = structuredClone(stored) as Record<PropertyKey, unknown>, replaced = new Set<string>(), removed = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const result = check(draft);
    if (result.success) return { config: result.data, replaced: [...replaced] };
    let changed = false;
    // Places put right in this round: other complaints about what was inside them are settled with them.
    const settled = new Set<string>();
    for (const { path } of result.issues) {
      // A list entry that is refused keeps its neighbours, but is never silently dropped or replaced by something else:
      // losing a connection or a model is for a person to decide. Values inside an entry can fall back to "not set".
      if (!path.length || typeof path.at(-1) === "number") return undefined;
      // The refused place itself first: its default, then not set at all. When neither helps, the group around it, but
      // never beyond a list entry.
      if (path.some((_, index) => settled.has(path.slice(0, index + 1).map(String).join(".")))) continue;
      const entry = path.findLastIndex(key => typeof key === "number");
      let fixed = false;
      for (let length = path.length; length > entry + 1 && !fixed; length--) {
        const place = path.slice(0, length), parent = at(draft, place.slice(0, -1)), key = place.at(-1)!, name = place.map(String).join(".");
        if (!isObject(parent)) continue;
        // The defaults' own list entries say nothing about a stored one.
        const fallback = entry < 0 ? at(defaults, place) : undefined;
        if (fallback !== undefined && !replaced.has(name)) parent[key] = structuredClone(fallback);
        else if (key in parent && !removed.has(name)) { delete parent[key]; removed.add(name); }
        else continue;
        replaced.add(name); settled.add(name); fixed = true;
      }
      if (!fixed) return undefined;
      changed = true;
    }
    if (!changed) return undefined;
  }
  return undefined;
}
