// Worker component tests with mocked fetch (no network).
// Run: node --test bot/tests/worker.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { __test } from "../../worker/index.js";

const ENV = { GH_TOKEN: "x", GH_REPO: "o/r", SHARE_CHANNEL_ID: "999",
              DISCORD_TOKEN: "bot", ADMIN_USER_ID: "admin1" };
const ctx = () => {
  const pending = [];
  return { pending, waitUntil(p) { pending.push(p); } };
};
const interaction = (custom_id, user = "owner1", extra = {}) => ({
  type: 3, application_id: "app", token: "tok", channel_id: "chan1",
  guild_id: "guild1", message: { id: "msg1" },
  member: { user: { id: user } }, data: { custom_id, ...extra },
});
async function body(resp) { return JSON.parse(await resp.text()); }

function mockFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const r = handler(String(url), opts) ?? {};
    return { ok: r.ok ?? true, status: r.status ?? 200,
             text: async () => r.text ?? "{}",
             json: async () => r.json ?? {} };
  };
  return calls;
}

test("share button asks confirmation first (no dispatch)", async () => {
  const calls = mockFetch(() => ({}));
  const resp = await __test.handleComponent(ENV,
    interaction("result:share:entry1:stickhandling:80:owner1"), ctx());
  const data = await body(resp);
  assert.equal(data.data.flags, 64); // ephemeral
  const ids = data.data.components[0].components.map(c => c.custom_id);
  assert.ok(ids[0].startsWith("result:share-ok:chan1:msg1:entry1:owner1"));
  assert.equal(ids[1], "result:share-cancel");
  assert.equal(calls.length, 0);
});

test("share confirm dispatches copy with original ids", async () => {
  const calls = mockFetch(() => ({}));
  const c = ctx();
  const resp = await __test.handleComponent(ENV,
    interaction("result:share-ok:chan1:msg1:entry1:owner1"), c);
  assert.equal((await body(resp)).type, 5); // deferred
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("share.yml"));
  assert.ok(dispatch, "share.yml dispatched");
  const inputs = JSON.parse(dispatch.opts.body).inputs;
  assert.equal(inputs.source_channel_id, "chan1");
  assert.equal(inputs.source_message_id, "msg1");
  assert.equal(inputs.target_channel_id, "999");
});

test("share confirm by stranger is refused", async () => {
  const calls = mockFetch(() => ({}));
  const resp = await __test.handleComponent(ENV,
    interaction("result:share-ok:chan1:msg1:entry1:owner1", "stranger"),
    ctx());
  const data = await body(resp);
  assert.match(data.data.content, /所有者か管理者/);
  assert.equal(calls.length, 0);
});

test("mirror button dispatches analyze with mirror=true", async () => {
  const calls = mockFetch((url) => url.includes("history.json")
    ? { json: { entries: [{ id: "entry1", user_id: "owner1",
        source: { video_url: "https://cdn.discordapp.com/attachments/1/2/v.mp4", filename: "v.mp4",
                  drill: "handling", focus: "left" } }] } }
    : {});
  const c = ctx();
  await __test.handleComponent(ENV,
    interaction("result:mirror:entry1:stickhandling:80:owner1"), c);
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("analyze.yml"));
  assert.ok(dispatch, "analyze.yml dispatched");
  const inputs = JSON.parse(dispatch.opts.body).inputs;
  assert.equal(inputs.mirror, "true");
  assert.equal(inputs.video_url, "https://cdn.discordapp.com/attachments/1/2/v.mp4");
  assert.equal(inputs.channel_id, "chan1");
});

test("mirror button by stranger is refused", async () => {
  const calls = mockFetch(() => ({}));
  const resp = await __test.handleComponent(ENV,
    interaction("result:mirror:entry1:stickhandling:80:owner1", "stranger"),
    ctx());
  assert.match((await body(resp)).data.content, /所有者か管理者/);
  assert.equal(calls.length, 0);
});

test("genre select is remembered and auto-applied to /analyze", async () => {
  mockFetch(() => ({}));
  const resp = await __test.handleComponent(ENV,
    interaction("panel:genre", "genre-user", { values: ["skate_handling"] }),
    ctx());
  const data = await body(resp);
  assert.match(data.data.content, /スケート\+ハンドリング/);
  assert.match(data.data.content, /覚えました/);
  assert.match(data.data.content, /自分専用チャンネル/);
  assert.equal(data.data.components[0].components[0].custom_id,
    "panel:private"); // old shared panel select guides to private
  // drill omitted -> cached genre, consumed one-shot
  const inter = { channel_id: "chan1", member: { user: { id: "genre-user" } },
                  data: { name: "analyze", options: [] } };
  assert.deepEqual(__test.resolveDrill(ENV, inter),
    { drill: "skate_handling", source: "panel" });
  assert.deepEqual(__test.resolveDrill(ENV, inter),
    { drill: "", source: "auto" });
});

test("signed PING passes, bad signature is 401", async () => {
  const kp = await crypto.subtle.generateKey(
    { name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", kp.publicKey));
  const pubHex = [...raw].map(b => b.toString(16).padStart(2, "0")).join("");
  const ts = String(Math.floor(Date.now() / 1000));
  const payload = JSON.stringify({ type: 1 });
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: "Ed25519" }, kp.privateKey,
    new TextEncoder().encode(ts + payload)));
  const sigHex = [...sig].map(b => b.toString(16).padStart(2, "0")).join("");
  const req = (signature) => new Request(
    "https://example.com/interactions",
    { method: "POST", body: payload,
      headers: { "x-signature-ed25519": signature,
                 "x-signature-timestamp": ts } });
  const env = { ...ENV, DISCORD_PUBLIC_KEY: pubHex };
  const ok = await worker.fetch(req(sigHex), env, ctx());
  assert.equal(ok.status, 200);
  assert.equal((await body(ok)).type, 1);
  const bad = await worker.fetch(req("00".repeat(64)), env, ctx());
  assert.equal(bad.status, 401);
});

const command = (name, user = "owner1") => ({
  type: 2, application_id: "app", token: "tok", channel_id: "chan1",
  guild_id: "guild1", member: { user: { id: user } },
  data: { name, options: [] },
});
const QUIZ = { questions: [{ id: "q01", category: "2on1",
  question: "Q?", choices: ["a", "b", "c", "d"], answer: 1,
  explanation: "because" }] };

test("help is ephemeral with buttons", async () => {
  mockFetch(() => ({}));
  const resp = await __test.handleHelp(ENV, command("help"));
  const data = await body(resp);
  assert.equal(data.data.flags, 64);
  const ids = data.data.components.flatMap(r =>
    r.components.map(c => c.custom_id));
  assert.deepEqual(ids, ["panel:private", "panel:records",
                         "panel:iq-menu", "help:pro"]);
  const desc = data.data.embeds[0].description;
  assert.match(desc, /3ステップ/);
  assert.match(desc, /必須は動画だけ/);
  assert.match(desc, /受付専用/);
});

test("mystats aggregates only own entries", async () => {
  mockFetch((url) => url.includes("history.json") ? { json: { entries: [
    { user_id: "owner1", technique: "wrist_shot", overall: 70, ts: "2026-12-20T00:00:00Z" },
    { user_id: "owner1", technique: "wrist_shot", overall: 85, ts: "2026-12-24T00:00:00Z" },
    { user_id: "other", technique: "wrist_shot", overall: 99, ts: "2026-12-24T00:00:00Z" },
  ] } } : {});
  const data = await body(await __test.handleMystats(ENV, command("mystats")));
  assert.equal(data.data.flags, 64);
  const desc = data.data.embeds[0].description;
  assert.match(desc, /解析数: \*\*2本\*\*/);
  assert.match(desc, /ベスト \*\*85点\*\*/);
  assert.match(desc, /70 → 85/);
  assert.doesNotMatch(desc, /99/);
});

test("mystats with no records guides to /analyze", async () => {
  mockFetch(() => ({ json: { entries: [] } }));
  const data = await body(await __test.handleMystats(ENV, command("mystats")));
  assert.match(data.data.embeds[0].description, /まだあなたの解析記録がありません/);
});

test("quiz serves 4 buttons and judges answers", async () => {
  mockFetch((url) => url.includes("quiz.json") ? { json: QUIZ } : {});
  const data = await body(await __test.handleQuiz(ENV, command("quiz")));
  assert.equal(data.data.flags, 64);
  const btns = data.data.components[0].components;
  assert.equal(btns.length, 4);
  assert.equal(btns[1].custom_id, "quiz:ans:q01:1");
  const ok = await body(await __test.answerQuiz(ENV,
    interaction("quiz:ans:q01:1")));
  assert.equal(ok.type, 7);
  assert.match(ok.data.embeds[0].title, /正解/);
  assert.match(ok.data.embeds[0].description, /because/);
  const ng = await body(await __test.answerQuiz(ENV,
    interaction("quiz:ans:q01:0")));
  assert.match(ng.data.embeds[0].title, /不正解/);
  assert.match(ng.data.embeds[0].description, /正解: B\. b/);
});

test("graph button dispatches graph.yml for owner only", async () => {
  const calls = mockFetch(() => ({}));
  const c = ctx();
  await __test.handleComponent(ENV,
    interaction("result:graph:entry1:stickhandling:80:owner1"), c);
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("graph.yml"));
  assert.ok(dispatch, "graph.yml dispatched");
  const inputs = JSON.parse(dispatch.opts.body).inputs;
  assert.equal(inputs.user_id, "owner1");
  assert.equal(inputs.channel_id, "chan1");
  const denied = await body(await __test.handleComponent(ENV,
    interaction("result:graph:entry1:stickhandling:80:owner1", "stranger"),
    ctx()));
  assert.match(denied.data.content, /所有者か管理者/);
});

test("URL allowlists: discord CDN / youtube only", () => {
  assert.ok(__test.isDiscordCdnUrl("https://cdn.discordapp.com/a/v.mp4?ex=x"));
  assert.ok(__test.isDiscordCdnUrl("https://media.discordapp.net/a/v.mp4"));
  assert.ok(!__test.isDiscordCdnUrl("https://evil.com/v.mp4"));
  assert.ok(!__test.isDiscordCdnUrl("http://cdn.discordapp.com/v.mp4"));
  assert.ok(!__test.isDiscordCdnUrl("https://cdn.discordapp.com.evil.com/v.mp4"));
  assert.ok(__test.isYoutubeUrl("https://www.youtube.com/watch?v=x"));
  assert.ok(__test.isYoutubeUrl("https://youtu.be/x"));
  assert.ok(!__test.isYoutubeUrl("https://youtube.com.evil.com/watch?v=x"));
});

test("daily quota: 100/day global, admin exempt, resets next day", async () => {
  const env = { ADMIN_USER_ID: "admin1" };
  const inter = (user) => ({ member: { user: { id: user } } });
  const day1 = new Date("2026-12-25T10:00:00Z");
  // quota state is module-global; exhaust whatever remains today
  let blocked = null;
  for (let i = 0; i < 200 && !blocked; i++)
    blocked = __test.checkDailyQuota(env, inter("u" + i), day1);
  assert.ok(blocked, "quota must block after 100");
  assert.equal(__test.checkDailyQuota(env, inter("admin1"), day1), null);
  assert.equal(__test.checkDailyQuota(env, inter("u0"),
    new Date("2026-12-26T10:00:00Z")), null);
});

test("leaderboard: per-user best TOP5, ephemeral, no links", async () => {
  mockFetch((url) => url.includes("history.json") ? { json: { entries: [
    { user_id: "a", technique: "wrist_shot", overall: 70, ts: "2026-12-20T00:00:00Z", message_url: "https://secret" },
    { user_id: "a", technique: "wrist_shot", overall: 88, ts: "2026-12-24T00:00:00Z" },
    { user_id: "b", technique: "wrist_shot", overall: 95, ts: "2026-12-23T00:00:00Z" },
    { user_id: null, technique: "wrist_shot", overall: 100, ts: "2026-12-23T00:00:00Z" },
    { user_id: "c", technique: "crossover", overall: 60, ts: "2026-12-23T00:00:00Z" },
  ] } } : {});
  const inter = command("leaderboard");
  inter.data.options = [{ name: "drill", value: "wrist_shot" }];
  const data = await body(await __test.handleLeaderboard(ENV, inter));
  assert.equal(data.data.flags, 64);
  const desc = data.data.embeds[0].description;
  assert.match(desc, /🥇 <@b> 95点/);
  assert.match(desc, /🥈 <@a> 88点/);  // best per user, not 70
  assert.doesNotMatch(desc, /100点/);   // no-user entry excluded
  assert.doesNotMatch(desc, /secret/);  // no private result links
  assert.doesNotMatch(desc, /クロスオーバー/); // drill filter
});

test("quiz answer dispatches quiz.yml score recording", async () => {
  const calls = mockFetch((url) => url.includes("quiz.json") ? { json: QUIZ } : {});
  const c = ctx();
  const ok = await body(await __test.answerQuiz(ENV,
    interaction("quiz:ans:q01:1"), c));
  assert.match(ok.data.embeds[0].title, /正解/);
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("quiz.yml"));
  assert.ok(dispatch, "quiz.yml dispatched");
  const inputs = JSON.parse(dispatch.opts.body).inputs;
  assert.deepEqual(inputs, { user_id: "owner1", quiz_id: "q01", correct: "true" });
});

test("mystats includes quiz record", async () => {
  mockFetch((url) => {
    if (url.includes("quiz_scores.json")) return { json: { entries: [
      { user_id: "owner1", quiz_id: "q01", correct: true, ts: "2026-12-24T00:00:00Z" },
      { user_id: "owner1", quiz_id: "q02", correct: false, ts: "2026-12-24T00:00:00Z" },
      { user_id: "other", quiz_id: "q01", correct: true, ts: "2026-12-24T00:00:00Z" },
    ] } };
    if (url.includes("history.json")) return { json: { entries: [
      { user_id: "owner1", technique: "crossover", overall: 77, ts: "2026-12-24T00:00:00Z" },
    ] } };
    return {};
  });
  const data = await body(await __test.handleMystats(ENV, command("mystats")));
  assert.match(data.data.embeds[0].description, /クイズ: 2問・正解1問（正答率 50%）/);
});

const PRO_MANIFEST = { templates: [
  { id: "p1", technique: "forward_stride", title: "Stride", subtitle: "s", video_file: "a.mp4", overall_score: 88 },
  { id: "p2", technique: "crossover", title: "Cross", subtitle: "s", video_file: "b.mp4", overall_score: 94 },
  { id: "p3", technique: "stickhandling", title: "Handling", subtitle: "s", video_file: "c.mp4", overall_score: 99 },
  { id: "p4", technique: "wrist_shot", title: "Wrist", subtitle: "s", video_file: "d.mp4", overall_score: 82 },
  { id: "p5", technique: "stickhandling", genre: "skate_handling", title: "CustomSH", subtitle: "s", video_url: "https://example.com/v.mp4" },
] };

test("/pro genre filter narrows by technique set and custom genre", async () => {
  mockFetch((url) => url.includes("manifest.json") ? { json: PRO_MANIFEST } : {});
  const skate = command("pro");
  skate.data.options = [{ name: "genre", value: "skate" }];
  const desc = (await body(await __test.handlePro(ENV, skate)))
    .data.embeds[0].description;
  assert.match(desc, /Stride/);
  assert.match(desc, /Cross/);
  assert.doesNotMatch(desc, /Handling/);
  assert.doesNotMatch(desc, /Wrist/);
  const handling = command("pro");
  handling.data.options = [{ name: "genre", value: "handling" }];
  const desc2 = (await body(await __test.handlePro(ENV, handling)))
    .data.embeds[0].description;
  assert.match(desc2, /Handling/);
  assert.doesNotMatch(desc2, /CustomSH/); // explicit genre wins
  const both = command("pro");
  both.data.options = [{ name: "genre", value: "skate" },
                       { name: "drill", value: "crossover" }];
  const desc3 = (await body(await __test.handlePro(ENV, both)))
    .data.embeds[0].description;
  assert.match(desc3, /Cross/);
  assert.doesNotMatch(desc3, /Stride/);
});

test("retry button re-dispatches failed source for owner only", async () => {
  const calls = mockFetch((url) => url.includes("failed_jobs.json")
    ? { json: { entries: [{ id: "fail1", user_id: "retryowner",
        command: "analyze",
        source: { video_url: "https://cdn.discordapp.com/attachments/1/2/v.mp4",
                  filename: "v.mp4", drill: "skate", focus: "left",
                  hand: "left", mirror: false } }] } }
    : {});
  const c = ctx();
  const resp = await __test.handleComponent(ENV,
    interaction("result:retry:fail1:retryowner", "retryowner"), c);
  assert.equal((await body(resp)).type, 5); // deferred
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("analyze.yml"));
  assert.ok(dispatch, "analyze.yml dispatched");
  const inputs = JSON.parse(dispatch.opts.body).inputs;
  assert.equal(inputs.command, "analyze");
  assert.equal(inputs.video_url, "https://cdn.discordapp.com/attachments/1/2/v.mp4");
  assert.equal(inputs.drill, "skate");
  assert.equal(inputs.hand, "left");
  assert.equal(inputs.mirror, "");
  assert.equal(inputs.channel_id, "chan1");
  const denied = await body(await __test.handleComponent(ENV,
    interaction("result:retry:fail1:owner1", "stranger"), ctx()));
  assert.match(denied.data.content, /所有者か管理者/);
});

test("retry with missing record guides to wait / re-upload", async () => {
  mockFetch((url) => url.includes("failed_jobs.json")
    ? { json: { entries: [] } } : {});
  const c = ctx();
  await __test.handleComponent(ENV,
    interaction("result:retry:gone1:owner1"), c);
  await Promise.all(c.pending);
  // deferredWork edits @original with the guidance; assert via fetch mock
  // is indirect, so call dispatchRetry directly for the message.
  const out = await __test.dispatchRetry(ENV,
    interaction("result:retry:gone1:owner1"));
  assert.match(out.content, /少し待ってから/);
});

test("mystats shows leaderboard toggle + delete buttons and state", async () => {
  mockFetch((url) => {
    if (url.includes("user_settings.json")) return { json: { users: {
      owner1: { leaderboard_opt_out: true } } } };
    if (url.includes("history.json")) return { json: { entries: [
      { user_id: "owner1", technique: "crossover", overall: 77, ts: "2026-12-24T00:00:00Z" },
    ] } };
    return {};
  });
  const data = await body(await __test.handleMystats(ENV, command("mystats")));
  assert.match(data.data.embeds[0].description, /ランキング掲載: \*\*OFF\*\*/);
  const btns = data.data.components[0].components;
  assert.equal(btns[0].custom_id, "mystats:toggle-leaderboard");
  assert.match(btns[0].label, /OFF（ONにする）/);
  assert.equal(btns[1].custom_id, "mystats:delete");
  // no-record users get the first-time 3-step guide plus the buttons
  mockFetch(() => ({ json: { entries: [], users: {} } }));
  const empty = await body(await __test.handleMystats(ENV, command("mystats")));
  assert.match(empty.data.embeds[0].description, /はじめての3ステップ/);
  assert.match(empty.data.embeds[0].description, /ランキング掲載: \*\*ON\*\*/);
  assert.equal(empty.data.components[0].components.length, 2);
});

test("mystats toggle dispatches user-data.yml with desired state", async () => {
  const calls = mockFetch((url) => url.includes("user_settings.json")
    ? { json: { users: {} } } : {}); // currently ON -> opt out
  const c = ctx();
  const resp = await __test.handleComponent(ENV,
    interaction("mystats:toggle-leaderboard"), c);
  assert.equal((await body(resp)).type, 5);
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("user-data.yml"));
  assert.ok(dispatch, "user-data.yml dispatched");
  const inputs = JSON.parse(dispatch.opts.body).inputs;
  assert.equal(inputs.action, "set_leaderboard");
  assert.equal(inputs.user_id, "owner1");
  assert.equal(inputs.leaderboard_opt_out, "true");
});

test("mystats delete asks confirmation with counts, then dispatches", async () => {
  const calls = mockFetch((url) => {
    if (url.includes("history.json")) return { json: { entries: [
      { user_id: "owner1", technique: "crossover", overall: 77, ts: "2026-12-24T00:00:00Z" },
      { user_id: "other", technique: "crossover", overall: 70, ts: "2026-12-24T00:00:00Z" },
    ] } };
    if (url.includes("quiz_scores.json")) return { json: { entries: [
      { user_id: "owner1", quiz_id: "q01", correct: true, ts: "2026-12-24T00:00:00Z" },
    ] } };
    return {};
  });
  const confirm = await body(await __test.handleComponent(ENV,
    interaction("mystats:delete"), ctx()));
  assert.equal(confirm.data.flags, 64);
  assert.match(confirm.data.content, /解析記録 1件・クイズ記録 1件/);
  assert.match(confirm.data.content, /取り消せません/);
  assert.ok(!calls.some(x => x.url.includes("user-data.yml")),
    "no dispatch before confirmation");
  const c = ctx();
  await __test.handleComponent(ENV, interaction("mystats:delete-ok"), c);
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("user-data.yml"));
  assert.ok(dispatch, "user-data.yml dispatched");
  const inputs = JSON.parse(dispatch.opts.body).inputs;
  assert.equal(inputs.action, "delete_my_data");
  assert.equal(inputs.user_id, "owner1");
  const cancel = await body(await __test.handleComponent(ENV,
    interaction("mystats:delete-cancel"), ctx()));
  assert.equal(cancel.type, 7);
  assert.match(cancel.data.content, /やめました/);
});

test("leaderboard excludes opted-out users", async () => {
  mockFetch((url) => {
    if (url.includes("user_settings.json")) return { json: { users: {
      b: { leaderboard_opt_out: true } } } };
    if (url.includes("history.json")) return { json: { entries: [
      { user_id: "a", technique: "wrist_shot", overall: 88, ts: "2026-12-24T00:00:00Z" },
      { user_id: "b", technique: "wrist_shot", overall: 95, ts: "2026-12-23T00:00:00Z" },
    ] } };
    return {};
  });
  const inter = command("leaderboard");
  inter.data.options = [{ name: "drill", value: "wrist_shot" }];
  const desc = (await body(await __test.handleLeaderboard(ENV, inter)))
    .data.embeds[0].description;
  assert.match(desc, /🥇 <@a> 88点/);
  assert.doesNotMatch(desc, /<@b>/);
  assert.doesNotMatch(desc, /95点/);
});

test("maintenance mode blocks new analysis, admin exempt, panel shows it", async () => {
  const env = { ...ENV, MAINTENANCE_MESSAGE: "21時まで停止中" };
  const blocked = await body(__test.checkMaintenance(env,
    interaction("result:mirror:e1:stickhandling:80:owner1")));
  assert.equal(blocked.data.flags, 64);
  assert.match(blocked.data.content, /メンテナンス中/);
  assert.match(blocked.data.content, /21時まで停止中/);
  assert.equal(__test.checkMaintenance(env,
    interaction("x", "admin1")), null);
  assert.equal(__test.checkMaintenance(ENV,
    interaction("x", "owner1")), null);
  assert.equal(__test.checkMaintenance(
    { ...ENV, MAINTENANCE_MESSAGE: "  " }, interaction("x")), null);
  // mirror button is refused without dispatching
  const calls = mockFetch(() => ({}));
  const resp = await body(await __test.handleComponent(env,
    interaction("result:mirror:e1:stickhandling:80:owner1"), ctx()));
  assert.match(resp.data.content, /メンテナンス中/);
  assert.equal(calls.length, 0);
  // /admin panel surfaces the state both ways
  const on = await body(__test.adminPanel(env));
  assert.match(on.data.embeds[0].description, /メンテナンスモード: ON/);
  assert.match(on.data.embeds[0].description, /21時まで停止中/);
  const off = await body(__test.adminPanel(ENV));
  assert.match(off.data.embeds[0].description, /メンテナンスモード: OFF/);
});

test("maintenance mode refuses signed /analyze before dispatch", async () => {
  const kp = await crypto.subtle.generateKey(
    { name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", kp.publicKey));
  const pubHex = [...raw].map(b => b.toString(16).padStart(2, "0")).join("");
  const payload = JSON.stringify({ type: 2, application_id: "app",
    token: "tok", channel_id: "chan1", guild_id: "guild1",
    member: { user: { id: "owner1" } },
    data: { name: "analyze", options: [] } });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: "Ed25519" }, kp.privateKey,
    new TextEncoder().encode(ts + payload)));
  const sigHex = [...sig].map(b => b.toString(16).padStart(2, "0")).join("");
  const calls = mockFetch(() => ({}));
  const env = { ...ENV, DISCORD_PUBLIC_KEY: pubHex,
                MAINTENANCE_MESSAGE: "停止中" };
  const resp = await worker.fetch(new Request(
    "https://example.com/interactions",
    { method: "POST", body: payload,
      headers: { "x-signature-ed25519": sigHex,
                 "x-signature-timestamp": ts } }), env, ctx());
  const data = await body(resp);
  assert.equal(data.type, 4); // immediate ephemeral, not deferred
  assert.equal(data.data.flags, 64);
  assert.match(data.data.content, /メンテナンス中/);
  assert.equal(calls.length, 0); // no workflow dispatch
});

// ---- UX: genre cache priority, channel routing, pro selection ----

const FORM = "1585889365706547200", MATCH = "1585889368088911916",
      GROWTH = "1585889371859722421", HOME = "1585967197094805616";
const cmdIn = (name, channel_id, user = "owner1", options = []) => ({
  type: 2, application_id: "app", token: "tok", channel_id,
  guild_id: "guild1", member: { user: { id: user } },
  data: { name, options },
});

test("resolveDrill: explicit drill > panel cache > channel default > auto", () => {
  const now = 1_700_000_000_000;
  __test.setGenrePreference("prio-user", "skate", now);
  const env = { ...ENV, CHANNEL_GENRE_MAP: JSON.stringify({ [FORM]: "passing" }) };
  const explicit = cmdIn("analyze", FORM, "prio-user",
    [{ name: "drill", value: "shooting" }]);
  assert.deepEqual(__test.resolveDrill(env, explicit, now),
    { drill: "shooting", source: "option" });
  // cache still there (explicit did not consume it)
  assert.deepEqual(__test.resolveDrill(env, cmdIn("analyze", FORM, "prio-user"), now),
    { drill: "skate", source: "panel" });
  // consumed -> channel default
  assert.deepEqual(__test.resolveDrill(env, cmdIn("analyze", FORM, "prio-user"), now),
    { drill: "passing", source: "channel" });
  // expired cache -> auto
  __test.setGenrePreference("prio-user", "skate", now);
  assert.deepEqual(__test.resolveDrill(ENV, cmdIn("analyze", FORM, "prio-user"),
    now + 16 * 60_000), { drill: "", source: "auto" });
});

test("channel gate guides commands to their channel", async () => {
  mockFetch(() => ({}));
  // /analyze in shared channels (incl. reception form-inbox/home) is
  // refused ephemerally with a private-creation button (anti-spam)
  for (const ch of [MATCH, FORM, HOME, GROWTH]) {
    const guided = await body(await __test.checkChannelGate(ENV,
      cmdIn("analyze", ch)));
    assert.equal(guided.data.flags, 64);
    assert.match(guided.data.content, /自分専用チャンネル/);
    assert.match(guided.data.content, /必須は動画だけ/);
    assert.equal(guided.data.components[0].components[0].custom_id,
      "panel:private");
  }
  assert.equal(await __test.checkChannelGate(ENV, cmdIn("iq", MATCH)), null);
  assert.equal(await __test.checkChannelGate(ENV, cmdIn("match", MATCH)), null);
  assert.equal(await __test.checkChannelGate(ENV, cmdIn("pb", GROWTH)), null);
  assert.equal(await __test.checkChannelGate(ENV, cmdIn("mystats", GROWTH)), null);
  // /iq in form-inbox and /pb in match-iq are guided
  assert.match((await body(await __test.checkChannelGate(ENV,
    cmdIn("iq", FORM)))).data.content, new RegExp(`<#${MATCH}>`));
  assert.match((await body(await __test.checkChannelGate(ENV,
    cmdIn("leaderboard", MATCH)))).data.content, new RegExp(`<#${GROWTH}>`));
  // help/pro/quiz anywhere; admin exempt (lockout safety)
  assert.equal(await __test.checkChannelGate(ENV, cmdIn("help", MATCH)), null);
  assert.equal(await __test.checkChannelGate(ENV, cmdIn("quiz", FORM)), null);
  assert.equal(await __test.checkChannelGate(ENV,
    cmdIn("analyze", MATCH, "admin1")), null);
});

test("channel gate: private channels and their threads pass, others guided", async () => {
  mockFetch((url) => {
    if (url.includes("/channels/priv1"))
      return { text: JSON.stringify({ name: "private-owner-1234", parent_id: "cat1", type: 0 }) };
    if (url.includes("/channels/thr1"))
      return { text: JSON.stringify({ name: "解析 v.mp4", parent_id: FORM, type: 11 }) };
    if (url.includes("/channels/chat1"))
      return { text: JSON.stringify({ name: "雑談", parent_id: "cat2", type: 0 }) };
    return {};
  });
  assert.equal(await __test.checkChannelGate(ENV, cmdIn("analyze", "priv1")), null);
  assert.equal(await __test.checkChannelGate(ENV, cmdIn("iq", "priv1")), null);
  assert.equal(await __test.checkChannelGate(ENV, cmdIn("analyze", "thr1")), null);
  const guided = await body(await __test.checkChannelGate(ENV,
    cmdIn("analyze", "chat1")));
  assert.match(guided.data.content, /自分専用チャンネル/);
  assert.equal(guided.data.components[0].components[0].custom_id,
    "panel:private");
  // genre select placeholder is private-channel wording
  assert.match(__test.genreSelect().components[0].placeholder, /任意/);
  // lookup failure fails closed (no spam via unverifiable channel)
  mockFetch(() => ({ ok: false, status: 500, text: "err" }));
  const blocked = await body(await __test.checkChannelGate(ENV,
    cmdIn("analyze", "unknown9")));
  assert.match(blocked.data.content, /確認できませんでした/);
});

test("pro selection gate: custom needs pro_video, template needs choice", async () => {
  mockFetch(() => ({}));
  const att = { v1: { url: "https://cdn.discordapp.com/a/v.mp4",
                       filename: "v.mp4", content_type: "video/mp4", size: 1000 },
                p1: { url: "https://cdn.discordapp.com/a/pro.mp4",
                      filename: "pro.mp4", content_type: "video/mp4", size: 1000 } };
  const analyze = (user, options) => ({ ...cmdIn("analyze", FORM, user, options),
    data: { name: "analyze", options, resolved: { attachments: att } } });
  const noPro = await body(__test.checkAnalyzeGate(ENV, analyze("pro-u1", [
    { name: "video", value: "v1" }, { name: "pro_mode", value: "custom" }])));
  assert.match(noPro.data.content, /比較対象の動画/);
  const noTpl = await body(__test.checkAnalyzeGate(ENV, analyze("pro-u2", [
    { name: "video", value: "v1" }, { name: "pro_mode", value: "template" }])));
  assert.match(noTpl.data.content, /テンプレート/);
  assert.equal(__test.checkAnalyzeGate(ENV, analyze("pro-u3", [
    { name: "video", value: "v1" }, { name: "pro_mode", value: "custom" },
    { name: "pro_video", value: "p1" }])), null);
  // attachment alone implies custom; template choice alone implies template
  assert.deepEqual(__test.resolveProSelection({}, { url: "x" }),
    { mode: "custom", template: "" });
  assert.deepEqual(__test.resolveProSelection(
    { pro_template: "pro_wrist_shot_side" }, null),
    { mode: "template", template: "pro_wrist_shot_side" });
  assert.deepEqual(__test.resolveProSelection({}, null),
    { mode: "auto", template: "" });
});

test("result pro select re-analyzes with chosen template; custom guides", async () => {
  const calls = mockFetch((url) => url.includes("history.json")
    ? { json: { entries: [{ id: "entry1", user_id: "proowner",
        source: { video_url: "https://cdn.discordapp.com/attachments/1/2/v.mp4",
                  filename: "v.mp4", drill: "handling", focus: "center",
                  pro_mode: "custom",
                  pro_video_url: "https://cdn.discordapp.com/attachments/1/3/pro.mp4",
                  pro_filename: "pro.mp4" } }] } }
    : {});
  const c = ctx();
  const resp = await __test.handleComponent(ENV,
    interaction("result:pro:entry1:proowner", "proowner",
      { values: ["template:pro_handling_front"] }), c);
  assert.equal((await body(resp)).type, 5);
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("analyze.yml"));
  assert.ok(dispatch, "analyze.yml dispatched");
  const inputs = JSON.parse(dispatch.opts.body).inputs;
  assert.equal(inputs.pro_mode, "template");
  assert.equal(inputs.pro_template, "pro_handling_front");
  assert.equal(inputs.pro_video_url, ""); // custom pro dropped
  assert.equal(inputs.video_url,
    "https://cdn.discordapp.com/attachments/1/2/v.mp4");
  // custom choice / button: guidance, no dispatch
  const before = calls.length;
  const guide = await body(await __test.handleComponent(ENV,
    interaction("result:pro:entry1:proowner", "proowner", { values: ["custom"] }),
    ctx()));
  assert.match(guide.data.content, /解析オプション/);
  assert.match(guide.data.content, /比較対象の動画/);
  const guide2 = await body(await __test.handleComponent(ENV,
    interaction("result:pro-custom:entry1:owner1", "owner1"), ctx()));
  assert.match(guide2.data.content, /自前プロ/);
  assert.equal(calls.length, before);
  // stranger refused
  const denied = await body(await __test.handleComponent(ENV,
    interaction("result:pro:entry1:owner1", "stranger",
      { values: ["auto"] }), ctx()));
  assert.match(denied.data.content, /所有者か管理者/);
});

test("verify button grants the verified role via REST", async () => {
  const calls = mockFetch(() => ({}));
  const c = ctx();
  const env = { ...ENV, VERIFIED_ROLE_ID: "role-verified" };
  const resp = await __test.handleComponent(env,
    interaction("panel:verify", "newbie1"), c);
  assert.equal((await body(resp)).type, 5); // deferred ephemeral
  await Promise.all(c.pending);
  const grant = calls.find(x =>
    x.url.includes("/guilds/guild1/members/newbie1/roles/role-verified"));
  assert.ok(grant, "role grant PUT called");
  assert.equal(grant.opts.method, "PUT");
  const edit = calls.find(x => x.url.includes("/messages/@original"));
  assert.match(JSON.parse(edit.opts.body).content, /認証が完了/);
});

test("verify button is idempotent for already-verified members", async () => {
  const calls = mockFetch(() => ({}));
  const c = ctx();
  const env = { ...ENV, VERIFIED_ROLE_ID: "role-verified" };
  const inter = interaction("panel:verify", "member1");
  inter.member.roles = ["role-verified"];
  await __test.handleComponent(env, inter, c);
  await Promise.all(c.pending);
  assert.ok(!calls.some(x => x.url.includes("/roles/")),
    "no role grant call");
  const edit = calls.find(x => x.url.includes("/messages/@original"));
  assert.match(JSON.parse(edit.opts.body).content, /すでに認証済み/);
});

test("verify button explains missing VERIFIED_ROLE_ID and 403", async () => {
  // unset role id: guidance, no grant attempt
  let calls = mockFetch(() => ({}));
  let c = ctx();
  await __test.handleComponent(ENV, interaction("panel:verify", "newbie2"), c);
  await Promise.all(c.pending);
  assert.ok(!calls.some(x => x.url.includes("/roles/")));
  let edit = calls.find(x => x.url.includes("/messages/@original"));
  assert.match(JSON.parse(edit.opts.body).content, /VERIFIED_ROLE_ID/);
  // Discord 403 (missing Manage Roles / role hierarchy): friendly notice
  calls = mockFetch((url) => url.includes("/roles/")
    ? { ok: false, status: 403, text: '{"message":"Missing Permissions"}' }
    : {});
  c = ctx();
  const env = { ...ENV, VERIFIED_ROLE_ID: "role-verified" };
  await __test.handleComponent(env, interaction("panel:verify", "newbie3"), c);
  await Promise.all(c.pending);
  edit = calls.find(x => x.url.includes("/messages/@original"));
  assert.match(JSON.parse(edit.opts.body).content, /ロールの管理/);
});

test("checkTimeRange rejects bad ranges, accepts good ones", async () => {
  assert.equal(__test.checkTimeRange({}), null);
  assert.equal(__test.checkTimeRange({ start: 2, end: 12 }), null);
  const content = async (opts) =>
    (await __test.checkTimeRange(opts).json()).data.content;
  assert.match(await content({ start: -1 }), /0〜3600/);
  assert.match(await content({ start: 10, end: 5 }), /end は start より後/);
  assert.match(await content({ start: 0, end: 120 }), /60秒以内/);
});

test("/pb shows only own records (no other users' links)", async () => {
  mockFetch((url) => url.includes("history.json") ? { json: { entries: [
    { technique: "stickhandling", overall: 99, user_id: "someone-else",
      ts: "2026-12-25", message_url: "https://discord.com/channels/secret" },
    { technique: "stickhandling", overall: 80, user_id: "owner1",
      ts: "2026-12-25", message_url: "https://discord.com/channels/mine" },
  ] } } : {});
  const inter = { data: { name: "pb", options: [] },
    member: { user: { id: "owner1" } } };
  const resp = await __test.handlePb(ENV, inter);
  const text = JSON.stringify(await resp.json());
  assert.ok(text.includes("80点"));
  assert.ok(!text.includes("99点"));
  assert.ok(!text.includes("secret"));
});

test("/compare diffs own last two of same technique", async () => {
  mockFetch((url) => url.includes("history.json") ? { json: { entries: [
    { technique: "crossover", overall: 60, user_id: "me", ts: "2026-12-20",
      axes: { stance: 50, vision: 70 } },
    { technique: "crossover", overall: 99, user_id: "other", ts: "2026-12-21", axes: {} },
    { technique: "crossover", overall: 72, user_id: "me", ts: "2026-12-25",
      axes: { stance: 65, vision: 68 } },
  ] } } : {});
  const inter = { data: { name: "compare", options: [] },
    member: { user: { id: "me" } } };
  const text = JSON.stringify(await (await __test.handleCompare(ENV, inter)).json());
  assert.match(text, /60点 → \*\*72点\*\*（\+12点）/);
  assert.ok(!text.includes("99"));
});

test("verify button double-tap is rate limited", async () => {
  mockFetch(() => ({}));
  const env = { ...ENV, VERIFIED_ROLE_ID: "role1" };
  const c1 = ctx();
  await __test.handleComponent(env, interaction("panel:verify", "spam1"), c1);
  await Promise.all(c1.pending);
  const resp = await __test.handleComponent(env,
    interaction("panel:verify", "spam1"), ctx());
  assert.match((await body(resp)).data.content, /連打防止/);
});

test("find searches own tags only", async () => {
  mockFetch(() => ({ json: { entries: [
    { user_id: "owner1", technique: "crossover", overall: 80,
      ts: "2026-12-20T00:00:00Z", tags: ["試合前"], axes: { vision: 50 } },
    { user_id: "other", technique: "crossover", overall: 99,
      ts: "2026-12-21T00:00:00Z", tags: ["試合前"], axes: {} },
  ] } }));
  const inter = { type: 2, channel_id: "c", member: { user: { id: "owner1" } },
    data: { name: "find", options: [{ name: "query", value: "#試合前" }] } };
  const text = JSON.stringify(await (await __test.handleFind(ENV, inter)).json());
  assert.match(text, /80点/); assert.ok(!text.includes("99点"));
});

test("voice guide explains recording steps", async () => {
  const text = JSON.stringify(await (await __test.handleVoice()).json());
  assert.match(text, /音声メッセージ/); assert.match(text, /文字起こしは未対応/);
});

test("embedReply truncates overlong description", async () => {
  const data = await body(__test.embedReply("t", "x".repeat(5000), 0, true));
  assert.ok(data.data.embeds[0].description.length <= 4000);
});

test("analyze gate rejects too-short and too-long attachments", async () => {
  const mk = (dur, opts=[]) => ({ type:2, application_id:"app", token:"tok",
    channel_id:"chan1", guild_id:"guild1", member:{user:{id:"u1"}},
    data:{ name:"analyze", options:[
      {name:"video", type:11, value:"att1"}, ...opts],
      resolved:{ attachments:{ att1:{ id:"att1",
        url:"https://cdn.discordapp.com/a.mp4", content_type:"video/mp4",
        size:1000, duration_secs:dur } } } } });
  let r = await __test.checkAnalyzeGate(ENV, mk(0.4)).json();
  assert.match(r.data.content, /短すぎ/);
  r = await __test.checkAnalyzeGate(ENV, mk(120)).json();
  assert.match(r.data.content, /長すぎ/);
  r = __test.checkAnalyzeGate(ENV, mk(120,
    [{name:"start",type:10,value:10},{name:"end",type:10,value:25}]));
  assert.equal(r, null);
});

test("goal shows gap and weak axis from own history", async () => {
  mockFetch((url) => url.includes("history.json") ? { json: { entries: [
    { user_id: "owner1", technique: "crossover", overall: 60, ts: "2026-12-20", axes: { stance: 50, vision: 80 } },
    { user_id: "owner1", technique: "crossover", overall: 65, ts: "2026-12-21", axes: { stance: 55, vision: 82 } },
    { user_id: "owner1", technique: "crossover", overall: 70, ts: "2026-12-22", axes: { stance: 58, vision: 85 } },
    { user_id: "other", technique: "crossover", overall: 99, ts: "2026-12-22", axes: {} },
  ] } } : {});
  const inter = { member: { user: { id: "owner1" } },
    data: { name: "goal", options: [{ name: "target", value: 80 }] } };
  const text = JSON.stringify(await (await __test.handleGoal(ENV, inter)).json());
  assert.match(text, /自己ベスト \*\*70点/);
  assert.match(text, /あと \*\*10点/);
  assert.match(text, /姿勢・膝/);
  assert.ok(!text.includes("99点"));
});

test("drill menu targets weakest axis", async () => {
  mockFetch((url) => url.includes("history.json") ? { json: { entries: [
    { user_id: "owner1", technique: "stickhandling", overall: 70, ts: "2026-12-22",
      axes: { stance: 80, vision: 40 } },
  ] } } : {});
  const inter = { member: { user: { id: "owner1" } }, data: { name: "drill", options: [] } };
  const text = JSON.stringify(await (await __test.handleDrill(ENV, inter)).json());
  assert.match(text, /弱点軸: \*\*視野/);
  assert.match(text, /ヘッドアップ/);
});

test("streak calendar and consecutive days", () => {
  const today = new Date("2026-12-26T03:00:00Z"); // JST 12:00
  const lines = __test.streakLines(
    ["2026-12-24", "2026-12-25", "2026-12-26"], today).join("\n");
  assert.match(lines, /連続 \*\*3日/);
  assert.match(lines, /活動 3日/);
  const gap = __test.streakLines(["2026-12-20"], today).join("\n");
  assert.match(gap, /連続 \*\*0日/);
});

test("goal/drill/streak survive malformed history", async () => {
  mockFetch((url) => url.includes("history.json") ? { json: { entries: [
    null, { user_id: "owner1", overall: "bad", axes: null },
    { user_id: "owner1", technique: "crossover", overall: 70,
      ts: "not-a-date", axes: { stance: "x", vision: 50 } },
  ] } } : { json: { entries: [] } });
  const mk = (name) => ({ member: { user: { id: "owner1" } },
    data: { name, options: [] } });
  for (const [fn, name] of [[__test.handleGoal, "goal"],
      [__test.handleDrill, "drill"], [__test.handleStreak, "streak"]]) {
    const resp = await fn(ENV, mk(name));
    assert.ok(resp, name);
    JSON.stringify(await resp.json());
  }
});

test("report summarizes 7/28 days, own only", async () => {
  const now = new Date();
  const iso = d => new Date(now - d*86400_000).toISOString();
  const lines = __test.reportLines([
    { technique: "crossover", overall: 80, ts: iso(1), axes: { stance: 90, vision: 60 } },
    { technique: "crossover", overall: 60, ts: iso(20), axes: { stance: 70, vision: 50 } },
    { technique: "crossover", overall: 99, ts: iso(40) },
    null, { overall: "bad", ts: iso(1) },
  ], now).join("\n");
  assert.match(lines, /直近7日: \*\*1本\*\* 平均80点/);
  assert.match(lines, /直近28日: \*\*2本\*\* 平均70点/);
  assert.match(lines, /弱点: \*\*視野\*\*/);
});

test("checklist by genre with fallback", async () => {
  const mk = genre => ({ member: { user: { id: "u1" } },
    data: { name: "checklist", options: genre ? [{ name: "genre", value: genre }] : [] } });
  const shoot = JSON.stringify(await (await __test.handleChecklist(ENV, mk("shooting"))).json());
  assert.match(shoot, /真横から/);
  const bad = JSON.stringify(await (await __test.handleChecklist(ENV, mk("nope"))).json());
  assert.match(bad, /撮影チェック（自動）/);
});

test("badge lines earned and next hints, malformed safe", () => {
  const lines = __test.badgeLines([
    { technique: "crossover", overall: 85, ts: "2026-12-25T00:00:00Z" },
    null, { overall: "bad" },
  ], [{ correct: true }]).join("\n");
  assert.match(lines, /獲得 \*\*3\/9\*\*/);
  assert.match(lines, /ベスト80点.*✅/);
  assert.match(lines, /解析10本（あと9本）/);
  assert.match(__test.badgeLines([], []).join("\n"), /最初のバッジ/);
});

test("pb/leaderboard/mystats/drill survive malformed rows", async () => {
  mockFetch((url) => url.includes("history.json") ? { json: { entries: [
    null, "junk", { user_id: "owner1", technique: "crossover", overall: "bad" },
    { user_id: "owner1", technique: "crossover", overall: 77, ts: "2026-12-25", axes: {} },
  ] } } : { json: { entries: [], users: {} } });
  const mk = name => ({ member: { user: { id: "owner1" } }, data: { name, options: [] } });
  for (const [fn, name] of [[__test.handlePb, "pb"],
      [__test.handleLeaderboard, "leaderboard"],
      [__test.handleMystats, "mystats"], [__test.handleDrill, "drill"]]) {
    const text = JSON.stringify(await (await fn(ENV, mk(name))).json());
    assert.doesNotMatch(text, /NaN/, name);
  }
  assert.deepEqual(__test.validEntries([null, { overall: 1 }, { overall: NaN }]),
    [{ overall: 1 }]);
});

test("today plan reflects done state and weak axis", () => {
  const now = new Date("2026-12-26T03:00:00Z");
  const lines = __test.todayLines([
    { technique: "crossover", overall: 70, ts: "2026-12-26T01:00:00Z",
      axes: { stance: 80, vision: 40 } },
    null, { overall: "bad" },
  ], [], now).join("\n");
  assert.match(lines, /今日の解析: 済み/);
  assert.match(lines, /今日のクイズ: まだ/);
  assert.match(lines, /重点軸: \*\*視野\*\*/);
  assert.match(__test.todayLines([], [], now).join("\n"), /基準を作ろう/);
});

test("url allowlist rejects port/userinfo tricks", () => {
  assert.equal(__test.isDiscordCdnUrl("https://cdn.discordapp.com/a/v.mp4"), true);
  assert.equal(__test.isDiscordCdnUrl("https://cdn.discordapp.com:8443/v.mp4"), false);
  assert.equal(__test.isDiscordCdnUrl("https://u:p@cdn.discordapp.com/v.mp4"), false);
  assert.equal(__test.isYoutubeUrl("https://youtu.be:8443/abc"), false);
});


test("next recommends unseen then neglected technique", () => {
  const now = new Date("2026-12-26T03:00:00Z");
  assert.match(__test.nextLines([], now).join("\n"), /基準を作ろう/);
  const unseen = __test.nextLines([
    { technique: "crossover", overall: 70, ts: "2026-12-25T00:00:00Z", axes: { vision: 40 } },
  ], now).join("\n");
  assert.match(unseen, /フォワードストライド/);
  assert.match(unseen, /意識する軸: \*\*視野\*\*/);
  const all = Object.keys({forward_stride:1,crossover:1,stickhandling:1,wrist_shot:1,slap_shot:1,sweep_pass:1})
    .map((technique,i)=>({technique,overall:60+i,ts:`2026-12-${10+i}T00:00:00Z`}));
  assert.match(__test.nextLines(all, now).join("\n"), /フォワードストライド/);
});


test("consistency uses median/IQR and finds swing axis", () => {
  const rows=[60,62,63,64,95].map((overall,i)=>({technique:"crossover",overall,
    ts:`2026-12-2${i}T00:00:00Z`,axes:{stance:60+i*10,vision:70}}));
  const text=__test.consistencyLines(rows).join("\n");
  assert.match(text,/中央値 \*\*63点\*\*/);
  assert.match(text,/ばらつき最大の軸: \*\*姿勢・膝\*\*/);
  assert.match(__test.consistencyLines(rows.slice(0,2)).join("\n"),/3本以上/);
});


test("validEntries rejects out-of-range scores; find tolerates bad tags", () => {
  assert.deepEqual(__test.validEntries([{overall:-1},{overall:101},{overall:50}]),
    [{overall:50}]);
  assert.doesNotThrow(()=>__test.entryHaystack({technique:"crossover",tags:"bad",axes:null}));
});

test("forecast regression predicts rise and goal days", () => {
  const mk=(d,score)=>({technique:"stickhandling",overall:score,ts:new Date(Date.UTC(2026,11,1+d)).toISOString(),axes:{}});
  const rows=[mk(0,60),mk(7,65),mk(14,70),mk(21,75)];
  const text=__test.forecastLines(rows,85,new Date(Date.UTC(2026,11,22))).join("\n");
  assert.match(text,/上昇中/); assert.match(text,/目標85点まで/);
  assert.match(__test.forecastLines(rows.slice(0,2)).join("\n"),/4本以上/);
  const flat=[mk(0,70),mk(7,70),mk(14,69),mk(21,70)];
  assert.match(__test.forecastLines(flat,90,new Date(Date.UTC(2026,11,22))).join("\n"),/届きません/);
});

test("axis profile bars and weak/strong", () => {
  const rows=[{technique:"stickhandling",overall:80,ts:"2026-12-01T00:00:00Z",axes:{stance:90,vision:50,tempo_release:70}},
              {technique:"wrist_shot",overall:82,ts:"2026-12-02T00:00:00Z",axes:{stance:80,vision:60,tempo_release:999}}];
  const text=__test.axisLines(rows).join("\n");
  assert.match(text,/姿勢・膝/); assert.match(text,/伸ばしどころ: \*\*視野/);
  assert.doesNotMatch(text,/999/);
  assert.match(__test.axisLines([]).join("\n"),/まだありません/);
});

test("parseOptions/modalValues reject prototype pollution keys", () => {
  const { opts } = __test.parseOptions({data:{options:[
    {name:"__proto__",value:{polluted:1}},{name:"drill",value:"auto"}]}});
  assert.equal(opts.drill,"auto"); assert.equal({}.polluted,undefined);
  const vals=__test.modalValues({data:{components:[{components:[
    {custom_id:"__proto__",value:"x"},{custom_id:"title",value:"ok"}]}]}});
  assert.equal(vals.title,"ok"); assert.equal({}.polluted,undefined);
});

test("plan rotates neglected techniques with rest day", () => {
  const rows=[{technique:"stickhandling",overall:80,ts:"2026-12-20T00:00:00Z",axes:{vision:40,stance:90}}];
  const text=__test.planLines(rows,new Date(Date.UTC(2026,11,26))).join("\n");
  assert.match(text,/テーマ軸: \*\*視野/); assert.match(text,/休養/);
  assert.match(text,/フォワードストライド/); // unseen first
  assert.equal(text.split("\n").filter(l=>l.includes("🎬")).length,6);
});

test("warmup genre menus and season monthly summary", () => {
  assert.ok(__test.WARMUPS.shooting.length>=3);
  const rows=[
    {overall:70,ts:"2026-11-10T00:00:00Z",technique:"crossover"},
    {overall:80,ts:"2026-11-20T00:00:00Z",technique:"crossover"},
    {overall:90,ts:"2026-12-05T00:00:00Z",technique:"crossover"},
    {overall:999,ts:"2026-12-06T00:00:00Z",technique:"crossover"}];
  const text=__test.seasonLines(rows).join("\n");
  assert.match(text,/2026-11\*\* 2本 平均75\.0点/);
  assert.match(text,/2026-12\*\* 1本 平均90\.0点（前月比 \+15\.0） ベスト90点/);
  assert.match(__test.seasonLines([]).join("\n"),/まだありません/);
});

test("maxOf/minOf handle huge arrays without spread overflow", () => {
  const big=Array.from({length:300000},(_,i)=>i%97);
  assert.equal(__test.maxOf(big),96);
  assert.equal(__test.minOf(big),0);
  assert.equal(__test.maxOf([]),-Infinity);
});

test("milestone next thresholds", () => {
  const rows=Array.from({length:8},(_,i)=>({overall:70+i,ts:`2026-12-0${i+1}T00:00:00Z`,technique:"crossover"}));
  const text=__test.milestoneLines(rows).join("\n");
  assert.match(text,/8本/); assert.match(text,/あと\*\*2本\*\*で10本/);
  assert.match(text,/ベストあと\*\*3点\*\*で80点台/);
  assert.match(__test.milestoneLines([]).join("\n"),/最初の1本/);
});

test("calendar 28-day heatmap counts JST days", () => {
  const now=new Date("2026-12-26T03:00:00Z"); // JST 12-26 noon
  const rows=[
    {overall:80,ts:"2026-12-26T01:00:00Z"},
    {overall:90,ts:"2026-12-26T02:00:00Z"},
    {overall:70,ts:"2026-11-01T00:00:00Z"}]; // outside 28d
  const text=__test.calendarLines(rows,now).join("\n");
  assert.match(text,/28日で \*\*2本\*\* \/ 活動\*\*1日\*\*/);
  assert.match(text,/ベスト\*\*90点\*\*/);
  assert.ok(text.includes("🟦")); // 2 on same day
  assert.match(__test.calendarLines([],now).join("\n"),/まだありません/);
});

test("export CSV sanitizes tags and caps rows", () => {
  const rows=Array.from({length:35},(_,i)=>({overall:60+i%30,
    ts:`2026-12-${String(1+i%26).padStart(2,"0")}T00:00:00Z`,
    technique:"crossover",weak_axis:"vision",
    tags:["@everyone","a,b\nc"]}));
  const text=__test.exportLines(rows).join("\n");
  assert.ok(!text.includes("@everyone"));
  assert.equal(text.split("\n").filter(l=>l.startsWith("2026-")).length,30);
  assert.match(text,/date,technique,overall/);
  assert.match(__test.exportLines([]).join("\n"),/まだありません/);
});

test("sessions/peak/volume/recovery from own history", () => {
  const now=new Date("2026-12-26T03:00:00Z");
  const rows=[
    {overall:80,ts:"2026-12-25T01:00:00Z",technique:"crossover"},
    {overall:90,ts:"2026-12-25T02:00:00Z",technique:"wrist_shot"},
    {overall:70,ts:"2026-12-20T01:00:00Z",technique:"crossover"}];
  assert.match(__test.sessionLines(rows).join("\n"),/2026-12-25\*\* 2本 平均85\.0点/);
  assert.match(__test.peakLines(rows).join("\n"),/最高の1本: \*\*90点\*\*/);
  assert.match(__test.volumeLines(rows,now).join("\n"),/直近4週/);
  assert.match(__test.recoveryLines(rows,now).join("\n"),/最終記録: \*\*2026-12-25\*\*（1日前）/);
  for(const f of [__test.sessionLines,__test.peakLines,__test.volumeLines,__test.recoveryLines])
    assert.match(f([],now).join("\n"),/まだありません/);
});

test("distribution histogram and median", () => {
  const rows=[55,65,75,85,95].map(overall=>({overall,ts:"2026-12-25T01:00:00Z"}));
  const text=__test.distributionLines(rows).join("\n");
  assert.match(text,/中央値\*\*75点\*\*/);
  assert.match(text,/90点台 █ 1本/);
  assert.match(__test.distributionLines([]).join("\n"),/まだありません/);
});

test("weekday groups by JST weekday", () => {
  const rows=[{ts:"2026-12-26T01:00:00Z",overall:80,technique:"crossover"},{ts:"2026-12-26T02:00:00Z",overall:90,technique:"crossover"}];
  const text=__test.weekdayLines(rows).join("\n");
  assert.match(text,/土曜/); assert.match(text,/平均85\.0点/);
  assert.match(__test.weekdayLines([]).join("\n"),/まだありません/);
});

test("balance shows technique mix and least", () => {
  const rows=[{overall:80,technique:"crossover"},{overall:90,technique:"crossover"}];
  const text=__test.balanceLines(rows).join("\n");
  assert.match(text,/クロスオーバー.*2本 \(100%\)/); assert.match(text,/一番少ない/);
});

test("momentum recent vs previous", () => {
  const rows=[60,60,60,60,60,80,80,80,80,80].map((overall,i)=>({overall,ts:`2026-12-${String(i+1).padStart(2,"0")}T01:00:00Z`}));
  const text=__test.momentumLines(rows).join("\n");
  assert.match(text,/直近5本 平均\*\*80\.0点\*\*/); assert.match(text,/差 \*\*\+20\.0点\*\*/);
  assert.match(__test.momentumLines([]).join("\n"),/まだありません/);
});

test("hour buckets by JST", () => {
  const rows=[{overall:80,ts:"2026-12-26T01:00:00Z"},{overall:90,ts:"2026-12-26T02:00:00Z"}]; // JST 10,11
  const text=__test.hourLines(rows).join("\n");
  assert.match(text,/午前\(9-12時\).*2本 平均85\.0点/);
  assert.match(__test.hourLines([]).join("\n"),/まだありません/);
});

test("focus weakest axis frequency", () => {
  const rows=[{overall:80,weak_axis:"vision"},{overall:70,weak_axis:"vision"},{overall:90,weak_axis:"stance"}];
  const text=__test.focusLines(rows).join("\n");
  assert.match(text,/視野.*2本 \(67%\)/); assert.match(text,/最優先は\*\*視野\*\*/);
});


test("grade bands and next grade gap", () => {
  const rows=[95,85,75,65,55].map(overall=>({overall}));
  const text=__test.gradeLines(rows).join("\n");
  assert.match(text,/S（90点〜） █ 1本/); assert.match(text,/S到達済み/);
  assert.match(__test.gradeLines([{overall:87}]).join("\n"),/あと\*\*3点\*\*/);
  assert.match(__test.gradeLines([]).join("\n"),/まだありません/);
});

test("records per-axis best", () => {
  const rows=[{overall:80,technique:"crossover",ts:"2026-12-25T01:00:00Z",axes:{stance:90,vision:60}},
              {overall:85,technique:"wrist_shot",ts:"2026-12-26T01:00:00Z",axes:{stance:70,vision:95}}];
  const text=__test.recordLines(rows).join("\n");
  assert.match(text,/姿勢・膝 \*\*90点\*\*/); assert.match(text,/視野 \*\*95点\*\*/);
  assert.match(__test.recordLines([]).join("\n"),/まだありません/);
});

test("improve first5 vs last5", () => {
  const rows=[...Array(5)].map((_,i)=>({overall:60,ts:`2026-12-0${i+1}T01:00:00Z`,axes:{stance:50,vision:80}}))
    .concat([...Array(5)].map((_,i)=>({overall:80,ts:`2026-12-1${i}T01:00:00Z`,axes:{stance:90,vision:70}})));
  const text=__test.improveLines(rows).join("\n");
  assert.match(text,/\+20\.0点/); assert.match(text,/一番伸びたのは\*\*姿勢・膝\*\*/);
  assert.match(__test.improveLines(rows.slice(0,3)).join("\n"),/6本以上/);
});

test("tags frequency and average", () => {
  const rows=[{overall:80,tags:["試合前","膝"]},{overall:90,tags:["試合前"]},{overall:70,tags:[]}];
  const text=__test.tagLines(rows).join("\n");
  assert.match(text,/#試合前 █{2} 2本 平均85\.0点 ベスト90点/);
  assert.match(__test.tagLines([]).join("\n"),/まだありません/);
});

test("recent latest with same-technique delta", () => {
  const rows=[{overall:70,technique:"crossover",ts:"2026-12-24T01:00:00Z",weak_axis:"vision"},
              {overall:80,technique:"wrist_shot",ts:"2026-12-25T01:00:00Z"},
              {overall:85,technique:"crossover",ts:"2026-12-26T01:00:00Z",weak_axis:"stance"}];
  const text=__test.recentLines(rows).join("\n");
  assert.match(text,/クロスオーバー\*\* 85点（同種目 前回比 \+15点） 弱点:姿勢・膝/);
  assert.ok(text.indexOf("85点")<text.indexOf("70点"));
  assert.match(__test.recentLines([]).join("\n"),/まだありません/);
});

test("climbLines lists PB updates only", () => {
  const rows=[{ts:"2026-12-01T03:00:00Z",technique:"crossover",overall:60},
    {ts:"2026-12-02T03:00:00Z",technique:"crossover",overall:55},
    {ts:"2026-12-03T03:00:00Z",technique:"wrist_shot",overall:72}];
  const text=__test.climbLines(rows).join("\n");
  assert.match(text,/更新 \*\*2回\*\*/); assert.match(text,/72点/); assert.doesNotMatch(text,/55点/);
  assert.match(__test.climbLines([]).join("\n"),/まだありません/);
});

test("dormantLines puts never-filmed first", () => {
  const now=Date.parse("2026-12-26T03:00:00Z");
  const rows=[{ts:"2026-12-25T03:00:00Z",technique:"crossover",overall:70}];
  const lines=__test.dormantLines(rows,now);
  assert.match(lines[0],/まだ未撮影/);
  assert.match(lines.join("\n"),/クロスオーバー.*1日前/);
});

test("synergyLines finds correlated axis", () => {
  const rows=Array.from({length:8},(_,i)=>({ts:"2026-12-01T03:00:00Z",technique:"crossover",
    overall:50+i*5,axes:{stance:50+i*5,vision:70}}));
  const text=__test.synergyLines(rows).join("\n");
  assert.match(text,/r=1\.00/);
  assert.match(__test.synergyLines([]).join("\n"),/少ない/);
});

test("gapLines median interval", () => {
  const rows=[0,1,3,6].map(d=>({ts:new Date(Date.UTC(2026,11,1+d,3)).toISOString(),technique:"crossover",overall:70}));
  const text=__test.gapLines(rows).join("\n");
  assert.match(text,/中央値 \*\*2\.0日\*\*/); assert.match(text,/最長 3\.0日/);
  assert.match(__test.gapLines([]).join("\n"),/2本以上/);
});

test("outlierLines flags extremes", () => {
  const rows=[60,62,61,63,62,95].map((o,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,technique:"crossover",overall:o}));
  const text=__test.outlierLines(rows).join("\n");
  assert.match(text,/🚀.*95点/);
  assert.match(__test.outlierLines([]).join("\n"),/6本以上/);
});

test("validEntries drops bad technique and caps scan", () => {
  const rows=[{overall:70,technique:"crossover"},{overall:70,technique:123},
              {overall:70},{overall:101,technique:"crossover"}];
  assert.equal(__test.validEntries(rows).length,2);
});

test("rangeLines quartiles per technique", () => {
  const rows=[50,60,70,80,90].map(o=>({ts:"2026-12-01T03:00:00Z",technique:"crossover",overall:o}));
  const text=__test.rangeLines(rows).join("\n");
  assert.match(text,/50–90点/); assert.match(text,/中央値 70点/);
  assert.match(__test.rangeLines([]).join("\n"),/3本以上/);
});

test("comebackLines after long gap", () => {
  const rows=[{ts:"2026-12-01T03:00:00Z",technique:"crossover",overall:60},
              {ts:"2026-12-11T03:00:00Z",technique:"crossover",overall:72}];
  const text=__test.comebackLines(rows).join("\n");
  assert.match(text,/10日ぶり/); assert.match(text,/60→72点/);
  assert.match(__test.comebackLines([]).join("\n"),/まだありません/);
});

test("plateauLines slope verdict", () => {
  const rows=[60,62,64,66,68,70].map((o,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,technique:"crossover",overall:o}));
  assert.match(__test.plateauLines(rows).join("\n"),/上昇中/);
  assert.match(__test.plateauLines([]).join("\n"),/6本以上/);
});
test("firstlastLines growth", () => {
  const rows=[50,52,54,70,72,74].map((o,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,technique:"crossover",overall:o}));
  assert.match(__test.firstlastLines(rows).join("\n"),/52\.0 → 72\.0点/);
});
test("varietyLines entropy", () => {
  const rows=[...Array(4)].map(()=>({technique:"crossover",overall:70}))
    .concat([...Array(4)].map(()=>({technique:"wrist_shot",overall:70})));
  assert.match(__test.varietyLines(rows).join("\n"),/実効種目数 \*\*2\.0\*\*/);
});
test("percentileLines anonymous rank", () => {
  const rows=[{user_id:"me",technique:"crossover",overall:90},
              {user_id:"a",technique:"crossover",overall:70},
              {user_id:"b",technique:"crossover",overall:80}];
  assert.match(__test.percentileLines(rows,"me").join("\n"),/上位 \*\*0%\*\*/);
  assert.match(__test.percentileLines(rows,"zzz").join("\n"),/まず/);
});

test("percentileLines excludes opted-out and low reliability", () => {
  const rows=[{user_id:"me",technique:"crossover",overall:90},
              {user_id:"a",technique:"crossover",overall:99},
              {user_id:"b",technique:"crossover",overall:95,reliability:"低"}];
  const settings={users:{a:{leaderboard_opt_out:true}}};
  assert.match(__test.percentileLines(rows,"me",settings).join("\n"),/他の人の記録/);
});

test("efficiencyLines gain per clip", () => {
  const rows=[50,52,54,70,72,74].map((o,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,technique:"crossover",overall:o}));
  assert.match(__test.efficiencyLines(rows).join("\n"),/\+20\.0点/);
});

test("heatmapLines weekday band grid", () => {
  const rows=Array.from({length:5},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,technique:"crossover",overall:60}));
  assert.match(__test.heatmapLines(rows).join("\n"),/最多は/);
});

test("volatilityLines swing and floor", () => {
  const rows=[50,70,50,70,60,61,62,63].map((o,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,technique:"crossover",overall:o}));
  assert.match(__test.volatilityLines(rows).join("\n"),/床/);
});

test("bestdayLines ranks days by average", () => {
  const rows=[{ts:"2026-12-01T03:00:00Z",overall:90},{ts:"2026-12-01T04:00:00Z",overall:80},
    {ts:"2026-12-02T03:00:00Z",overall:50},{ts:"2026-12-02T04:00:00Z",overall:60}];
  assert.match(__test.bestdayLines(rows).join("\n"),/2026-12-01.*平均85/);
});

test("axisgapLines gap trend", () => {
  const rows=Array.from({length:6},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,overall:60,
    axes:{stance:40+i*5,vision:80}}));
  assert.match(__test.axisgapLines(rows).join("\n"),/軸ギャップ/);
});

test("depthLines session position buckets", () => {
  const rows=[50,60,70,80,55,65].map((o,i)=>({ts:`2026-12-0${1+Math.floor(i/4)}T0${3+i%4}:00:00Z`,overall:o}));
  const out=__test.depthLines(rows).join("\n");
  assert.match(out,/1本目/); assert.match(out,/4本目以降/);
});

test("weekendLines weekday vs weekend", () => {
  // 2026-12-05 Sat / 12-06 Sun / 12-07 Mon / 12-08 Tue (JST, +9h from 03Z)
  const rows=[{ts:"2026-12-05T03:00:00Z",overall:90},{ts:"2026-12-06T03:00:00Z",overall:80},
    {ts:"2026-12-07T03:00:00Z",overall:60},{ts:"2026-12-08T03:00:00Z",overall:50}];
  assert.match(__test.weekendLines(rows).join("\n"),/週末の方が調子いい/);
});

test("ceilingLines top3 vs median", () => {
  const rows=[50,52,54,56,90,92,94].map(o=>({overall:o}));
  const out=__test.ceilingLines(rows).join("\n");
  assert.match(out,/天井（上位3本平均）: \*\*92\.0点\*\*/);
  assert.match(out,/波が大きい/);
});

test("peakwindowLines rolling5 best period", () => {
  const rows=[50,52,54,56,58,90,92,94,96,98].map((o,i)=>({ts:`2026-12-${String(i+1).padStart(2,"0")}T03:00:00Z`,overall:o}));
  const out=__test.peakwindowLines(rows).join("\n");
  assert.match(out,/ピーク期（5本平均）/); assert.match(out,/今がほぼピーク期/);
});

test("rhythmLines interval regularity", () => {
  const rows=Array.from({length:7},(_,i)=>({ts:`2026-12-${String(1+i*2).padStart(2,"0")}T03:00:00Z`,overall:60}));
  const out=__test.rhythmLines(rows).join("\n");
  assert.match(out,/中央値 \*\*2\.0日\*\*/); assert.match(out,/かなり規則的/);
});

test("weaktrendLines weakest axis first half vs recent", () => {
  const rows=Array.from({length:8},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,overall:60,
    axes:{stance:i<4?40:55,vision:80}}));
  const out=__test.weaktrendLines(rows).join("\n");
  assert.match(out,/40→\*\*55点\*\*/); assert.match(out,/底上げが進んでる/);
});

test("droughtLines days since PB per technique", () => {
  const now=new Date("2026-12-26T03:00:00Z");
  const rows=[
    {ts:"2026-12-01T03:00:00Z",technique:"crossover",overall:90},
    {ts:"2026-12-10T03:00:00Z",technique:"crossover",overall:80},
    {ts:"2026-12-24T03:00:00Z",technique:"wrist_shot",overall:70}];
  const out=__test.droughtLines(rows,now).join("\n");
  assert.match(out,/クロスオーバー: ベスト \*\*90点\*\*（2026-12-01）から \*\*25日\*\*・その後1本/);
});

test("sessionbestLines daily best trend", () => {
  const rows=[];
  [50,55,60,65,70,75].forEach((o,i)=>{
    rows.push({ts:`2026-12-0${i+1}T03:00:00Z`,overall:o});
    rows.push({ts:`2026-12-0${i+1}T04:00:00Z`,overall:o-20});});
  const out=__test.sessionbestLines(rows).join("\n");
  assert.match(out,/2026-12-06: ベスト \*\*75点\*\*（2本）/);
  assert.match(out,/最高到達点が上がってる/);
});

test("techgapLines strongest vs weakest technique", () => {
  const rows=[
    ...[90,92,94].map(o=>({technique:"crossover",overall:o})),
    ...[50,52,54].map(o=>({technique:"wrist_shot",overall:o})),
    {technique:"slap_shot",overall:99}];
  const out=__test.techgapLines(rows).join("\n");
  assert.match(out,/最強−最弱の差: \*\*40\.0点\*\*/);
  assert.doesNotMatch(out,/スラップショット/);
});

test("qualityLines reliability mix and detection rate", () => {
  const rows=[
    {overall:80,reliability:"高",detection_rate:0.95},
    {overall:70,reliability:"中",detection_rate:0.85},
    {overall:60,reliability:"低",detection_rate:0.55},
    {overall:65,reliability:"低",detection_rate:2}];
  const out=__test.qualityLines(rows).join("\n");
  assert.match(out,/高 \*\*1本\*\* \/ 中 1本 \/ 低 2本/);
  assert.match(out,/検出率 平均 \*\*78%\*\*（3本）/);
  assert.match(out,/信頼度「低」が多い/);
});

test("coverageLines axis 70+ share", () => {
  const rows=Array.from({length:6},(_,i)=>({overall:70,
    axes:{stance:i<3?80:60,vision:90}}));
  const out=__test.coverageLines(rows).join("\n");
  assert.match(out,/視野: 70点以上 \*\*100%\*\*（6本）/);
  assert.match(out,/姿勢・膝: 70点以上 \*\*50%\*\*/);
});

test("metricsLines raw metric trend", () => {
  const rows=Array.from({length:8},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,overall:70,
    summary:{look_up_ratio:i<4?0.4:0.7,avg_knee_angle:i<4?120:105}}));
  const out=__test.metricsLines(rows).join("\n");
  assert.match(out,/ヘッドアップ率: 40% → \*\*70%\*\*/);
  assert.match(out,/平均膝角: 120\.0° → \*\*105\.0°\*\*/);
});

test("genremixLines genre share", () => {
  const rows=[...Array(8)].map(()=>({overall:70,genre:"skate"}))
    .concat([{overall:60,genre:"handling"},{overall:80,genre:"handling"}]);
  const out=__test.genremixLines(rows).join("\n");
  assert.match(out,/スケート: \*\*80%\*\*（8本・平均70\.0点）/);
  assert.match(out,/偏ってる/);
});

test("null metrics are not counted as zeroes", () => {
  const q=__test.qualityLines([
    {overall:80,reliability:"高",detection_rate:0.9},
    {overall:70,reliability:"高",detection_rate:null},
    {overall:60,reliability:"中",detection_rate:""}]).join("\n");
  assert.match(q,/検出率 平均 \*\*90%\*\*（1本）/);
  const rows=Array.from({length:6},(_,i)=>({overall:70,
    axes:{stance:i<3?80:null}}));
  // only 3 numeric stance values (<5) -> axis excluded entirely
  assert.doesNotMatch(__test.coverageLines(rows).join("\n"),/姿勢・膝/);
});

test("promixLines comparison-target share", () => {
  const rows=[...Array(7)].map(()=>({overall:70,pro_mode:"auto"}))
    .concat([...Array(3)].map(()=>({overall:60,pro_mode:"custom"})));
  const out=__test.promixLines(rows).join("\n");
  assert.match(out,/自動（内蔵プロ）: \*\*70%\*\*（7本・平均70\.0点）/);
  assert.match(out,/自前プロ比較が多い/);
});

test("shootingLines shooting metric trend", () => {
  const rows=Array.from({length:8},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,overall:70,
    shooting:{release_time_ms:i<4?500:400,weight_transfer_ratio:i<4?0.5:0.8}}));
  const out=__test.shootingLines(rows).join("\n");
  assert.match(out,/リリース時間: 500ms → \*\*400ms\*\*/);
  assert.match(out,/体重移動率: 50% → \*\*80%\*\*/);
});

test("handmixLines hand and mirror share", () => {
  const rows=[...Array(4)].map(()=>({overall:70,source:{hand:"left"}}))
    .concat([{overall:70,source:{hand:"right",mirror:true}},
             {overall:70,source:null}]);
  const out=__test.handmixLines(rows).join("\n");
  assert.match(out,/左 \*\*4本\*\* \/ 右 1本 \/ 未指定 1本/);
  assert.match(out,/L\/R反転で再解析: \*\*1本\*\*/);
});

test("tagrateLines tagged share", () => {
  const rows=[{overall:70,tags:["氷上"]},{overall:70,tags:[]},
    {overall:70},{overall:70,tags:["膝"]},{overall:70,tags:null}];
  const out=__test.tagrateLines(rows).join("\n");
  assert.match(out,/タグ付き: \*\*2\/5本（40%）\*\*/);
  assert.match(out,/タグなしが多い/);
});

test("handmix/tagrate/promix ignore malformed history values", () => {
  const rows=[...Array(5)].map(()=>({overall:70,source:{hand:"left",mirror:"false"},
    tags:["",null,42],pro_mode:"weird"}));
  assert.match(__test.handmixLines(rows).join("\n"),/L\/R反転で再解析: \*\*0本\*\*/);
  assert.match(__test.tagrateLines(rows).join("\n"),/タグ付き: \*\*0\/5本（0%）\*\*/);
  assert.match(__test.promixLines(rows).join("\n"),/不明: \*\*100%\*\*/);
});

test("prouseLines pro reference share", () => {
  const rows=[...Array(7)].map(()=>({overall:70,pro_label:"Zubov",pro_mode:"auto"}))
    .concat([...Array(3)].map(()=>({overall:60,pro_label:"Pexels A",pro_mode:"template"})));
  const out=__test.prouseLines(rows).join("\n");
  assert.match(out,/Zubov: \*\*70%\*\*（7本・平均70\.0点）/);
  assert.match(out,/同じプロとの比較が中心/);
});

test("detecttrendLines detection trend", () => {
  const rows=Array.from({length:8},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,
    overall:70,detection_rate:i<4?0.6:0.95}));
  const out=__test.detecttrendLines(rows).join("\n");
  assert.match(out,/骨格検出率: 60% → \*\*95%\*\*（\+35pt）/);
  assert.match(out,/検出は安定/);
});

test("archiveLines record completeness", () => {
  const rows=Array.from({length:5},(_,i)=>({overall:70,
    message_url:"https://discord.com/channels/1/2/3",
    source:{video_url:"https://cdn.discordapp.com/x.mp4"},
    tags:i<2?["氷上"]:[]}));
  const out=__test.archiveLines(rows).join("\n");
  assert.match(out,/結果リンクあり: \*\*5\/5本（100%）\*\*/);
  assert.match(out,/タグ付き: \*\*2\/5本（40%）\*\*/);
  assert.match(out,/記録はほぼ完全/);
});

test("strongtrendLines strongest axis trend", () => {
  const rows=Array.from({length:8},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,
    overall:70,axes:{stance:i<4?70:85,vision:60}}));
  const out=__test.strongtrendLines(rows).join("\n");
  assert.match(out,/姿勢・膝: 70→\*\*85点\*\*（\+15\.0）/);
  assert.match(out,/強みがまだ伸びてる/);
});

test("prototype keys in history do not crash or miscount", () => {
  const rows=[...Array(5)].map(()=>({overall:70,technique:"__proto__",
    pro_label:"__proto__",pro_mode:"constructor",reliability:"constructor",
    genre:"__proto__",ts:"2026-12-01T03:00:00Z"}));
  assert.match(__test.prouseLines(rows).join("\n"),/__proto__: \*\*100%\*\*/);
  assert.match(__test.promixLines(rows).join("\n"),/不明: \*\*100%\*\*/);
  assert.match(__test.qualityLines(rows).join("\n"),/不明 5本/);
  assert.doesNotThrow(()=>__test.rangeLines(rows));
  assert.doesNotThrow(()=>__test.genremixLines(rows));
});

test("techtrendLines per-technique trend", () => {
  const rows=Array.from({length:12},(_,i)=>({ts:`2026-12-${String(i+1).padStart(2,"0")}T03:00:00Z`,
    technique:i%2?"crossover":"stickhandling",
    overall:i<6?60:80}));
  const out=__test.techtrendLines(rows).join("\n");
  assert.match(out,/スティックハンドリング: 60→\*\*80点\*\*（\+20\.0・6本）/);
  assert.match(out,/一番伸びてるのは/);
});

test("conftrendLines reliability share trend", () => {
  const rows=Array.from({length:10},(_,i)=>({ts:`2026-12-${String(i+1).padStart(2,"0")}T03:00:00Z`,
    overall:70,reliability:i<5?"high":"low"}));
  const out=__test.conftrendLines(rows).join("\n");
  assert.match(out,/信頼度「低」: 0% → \*\*100%\*\*/);
  assert.match(out,/低信頼度の割合が増えてる/);
});

test("topclipsLines highlight reel", () => {
  const rows=Array.from({length:6},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,
    technique:"wrist_shot",overall:60+i*5,
    message_url:"https://discord.com/channels/1/2/3"}));
  const out=__test.topclipsLines(rows).join("\n");
  assert.match(out,/1\. \*\*85点\*\* リストショット（2026-12-06） \[結果\]\(https:\/\/discord\.com/);
});

test("floortrendLines floor trend", () => {
  const rows=Array.from({length:12},(_,i)=>({ts:`2026-12-${String(i+1).padStart(2,"0")}T03:00:00Z`,
    overall:i<6?50+i:70+i}));
  const out=__test.floortrendLines(rows).join("\n");
  assert.match(out,/床（下位25%ライン）: 51 → \*\*77点\*\*（\+26）/);
  assert.match(out,/崩れなくなってる/);
});

test("safeMessageUrl rejects markdown-injecting history URLs", () => {
  assert.equal(__test.safeMessageUrl(
    "https://discord.com/channels/111/222/333"),
    "https://discord.com/channels/111/222/333");
  for (const bad of [
    "https://discord.com/channels/1/2/3) [click](https://evil.example",
    "https://evil.example/channels/1/2/3",
    "javascript:alert(1)", "https://discord.com/channels/1/2",
    42, null, undefined]) {
    assert.equal(__test.safeMessageUrl(bad), null);
  }
  const rows=Array.from({length:5},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,
    technique:"wrist_shot",overall:70,
    message_url:"https://x.example/) [click](https://evil.example"}));
  assert.doesNotMatch(__test.topclipsLines(rows).join("\n"),/evil\.example/);
});

test("lowclipsLines worst clips with reliability", () => {
  const rows=Array.from({length:6},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,
    technique:"crossover",overall:90-i*10,reliability:i>=3?"low":"high",
    message_url:"https://discord.com/channels/1/2/3"}));
  const out=__test.lowclipsLines(rows).join("\n");
  assert.match(out,/1\. \*\*40点\*\* クロスオーバー（2026-12-06・信頼度低）/);
  assert.match(out,/信頼度「低」/);
});

test("genretrendLines per-genre trend", () => {
  const rows=Array.from({length:12},(_,i)=>({ts:`2026-12-${String(i+1).padStart(2,"0")}T03:00:00Z`,
    genre:i%2?"skate":"handling",overall:i<6?60:80}));
  const out=__test.genretrendLines(rows).join("\n");
  assert.match(out,/ハンドリング: 60→\*\*80点\*\*（\+20\.0・6本）/);
  assert.match(out,/一番伸びてる|が一番伸びてる/);
});

test("recentbestLines recent vs all-time best", () => {
  const now=Date.parse("2026-12-26T03:00:00Z");
  const rows=[...Array(5)].map((_,i)=>({ts:`2026-12-${20+i}T03:00:00Z`,overall:70+i}));
  rows.push({ts:"2026-11-01T03:00:00Z",overall:95});
  const out=__test.recentbestLines(rows,now).join("\n");
  assert.match(out,/直近7日: \*\*74点\*\*（5本）/);
  assert.match(out,/全期間ベスト: \*\*95点\*\*/);
  assert.match(out,/ベストから離れてる/);
});

test("tagperfLines tagged vs untagged", () => {
  const rows=Array.from({length:10},(_,i)=>({overall:i<5?80:60,
    tags:i<5?["氷上"]:[]}));
  const out=__test.tagperfLines(rows).join("\n");
  assert.match(out,/タグ付き: \*\*80\.0点\*\*（5本）/);
  assert.match(out,/差: \*\*\+20\.0点\*\*/);
  assert.match(out,/因果ではない/);
});

test("prototype technique/genre labels fall back to raw key", () => {
  const rows=Array.from({length:6},(_,i)=>({ts:`2026-12-0${i+1}T03:00:00Z`,
    technique:"__proto__",genre:"constructor",overall:50+i}));
  const low=__test.lowclipsLines(rows).join("\n");
  assert.match(low,/__proto__/);
  assert.doesNotMatch(low,/\[object Object\]/);
  const top=__test.topclipsLines(rows).join("\n");
  assert.doesNotMatch(top,/\[object Object\]/);
});

test("handperfLines left vs right declared", () => {
  const rows=Array.from({length:8},(_,i)=>({overall:i<4?80:60,
    source:{hand:i<4?"left":"right"}}));
  const out=__test.handperfLines(rows).join("\n");
  assert.match(out,/左指定: \*\*80\.0点\*\*（4本）/);
  assert.match(out,/差（左−右）: \*\*\+20\.0点\*\*/);
});

test("mirrorperfLines mirrored vs normal", () => {
  const rows=Array.from({length:8},(_,i)=>({overall:i<4?50:70,
    source:{mirror:i<4}}));
  const out=__test.mirrorperfLines(rows).join("\n");
  assert.match(out,/L\/R反転: \*\*50\.0点\*\*（4本）/);
  assert.match(out,/選択の偏り/);
});

test("voltrendLines pace last 28 vs prior 28", () => {
  const now=Date.parse("2026-12-26T03:00:00Z");
  const rows=[...Array(8)].map((_,i)=>({ts:new Date(now-(i+1)*86400000).toISOString(),overall:70}));
  rows.push(...[...Array(2)].map((_,i)=>({ts:new Date(now-(35+i*7)*86400000).toISOString(),overall:70})));
  const out=__test.voltrendLines(rows,now).join("\n");
  assert.match(out,/直近28日: \*\*8本\*\*（週2\.0本ペース）/);
  assert.match(out,/ペースが上がってる/);
});

test("consisttrendLines IQR narrowing", () => {
  const rows=Array.from({length:16},(_,i)=>({ts:`2026-12-${String(i+1).padStart(2,"0")}T03:00:00Z`,
    overall:i<8?(i%2?90:50):(i%2?74:70)}));
  const out=__test.consisttrendLines(rows).join("\n");
  assert.match(out,/ばらつきが狭くなってる/);
});


test("history strings cannot inject markdown links", () => {
  const evil="[click](https://evil.example)";
  const tagged=[{overall:80,tags:[evil]}];
  const out=__test.tagLines(tagged).join("\n");
  assert.doesNotMatch(out,/(?<!\\)\[click\]\(https/);
  const pro=Array.from({length:5},()=>({overall:70,pro_label:evil,pro_mode:"custom"}));
  assert.doesNotMatch(__test.prouseLines(pro).join("\n"),/(?<!\\)\[click\]\(https/);
  // Technique carrying markdown is not a valid history row at all.
  assert.equal(__test.validEntries([{overall:80,technique:evil}]).length,0);
  assert.equal(__test.validEntries([{overall:80,technique:"wrist_shot"}]).length,1);
});

test("resolveTier defaults to standard, only pro is pro", () => {
  assert.equal(__test.resolveTier("pro"), "pro");
  assert.equal(__test.resolveTier("standard"), "standard");
  assert.equal(__test.resolveTier(undefined), "standard");
  assert.equal(__test.resolveTier("bogus"), "standard");
});

test("mirror re-analyze preserves tier from history source", async () => {
  const calls = mockFetch((url) => url.includes("history.json")
    ? { json: { entries: [{ id: "entry1", user_id: "tierowner",
        source: { video_url: "https://cdn.discordapp.com/attachments/1/2/v.mp4",
                  filename: "v.mp4", drill: "handling", tier: "pro" } }] } }
    : {});
  const c = ctx();
  await __test.handleComponent(ENV,
    interaction("result:mirror:entry1:stickhandling:80:tierowner",
                "tierowner"), c);
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("analyze.yml"));
  assert.ok(dispatch, "analyze.yml dispatched");
  assert.equal(JSON.parse(dispatch.opts.body).inputs.tier, "pro");
});

test("help mentions tier option", async () => {
  const resp = __test.handleHelp();
  const data = await body(resp);
  assert.match(data.data.embeds[0].description, /解析版/);
  assert.match(data.data.embeds[0].description, /上位版/);
  // button-first: no slash-command catalogue in help
  assert.doesNotMatch(data.data.embeds[0].description, /\/mystats|\/pb|\/quiz/);
});

// ---- Button-first UI: 91 former commands reachable without slash ----
// Fixed list of the pre-2026-12-27 registered commands (94 total).
const OLD_COMMANDS = ["analyze","iq","pb","leaderboard","pro","admin","help","mystats","quiz","compare","find","goal","drill","streak","report","checklist","badge","today","next","consistency","forecast","axis","plan","warmup","season","milestone","calendar","export","sessions","peak","volume","recovery","distribution","weekday","balance","momentum","hour","grade","records","improve","focus","tags","recent","synergy","gap","range","plateau","firstlast","variety","percentile","efficiency","heatmap","volatility","bestday","axisgap","depth","weekend","ceiling","peakwindow","rhythm","weaktrend","drought","sessionbest","techgap","quality","coverage","metrics","genremix","promix","shooting","handmix","tagrate","prouse","detecttrend","archive","strongtrend","techtrend","conftrend","topclips","floortrend","lowclips","genretrend","recentbest","tagperf","handperf","mirrorperf","voltrend","consisttrend","comeback","outlier","dormant","climb","voice","match"];

test("all 91 former commands are in the button/select/modal UI", () => {
  const inMenu = Object.values(__test.STATS_CATEGORIES)
    .flatMap(c => c.items.map(([n]) => n));
  assert.equal(inMenu.length, 89);
  assert.equal(new Set(inMenu).size, 89);
  for (const [key, cat] of Object.entries(__test.STATS_CATEGORIES))
    assert.ok(cat.items.length <= 25, `${key} select over 25 options`);
  const reachable = new Set([...inMenu, "iq", "match",
                             "analyze", "help", "admin"]);
  assert.deepEqual([...reachable].sort(), [...OLD_COMMANDS].sort());
  // every menu item has a handler; arg commands have a modal
  for (const name of inMenu)
    assert.equal(typeof __test.INSTANT_HANDLERS[name], "function", name);
});

test("records menu and category select run a record view", async () => {
  const calls = mockFetch((url) => url.includes("history.json")
    ? { json: { entries: [{ user_id: "owner1", technique: "wrist_shot",
        overall: 80, ts: "2026-12-24T00:00:00Z" }] } } : {});
  const menu = await body(await __test.handleComponent(ENV,
    interaction("panel:records"), ctx()));
  const catIds = menu.data.components[0].components.map(c => c.custom_id);
  assert.deepEqual(catIds, ["panel:stats:basic", "panel:stats:trend",
    "panel:stats:axis", "panel:stats:mix", "panel:stats:habit"]);
  const sel = await body(await __test.handleComponent(ENV,
    interaction("panel:stats:basic"), ctx()));
  assert.equal(sel.data.components[0].components[0].custom_id,
    "stats:run:basic");
  // no-arg item runs immediately (deferred ephemeral, then edit)
  const c = ctx();
  const inter = interaction("stats:run:basic", "owner1",
    { values: ["recent"] });
  inter.channel_id = "1585889371859722421"; // growth_log
  const resp = await __test.handleComponent(ENV, inter, c);
  assert.equal((await body(resp)).type, 5);
  await Promise.all(c.pending);
  const edit = calls.find(x => x.url.includes("/messages/@original"));
  assert.ok(edit, "result edited into ephemeral reply");
  // arg item opens a modal instead
  const modal = await body(await __test.handleComponent(ENV,
    interaction("stats:run:basic", "owner1", { values: ["find"] }), ctx()));
  assert.equal(modal.type, 9);
  assert.equal(modal.data.custom_id, "stats:modal:find");
  // unknown item refused
  const bad = await body(await __test.handleComponent(ENV,
    interaction("stats:run:basic", "owner1", { values: ["nope"] }), ctx()));
  assert.match(bad.data.content, /未対応/);
});

test("stats modal parses drill labels and numbers", () => {
  assert.deepEqual(__test.statsModalOpts("goal",
    { target: "90", drill: "クロス" }), { target: 90, drill: "crossover" });
  assert.deepEqual(__test.statsModalOpts("pb", { drill: "" }), {});
  assert.equal(__test.statsModalOpts("goal", { target: "abc" }), null);
  assert.equal(__test.statsModalOpts("pb", { drill: "謎" }), null);
  assert.deepEqual(__test.statsModalOpts("checklist",
    { genre: "シュート" }), { genre: "shooting" });
});

const modalInteraction = (custom_id, components, user = "owner1",
                          channel = "private-chan") => ({
  type: 5, application_id: "app", token: "tok", channel_id: channel,
  guild_id: "guild1", member: { user: { id: user } },
  data: { custom_id, components,
    resolved: { attachments: {
      v1: { url: "https://cdn.discordapp.com/attachments/1/2/v.mp4",
            filename: "v.mp4", content_type: "video/mp4", size: 1000,
            duration_secs: 10 },
      p1: { url: "https://cdn.discordapp.com/attachments/1/3/pro.mp4",
            filename: "pro.mp4", content_type: "video/mp4", size: 1000 },
    } } },
});
const label = (component) => ({ type: 18, label: "x", component });

test("analyze modal submit dispatches with prefs and attachments", async () => {
  const calls = mockFetch((url) => url.includes("/channels/private-chan")
    ? { text: JSON.stringify({ name: "private-owner1-0001", type: 0 }) }
    : {});
  __test.setPreference("modal-user", "tier", "pro");
  __test.setPreference("modal-user", "hand", "left");
  const c = ctx();
  const resp = await __test.handleModal(ENV, modalInteraction(
    "modal:analyze", [
      label({ type: 19, custom_id: "video", values: ["v1"] }),
      label({ type: 19, custom_id: "pro_video", values: [] }),
      label({ type: 4, custom_id: "tags", value: "試合前" }),
      label({ type: 4, custom_id: "start", value: "1" }),
      label({ type: 4, custom_id: "end", value: "9" }),
    ], "modal-user"), c);
  const data = await body(resp);
  assert.equal(data.type, 5);
  assert.equal(data.data.flags, 64); // ephemeral ack
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("analyze.yml"));
  assert.ok(dispatch, "analyze.yml dispatched");
  const inputs = JSON.parse(dispatch.opts.body).inputs;
  assert.equal(inputs.command, "analyze");
  assert.equal(inputs.video_url,
    "https://cdn.discordapp.com/attachments/1/2/v.mp4");
  assert.equal(inputs.tier, "pro");
  assert.equal(inputs.hand, "left");
  assert.equal(inputs.tags, "試合前");
  assert.equal(inputs.start, "1");
  assert.equal(inputs.end, "9");
});

test("analyze modal without video guides to fallback", async () => {
  mockFetch(() => ({}));
  const resp = await __test.handleModal(ENV, modalInteraction(
    "modal:analyze", [label({ type: 19, custom_id: "video", values: [] })],
    "modal-user2"), ctx());
  assert.match((await body(resp)).data.content, /動画が選ばれていません/);
});

test("iq modal submit dispatches; bad URL refused", async () => {
  const calls = mockFetch((url) => url.includes("/channels/")
    ? { json: { name: "match-iq", type: 0 } } : {});
  const c = ctx();
  const resp = await __test.handleModal(ENV, modalInteraction("modal:iq", [
    label({ type: 4, custom_id: "youtube_url",
            value: "https://www.youtube.com/watch?v=abc" }),
    label({ type: 4, custom_id: "start", value: "30" }),
    label({ type: 4, custom_id: "end", value: "" }),
  ], "iq-user", "1585889368088911916"), c);
  assert.equal((await body(resp)).type, 5);
  await Promise.all(c.pending);
  const dispatch = calls.find(x => x.url.includes("analyze.yml"));
  const inputs = JSON.parse(dispatch.opts.body).inputs;
  assert.equal(inputs.command, "iq");
  assert.equal(inputs.youtube_url, "https://www.youtube.com/watch?v=abc");
  assert.equal(inputs.start, "30");
  const bad = await __test.handleModal(ENV, modalInteraction("modal:iq", [
    label({ type: 4, custom_id: "youtube_url",
            value: "https://evil.example.com/x" }),
  ], "iq-user", "1585889368088911916"), ctx());
  assert.match((await body(bad)).data.content, /YouTube/);
});

test("analyze button opens modal only in private/thread", async () => {
  mockFetch((url) => url.includes("/channels/chan1")
    ? { text: JSON.stringify({ name: "general", type: 0 }) }
    : url.includes("/channels/private-chan2")
      ? { text: JSON.stringify({ name: "private-owner1-0001", type: 0 }) }
      : {});
  const guide = await body(await __test.handleComponent(ENV,
    interaction("panel:analyze"), ctx()));
  assert.match(guide.data.content, /自分専用チャンネル/);
  const inter = interaction("panel:analyze");
  inter.channel_id = "private-chan2";
  const modal = await body(await __test.handleComponent(ENV, inter, ctx()));
  assert.equal(modal.type, 9);
  assert.equal(modal.data.custom_id, "modal:analyze");
  const types = modal.data.components.map(r => r.component.type);
  assert.deepEqual(types, [19, 19, 4, 4, 4]);
});
