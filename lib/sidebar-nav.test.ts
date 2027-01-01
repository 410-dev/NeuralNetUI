import assert from "node:assert/strict";
import test from "node:test";
import { normalizeAppearance } from "./appearance.ts";
import { DEFAULT_SIDEBAR_PINNED, normalizeSidebarPinned, splitSidebarNav, type SidebarNavId } from "./sidebar-nav.ts";

test("pinned rows keep the person's order and drop unknown or repeated ids", () => {
  assert.deepEqual(normalizeSidebarPinned(undefined), ["search", "agent", "schedules"]);
  assert.deepEqual(normalizeSidebarPinned("search"), DEFAULT_SIDEBAR_PINNED);
  assert.deepEqual(normalizeSidebarPinned(["storage", "gone", "search", "storage", 3, null]), ["storage", "search"]);
  assert.deepEqual(normalizeSidebarPinned([]), [], "everything may live under More");
  assert.deepEqual(normalizeAppearance({ sidebarPinned: ["drive", "x" as SidebarNavId] }).sidebarPinned, ["drive"]);
  assert.notEqual(normalizeSidebarPinned(undefined), DEFAULT_SIDEBAR_PINNED, "the default is not handed out to be changed");
});

test("items that cannot be opened are in neither list", () => {
  const items = (["search", "agent", "schedules", "storage"] as SidebarNavId[]).map(id => ({ id }));
  const ids = (list: Array<{ id: string }>) => list.map(item => item.id);
  const split = splitSidebarNav(items, ["computer", "storage", "search"]);
  assert.deepEqual(ids(split.pinned), ["storage", "search"]);
  assert.deepEqual(ids(split.more), ["agent", "schedules"]);
});
