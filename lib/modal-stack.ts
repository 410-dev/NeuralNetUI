/**
 * Which parts of the page open dialogs make inert. Each dialog covers what was beside it when it opened; an element
 * is usable again when the last dialog covering it is gone, in whatever order the dialogs close (a dialog and the one
 * inside it can leave in the same moment, the outer one first).
 */
type Coverable = { inert: boolean };

const open = new Set<Set<Coverable>>();
/** Elements made inert here. One that was inert already belongs to somebody else and is left alone. */
const held = new Set<Coverable>();

function update(elements: Iterable<Coverable>) {
  for (const element of elements) {
    const covered = [...open].some(cover => cover.has(element));
    if (covered && !element.inert) { element.inert = true; held.add(element); }
    else if (!covered && held.delete(element)) element.inert = false;
  }
}

/** Covers these elements until the returned function is called. */
export function coverElements(elements: Coverable[]): () => void {
  const cover = new Set(elements);
  open.add(cover); update(cover);
  return () => { if (open.delete(cover)) update(cover); };
}
