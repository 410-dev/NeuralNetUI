// Every dropdown of the settings, and of the dialogs opened here, in a browser: its list may not be cut off by the box
// it stands in, covered by something else or reach past the window. On a wide window, a low one and a phone. Needs
// Chromium; the computer's own dropdowns also need python3. SHOTS=<folder> keeps a picture of each page.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { connection, done, findBrowser, freePort, modelServer, openPage, start, startApp, tempFolder, until } from "./lib/app.mjs";

if (!await findBrowser()) process.exit(0);
const run = promisify(execFile), work = tempFolder("dropdowns"), app = await startApp({ account: "owner" }), { root, json } = app;
const { url } = await modelServer({ models: ["one", "two"] });
const config = await json("/api/config?scope=global");
config.connections = [connection("first", url, ["one", "two"]), connection("second", url, ["three"])];
config.models = config.connections.flatMap(item => item.models);
await json("/api/config?scope=global", "PUT", config);
{ const db = new Database(app.dbPath); db.prepare("UPDATE plans SET agent_enabled = 1, mcp_enabled = 1, max_mcp_connections = 9").run(); db.close(); }
for (const name of ["Mail", "Calendar", "Notes"]) await json("/api/mcp-connections", "POST", { name, description: "", url: `https://${name.toLowerCase()}.example.com/mcp`, authType: "none", enabled: true });

// A connected computer, as its dropdown lies in a part that folds.
const settingsFile = path.join(work, "vm.json"), agent = ["vm-agent/neuralnetui_vm.py", "--config", settingsFile];
const env = { ...process.env, NNUI_VM_KEY: "integration-test-key-0123456789", NNUI_VM_PORT: String(await freePort()), NNUI_VM_HOME: path.join(work, "vm"), NNUI_VM_ACCOUNTS: "0", NNUI_VM_LINK_FILE: path.join(work, "link.json") };
await writeFile(settingsFile, "{}");
const { code } = await json("/api/computers/setups", "POST", {});
start("python3", agent, { env, stdio: "ignore" });
await until("the computer's process", () => run("python3", [...agent, "--join", root, "--code", code, "--kind", "full", "--name", "QA computer"], { env }).then(() => true, () => false));
await until("the computer connects", async () => (await json("/api/computers")).computers[0]?.online);

/** What is wrong with the open list; empty when all of it can be seen and pressed. */
const problems = async () => {
  const list = document.querySelector(".select-popover:not(.closing)"), found = [];
  if (!list) return ["no list opened"];
  await Promise.all(list.getAnimations().map(animation => animation.finished.catch(() => undefined)));
  const box = list.getBoundingClientRect(), trigger = list.parentElement.querySelector(".select-trigger").getBoundingClientRect();
  if (box.left < 0 || box.top < 0 || box.right > innerWidth + .5 || box.bottom > innerHeight + .5) found.push(`past the window: ${JSON.stringify(box)}`);
  if (Math.min(Math.abs(box.top - trigger.bottom), Math.abs(trigger.top - box.bottom)) > 8) found.push(`away from its trigger: ${box.top}-${box.bottom}, trigger ${trigger.top}-${trigger.bottom}`);
  if (box.width < Math.min(trigger.width, innerWidth - 16) - 1) found.push("narrower than its trigger");
  let pressed = 0;
  for (const option of list.querySelectorAll("[role=option]")) {
    const own = option.getBoundingClientRect(), x = own.left + own.width / 2, y = own.top + own.height / 2;
    if (y < box.top + 4 || y > box.bottom - 4) continue; // further down in a list that scrolls
    if (option.contains(document.elementFromPoint(x, y))) pressed++; else found.push(`covered or cut off: ${option.textContent}`);
  }
  if (!pressed) found.push("no option can be pressed");
  if (list.scrollHeight <= list.clientHeight + 1 && pressed < list.querySelectorAll("[role=option]").length) found.push("options are missing");
  return found;
};

const counts = {}, wrong = [], seen = new Set();
async function checkAll(page, label, place) {
  const where = `${label} ${place}`;
  const unfolded = await page.evaluate(() => [...document.querySelectorAll(".settings-content button[aria-expanded=false]:not([aria-haspopup])")].filter(fold => fold.checkVisibility()).map(fold => fold.click()).length);
  if (unfolded) await page.waitForTimeout(350);
  const triggers = page.locator(".select-trigger:not(:disabled):visible");
  for (let index = 0, count = await triggers.count(); index < count; index++) {
    const trigger = triggers.nth(index), name = `${where}: ${await trigger.getAttribute("aria-label")}`;
    await trigger.scrollIntoViewIfNeeded(); await trigger.click();
    await page.locator(".select-popover:not(.closing)").waitFor();
    const found = await page.evaluate(problems);
    if (process.env.SHOTS && !seen.has(where)) { seen.add(where); await mkdir(process.env.SHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.SHOTS, `${where.replace(/\W+/g, "-")}.png`) }); }
    counts[label] = (counts[label] || 0) + 1; for (const problem of found) wrong.push(`${name}: ${problem}`);
    await page.keyboard.press("Escape"); await page.locator(".select-popover").waitFor({ state: "detached" });
    assert.ok(await page.locator(".settings-panel").count(), "Escape closes the list, not the settings");
  }
}

async function visit(size, label, scope) {
  const page = await openPage(app, { viewport: size, reducedMotion: "reduce" }), phone = size.width < 721; page.setDefaultTimeout(30_000);
  await page.goto(root); await page.locator(".composer textarea").waitFor();
  const settings = page.locator(".profile-settings-button");
  // The first press may come before the page is ready for it.
  if (phone) await until("the sidebar", async () => { const box = await settings.boundingBox(); if (box && box.x >= 0) return true; await page.locator(".mobile-menu").click({ timeout: 1000 }).catch(() => undefined); await page.waitForTimeout(400); });
  await settings.click(); await page.locator(".settings-panel").waitFor();
  const sections = page.locator(".settings-body > nav > button"), back = page.locator(".settings-back");
  if (scope === "global") { await page.locator(".scope-switch").click(); await page.locator(".settings-panel.global-mode").waitFor(); }
  for (let index = 0, count = await sections.count(); index < count; index++) {
    const name = (await sections.nth(index).innerText()).trim(); await sections.nth(index).click(); await page.waitForTimeout(phone ? 450 : 250);
    // A long section is a list of pages on a phone.
    const pages = page.locator(".settings-subpage-menu > button:visible"), subpages = phone ? await pages.count() : 0;
    if (!subpages) await checkAll(page, label, `${scope} ${name}`);
    for (let sub = 0; sub < subpages; sub++) { await pages.nth(sub).click(); await page.waitForTimeout(400); await checkAll(page, label, `${scope} ${name} ${sub + 1}`); await back.click(); await page.waitForTimeout(400); }
    if (phone) { await back.click(); await page.waitForTimeout(400); }
  }
  assert.deepEqual(page.errors, []);
  return page;
}

const sizes = { wide: { width: 1280, height: 860 }, low: { width: 1000, height: 430 }, phone: { width: 390, height: 780 } };
const pages = await Promise.all(Object.entries(sizes).flatMap(([label, size]) => ["global", "own"].map(scope => visit(size, label, scope)))), [wide] = pages;
const checked = Object.values(counts).reduce((sum, count) => sum + count, 0);
assert.ok(Object.values(counts).every(count => count >= 20), JSON.stringify(counts));
assert.deepEqual(wrong, [], `${wrong.length} of ${checked} dropdowns`);

// The list follows its trigger while the page scrolls, and goes when the trigger is out of sight. A choice still counts.
await wide.locator(".settings-panel.global-mode").waitFor(); await wide.setViewportSize({ width: 1000, height: 430 });
await wide.locator(".settings-body > nav > button", { hasText: "Harness" }).first().click();
const menu = wide.locator(".settings-content .select-trigger:not(:disabled):visible").first(), content = wide.locator(".settings-content");
await menu.scrollIntoViewIfNeeded(); await menu.click(); await wide.locator(".select-popover:not(.closing)").waitFor();
await content.evaluate(element => element.scrollBy(0, 30)); await wide.waitForTimeout(80); assert.deepEqual(await wide.evaluate(problems), [], "after scrolling a little");
await content.evaluate(element => element.scrollBy(0, element.scrollTop > 600 ? -element.scrollHeight : element.scrollHeight)); await wide.locator(".select-popover").waitFor({ state: "detached" });
await menu.scrollIntoViewIfNeeded(); const before = await menu.innerText(); await menu.click(); await wide.locator(".select-option:not(.selected)").first().click(); await wide.locator(".select-popover").waitFor({ state: "detached" });
assert.notEqual(await menu.innerText(), before, "the choice is taken");
// The table about an option lies over the list, which is itself over everything else.
await wide.setViewportSize(sizes.wide); await wide.locator(".settings-body > nav > button", { hasText: "Connection" }).first().click();
await wide.locator(".select-trigger[aria-label=Driver]:visible").first().click(); await wide.locator(".select-info").first().hover(); await wide.locator(".capability-tip").waitFor();
assert.deepEqual(await wide.evaluate(() => {
  const tip = document.querySelector(".capability-tip"), box = tip.getBoundingClientRect();
  tip.style.pointerEvents = "auto";
  return [box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight, tip.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))];
}), [true, true], "the table is whole and on top");
if (process.env.SHOTS) await wide.screenshot({ path: path.join(process.env.SHOTS, "option-table.png") });
done(`${checked} dropdowns on three window sizes: whole, on top, at their trigger; scrolling, Escape and choosing`);
