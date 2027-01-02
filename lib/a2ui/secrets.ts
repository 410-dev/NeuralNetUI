import { getAt, isBinding, pointerTokens, setAt, type Json, type SurfaceState } from "./runtime.ts";

/**
 * Where a surface's password fields keep what is typed. An address inside a list template is relative to its row, so it
 * stands for every place that ends the same way: leaving out too much costs a retyped field, too little a password.
 */
function secretPaths(surface: SurfaceState) {
  const exact: string[][] = [], endings: string[][] = [];
  for (const component of Object.values(surface.components)) {
    if (component.component !== "TextField" || component.variant !== "obscured" || !isBinding(component.value)) continue;
    const path = component.value["@path"];
    exact.push(pointerTokens(path));
    if (!path.startsWith("/")) endings.push(pointerTokens(path));
  }
  return { exact, endings };
}
const same = (left: string[], right: string[]) => left.length === right.length && left.every((token, at) => token === right[at]);
const pointer = (tokens: string[]) => `/${tokens.map(token => token.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;

/** The data model as it may be kept in the browser: without what password fields hold. */
export function withoutSecrets(surface: SurfaceState, model: Json): Json {
  const { exact, endings } = secretPaths(surface);
  if (!exact.length) return model;
  const copy = (node: Json, at: string[]): Json => {
    if (exact.some(path => same(path, at)) || endings.some(path => same(path, at.slice(-path.length)))) return null;
    if (Array.isArray(node)) return node.map((item, index) => copy(item, [...at, String(index)]));
    return node && typeof node === "object" ? Object.fromEntries(Object.entries(node).map(([key, item]) => [key, copy(item, [...at, key])])) : node;
  };
  return copy(model, []);
}

/** A kept data model for use again: its password fields start as the surface sent them. */
export function withSurfaceSecrets(surface: SurfaceState, kept: Json): Json {
  const { exact, endings } = secretPaths(surface);
  if (!exact.length) return kept;
  const found: string[][] = [];
  const walk = (node: Json, at: string[]) => {
    if (exact.some(path => same(path, at)) || endings.some(path => same(path, at.slice(-path.length)))) { found.push(at); return; }
    if (node && typeof node === "object") for (const [key, item] of Object.entries(node)) walk(item, [...at, key]);
  };
  walk(kept, []);
  let model = kept;
  // An empty text, not a removal: in a list, removing would move the other rows.
  for (const at of found) model = setAt(model, pointer(at), getAt(surface.dataModel, pointer(at)) ?? "");
  return model;
}
