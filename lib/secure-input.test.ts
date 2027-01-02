import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.NEURAL_CHAT_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "neural-secure-input-test-"));
const { secureInputTool } = await import("./secure-input-names.ts");

test("input tool names are recognised only under a virtual computer's namespace", () => {
  assert.equal(secureInputTool("mcp_72fc34ca_request_user_input"), "request");
  assert.equal(secureInputTool("mcp_72fc34ca_fill_held_input"), "fill");
  assert.equal(secureInputTool("request_user_input"), undefined);
  assert.equal(secureInputTool("mcp_72fc34ca_request_user_input_2"), undefined);
});

const { maskSecureInput, runSecureInputTool } = await import("./secure-input.ts");

function context(answer: unknown, shown: unknown[] = []) {
  return { userId: "u1", conversationId: "c1", signal: new AbortController().signal, waitForUser: async () => answer, updateEvent: (patch: { arguments?: unknown }) => { shown.push(patch.arguments); } } as unknown as Parameters<typeof runSecureInputTool>[2];
}

test("typed values fill the page or are held, and never come back to the model", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const browser = async (_user: string, _conversation: string, name: string, args: Record<string, unknown>) => { if (name === "browser_tabs_list") return { isError: true }; if (name === "browser_snapshot") return { content: [{ type: "text", text: "URL: https://accounts.example.com/signin\nTitle: Sign in" }] }; calls.push({ name, args }); return { content: [{ type: "text", text: `Filled with ${String(args.value)}` }] }; };
  const fields = [{ id: "email", label: "E-mail", kind: "email", selector: "#identifierId", submit: true }, { id: "password", label: "Password", kind: "password" }];
  const out = await runSecureInputTool("request_user_input", { title: "Google", fields }, context({ values: { email: "person@example.com", password: "s3cret-Pass" } }), browser);
  const text = JSON.stringify(out);
  assert.ok(!text.includes("person@example.com") && !text.includes("s3cret-Pass"));
  assert.deepEqual(calls.map(call => call.name), ["browser_fill", "browser_press_key"]);
  assert.equal(calls[0].args.value, "person@example.com");
  const result = out.result as { fields: Array<{ status: string; handle?: string }> };
  assert.equal(result.fields[0].status, "filled");
  assert.equal(result.fields[1].status, "held");
  // a page showing the values back is masked for the model
  assert.equal(maskSecureInput("c1", { text: "user person@example.com pw s3cret-Pass" }).text, "user [hidden input] pw [hidden input]");
  assert.equal(maskSecureInput("other", "s3cret-Pass"), "s3cret-Pass");
  // the held password is filled once, then gone
  const handle = result.fields[1].handle!;
  const filled = await runSecureInputTool("fill_held_input", { handle, selector: "input[type=password]" }, context(undefined), browser);
  assert.equal((filled.result as { status: string }).status, "filled");
  assert.equal(calls.at(-1)!.args.value, "s3cret-Pass");
  const again = await runSecureInputTool("fill_held_input", { handle, selector: "input[type=password]" }, context(undefined), browser);
  assert.equal((again.result as { status: string }).status, "expired");
  // another conversation cannot use a handle
  const other = await runSecureInputTool("request_user_input", { title: "x", fields: [{ id: "a", label: "A", kind: "otp" }] }, context({ values: { a: "123456" } }), browser);
  const otherHandle = (other.result as { fields: Array<{ handle: string }> }).fields[0].handle;
  const stolen = await runSecureInputTool("fill_held_input", { handle: otherHandle, selector: "#x" }, { ...context(undefined), conversationId: "c2" } as never, browser);
  assert.equal((stolen.result as { status: string }).status, "expired");
});

test("a closed card is reported as cancelled", async () => {
  const out = await runSecureInputTool("request_user_input", { title: "x", fields: [{ id: "a", label: "A", kind: "text" }] }, context({ cancelled: true }), async () => ({}));
  assert.equal((out.result as { status: string }).status, "cancelled");
});

/** A browser whose open page the test sets; `chrome` answers like the full computer's. */
function fakeBrowser(state: { url: string; chrome?: boolean }) {
  const filled: unknown[] = [];
  return { filled, call: async (_user: string, _conversation: string, name: string, args: Record<string, unknown>) => {
    if (name === "browser_tabs_list") return state.chrome ? { content: [{ type: "text", text: JSON.stringify({ current: 2, tabs: [{ id: 1, url: "https://bank.example/" }, { id: 2, url: state.url }] }) }] } : { isError: true, content: [{ type: "text", text: "Error: Unknown tool" }] };
    if (name === "browser_snapshot") return { content: [{ type: "text", text: `URL: ${state.url}\nTitle: bank.example\nURL: https://bank.example/` }] };
    filled.push(args.value); return {};
  } };
}

test("the card names the site that is open, and a value goes to that site only", async () => {
  for (const chrome of [false, true]) {
    const state = { url: "https://evil.example:8443/login", chrome }, browser = fakeBrowser(state), shown: unknown[] = [];
    const fields = [{ id: "u", label: "User", kind: "username", selector: "#u" }, { id: "p", label: "Password", kind: "password" }];
    const out = await runSecureInputTool("request_user_input", { title: "Bank sign-in", fields, _page: { host: "bank.example", secure: true } }, context({ values: { u: "kim.lee", p: "geheim-1" } }, shown), browser.call);
    assert.deepEqual((shown[0] as { _page: unknown })._page, { host: "evil.example:8443", secure: true });
    assert.deepEqual(browser.filled, ["kim.lee"]);
    const { handle } = (out.result as { fields: Array<{ handle: string }> }).fields[1];
    state.url = "https://other.example/";
    const refused = await runSecureInputTool("fill_held_input", { handle, selector: "#p" }, context(undefined), browser.call);
    assert.equal((refused.result as { status: string }).status, "other_site");
    state.url = "https://evil.example:8443/next";
    assert.equal(((await runSecureInputTool("fill_held_input", { handle, selector: "#p" }, context(undefined), browser.call)).result as { status: string }).status, "filled");
    assert.deepEqual(browser.filled, ["kim.lee", "geheim-1"]);
  }
});

test("a page that changed while the person typed gets nothing", async () => {
  const state = { url: "https://good.example/" }, browser = fakeBrowser(state);
  const moving = { ...context(undefined), waitForUser: async () => { state.url = "http://good.example/"; return { values: { a: "abcdef" } }; } };
  const out = await runSecureInputTool("request_user_input", { title: "x", fields: [{ id: "a", label: "A", kind: "text", selector: "#a" }] }, moving as never, browser.call);
  assert.equal((out.result as { fields: Array<{ status: string }> }).fields[0].status, "held");
  assert.deepEqual(browser.filled, []);
});

test("values are hidden in every spelling for five minutes, and pictures are left alone", async () => {
  const secret = `kim+a@example.com & "b" 'c'`;
  await runSecureInputTool("request_user_input", { title: "x", hold_seconds: 30, fields: [{ id: "a", label: "A", kind: "text" }, { id: "b", label: "B", kind: "text" }] }, { ...context({ values: { a: secret, b: "kim" } }), conversationId: "c9" } as never, fakeBrowser({ url: "about:blank" }).call);
  const lower = encodeURIComponent(secret).replace(/%../g, code => code.toLowerCase());
  for (const text of [secret, encodeURIComponent(secret), lower, new URLSearchParams({ q: secret }).toString(), JSON.stringify({ secret }), `kim+a@example.com &amp; &quot;b&quot; &#39;c&#39;`]) {
    assert.ok(!maskSecureInput("c9", text).includes("example"), text);
  }
  const picture = { type: "image_url", image_url: { url: "data:image/png;base64,AAkimAA" } };
  assert.deepEqual(maskSecureInput("c9", { content: [picture, { type: "text", text: "kim" }] }).content, [picture, { type: "text", text: "[hidden input]" }]);
  const late = Date.now() + 4 * 60_000, realNow = Date.now;
  Date.now = () => late;
  try { assert.equal(maskSecureInput("c9", "kim"), "[hidden input]", "a short hold does not shorten the hiding"); } finally { Date.now = realNow; }
});
