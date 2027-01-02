// Plans: which models and how many tokens an account gets, what a running reply already counts, reset credits, and the
// account list and storage limits that come with a plan.
import assert from "node:assert/strict";
import { connection, delay, delta, done, modelServer, stamp, startApp, usage } from "./lib/app.mjs";

// Streams slowly and reports its tokens only at the end.
const server = await modelServer({
  models: ["one", "two"],
  async answer(body, { send }) { for (let index = 0; index < 14; index++) { send(delta({ content: "streamed words " })); await delay(100); } return [delta({}, "stop"), usage(30, 20)]; },
});
const app = await startApp();
await app.connect([connection("qa", server.url, ["one", "two"])]);
const GB = 1024 ** 3, hours = (count, tokenLimit) => ({ durationSeconds: count * 3600, tokenLimit, tokenScope: "both" });
const plan = (name, more) => ({ name, storageQuotaBytes: GB, servedModelIds: ["one"], modelWeights: { one: 1.75 }, tokenLimits: [hours(3, 100)], ...more });
const member = await app.addUser("member"), { options } = member, peer = await app.addUser("peer");
const used = () => app.json("/api/usage", "GET", undefined, options);

// ---- making a plan and giving it to somebody
assert.equal(await app.status("/api/plans", "POST", plan("Three decimals", { modelWeights: { one: 1.755 } })), 400);
assert.equal(await app.status("/api/plans", "POST", plan("By a member"), options), 403);
const { plan: pro } = await app.json("/api/plans", "POST", plan("Pro"));
assert.equal(pro.modelWeights.one, 1.75); assert.equal(pro.trashQuotaBytes, 2 * GB, "without a number, the trash gets twice the room");
await app.json(`/api/users/${member.id}`, "PATCH", { planId: pro.id });
await app.json(`/api/plans/${pro.id}`, "PUT", { ...pro, trashQuotaBytes: 3 * GB });
const [listed] = (await app.json(`/api/users?planId=${pro.id}`)).users;
assert.deepEqual([listed.username, listed.storageQuotaBytes, listed.trashQuotaBytes], ["member", GB, 3 * GB], "saving a plan reaches the accounts that have it");
assert.deepEqual((await app.json("/api/users?all=1&sort=username")).users.map(user => user.username), ["member", "owner", "peer"]);

// ---- models and weights
const refused = await app.conversation("refused", "two", "hello", { options });
assert.equal(await app.status("/api/chat", "POST", { conversationId: refused.id, branchId: refused.activeBranchId, assistantMessageId: "refused-reply", modelId: "two", messages: refused.branches[0].messages }, options), 403);
const weights = async who => (await app.config(undefined, who)).modelWeights;
assert.equal(await weights(options), undefined, "hidden until the workspace shows them");
await app.config(value => { value.showModelWeights = true; }, options);
assert.equal(await weights(options), undefined, "which a member cannot switch on");
await app.config(value => { value.showModelWeights = true; });
assert.deepEqual(await weights(options), { one: 1.75 });

// ---- a reply counts while it is written, and with the server's numbers afterwards
const running = await app.reply(await app.conversation("counted", "one", "hello", { options }), { options });
await running.reached(state => state.message.content.length > 60);
const during = (await used()).windows[0].usedTokens;
assert.equal((await running.end).status, "completed");
assert.ok(during > 0, "before the server reported anything");
assert.equal((await used()).windows[0].usedTokens, 88, "50 tokens at 1.75");
await app.ask("rest", "one", "hello", { options });
assert.equal((await used()).blocked, true);
assert.equal(await app.status("/api/chat", "POST", { conversationId: "rest", branchId: "rest-main", assistantMessageId: "too-much", modelId: "one", messages: [{ role: "user", content: "again" }] }, options), 429);

// ---- reset credits empty the windows they cover; those start again with the next use
const three = (await app.json("/api/plans", "POST", plan("Windows", { modelWeights: {}, tokenLimits: [hours(3, 100), hours(5, 200), hours(10, 500)] }))).plan;
await app.json(`/api/users/${member.id}`, "PATCH", { planId: three.id });
const spend = (input, output, at) => app.sql(db => db.prepare("INSERT INTO token_usage_events(user_id, model_id, input_tokens, output_tokens, created_at) VALUES(?, 'one', ?, ?, ?)").run(member.id, input, output, at));
app.sql(db => db.prepare("DELETE FROM token_usage_events").run()); spend(60, 40, stamp(60_000));
const before = await used(), percent = status => status.windows.map(window => Math.round(window.percentage)), times = window => [window.startsAt, window.resetsAt];
assert.deepEqual(percent(before), [100, 50, 20]); assert.equal(before.blocked, true);
const credit = { targetType: "user", maxWindowSeconds: 5 * 3600, expiresAt: stamp(-86400_000), title: "Five hours" };
assert.equal((await app.json("/api/reset-credits", "POST", { ...credit, targetIds: [member.id, peer.id, peer.id] })).credits.length, 2, "one each");
assert.equal(await app.status("/api/reset-credits", "POST", { ...credit, targetIds: [peer.id, "missing"] }), 404);
const after = await app.json("/api/usage", "POST", { creditId: (await used()).credits[0].id }, options);
assert.deepEqual(percent(after), [0, 0, 20]); assert.equal(after.blocked, false);
assert.deepEqual(after.windows.map(window => window.startsAt), [undefined, undefined, before.windows[2].startsAt]);
await delay(20); const next = stamp(); spend(10, 0, next);
const resumed = await used();
assert.deepEqual(resumed.windows.map(window => window.usedTokens), [10, 10, 110]);
assert.deepEqual(resumed.windows.map(times), [...[3, 5].map(count => [next, new Date(Date.parse(next) + count * 3600_000).toISOString()]), times(before.windows[2])]);
assert.equal(await app.status("/api/usage", "POST", { creditId: (await app.json("/api/usage", "GET", undefined, peer.options)).credits[0].id }, options), 404, "somebody else's credit");

// ---- tool switches are the account's, and older pages send another form
const providers = async who => (await app.config(undefined, who)).preferences.enabledTools.providers;
await app.json("/api/preferences/tools", "PUT", { internetSearch: true, storageAccess: false, bogus: true }, options);
await app.json("/api/preferences/tools", "PUT", { version: 2, providers: { "page-visit": { enabled: true } } }, options);
await app.config(() => undefined, options);
const mine = await providers(options);
assert.deepEqual([mine["web-search"].enabled, mine["page-visit"].enabled, mine.storage.enabled, "bogus" in mine, "current-time" in mine], [true, true, false, false, false]);
assert.ok(!("web-search" in await providers(peer.options)));
done("limits and weights, models of a plan, running replies, reset credits, accounts of a plan, tool switches");
