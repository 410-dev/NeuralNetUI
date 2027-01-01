/** What the sidebar can hold besides New chat, which is always its first row. The order here is the order under More. */
export const SIDEBAR_NAV_IDS = ["search", "agent", "schedules", "drive", "computer", "storage"] as const;
export type SidebarNavId = (typeof SIDEBAR_NAV_IDS)[number];

export const DEFAULT_SIDEBAR_PINNED: SidebarNavId[] = ["search", "agent", "schedules"];

/** The pinned rows in the person's order. Unknown and repeated ids are dropped; an empty list keeps everything under More. */
export function normalizeSidebarPinned(input: unknown): SidebarNavId[] {
  if (!Array.isArray(input)) return [...DEFAULT_SIDEBAR_PINNED];
  return [...new Set(input)].filter((id): id is SidebarNavId => (SIDEBAR_NAV_IDS as readonly unknown[]).includes(id));
}

/** Splits the items that can be opened now into the pinned rows and the ones under More. */
export function splitSidebarNav<T extends { id: SidebarNavId }>(items: readonly T[], pinned: readonly SidebarNavId[]) {
  const find = (id: SidebarNavId) => items.find(item => item.id === id);
  const present = (item: T | undefined): item is T => item !== undefined;
  return { pinned: pinned.map(find).filter(present), more: SIDEBAR_NAV_IDS.filter(id => !pinned.includes(id)).map(find).filter(present) };
}
