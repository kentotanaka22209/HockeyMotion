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
        source: { video_url: "https://cdn/v.mp4", filename: "v.mp4",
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
  assert.equal(inputs.video_url, "https://cdn/v.mp4");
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

test("genre select replies with drill guidance", async () => {
  mockFetch(() => ({}));
  const resp = await __test.handleComponent(ENV,
    interaction("panel:genre", "owner1", { values: ["skate_handling"] }),
    ctx());
  const data = await body(resp);
  assert.match(data.data.content, /スケート\+ハンドリング/);
  assert.match(data.data.content, /skate_handling/);
});

test("signed PING passes, bad signature is 401", async () => {
  const kp = await crypto.subtle.generateKey(
    { name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", kp.publicKey));
  const pubHex = [...raw].map(b => b.toString(16).padStart(2, "0")).join("");
  const ts = "1700000000";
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
