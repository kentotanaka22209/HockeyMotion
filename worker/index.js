// HockeyMotion Discord Interactions Endpoint (Cloudflare Worker).
//
// Discord slash command -> deferred response (type 5) immediately ->
// ctx.waitUntil() dispatches the GitHub Actions workflow `analyze.yml`,
// which runs the analysis and posts results back via the Discord REST API.
// No always-on server involved.
//
// Env:
//   DISCORD_PUBLIC_KEY  (var)    Developer Portal > General Information
//   GH_TOKEN            (secret) GitHub token with Actions write on the repo
//   GH_REPO             (var)    "owner/repo"
//   GH_WORKFLOW         (var)    workflow file name, default "analyze.yml"
//   GH_REF              (var)    branch to dispatch on, default "main"
//   DISCORD_TOKEN       (secret) Bot token for REST calls (buttons/admin)
//   PRIVATE_CATEGORY_ID (var)    category for private analysis channels
//   SHARE_CHANNEL_ID    (var)    channel for "share to everyone" posts
//   ADMIN_USER_ID       (var)    admin Discord user id (default below)

const INTERACTION_PING = 1;
const INTERACTION_COMMAND = 2;
const INTERACTION_COMPONENT = 3;
const INTERACTION_MODAL = 5;
const RESPONSE_PONG = 1;
const RESPONSE_MESSAGE = 4;
const RESPONSE_DEFERRED = 5;
const RESPONSE_DEFERRED_UPDATE = 6;
const RESPONSE_MODAL = 9;
const EPHEMERAL = 64;
const DEFAULT_ADMIN_ID = "963912153482543164";
const GENRE_LABELS = { skate: "スケート", handling: "ハンドリング",
  skate_handling: "スケート+ハンドリング", shooting: "シュート",
  passing: "パス", auto: "自動" };
const GENRE_TECHNIQUE = { skate: "forward_stride", handling: "stickhandling",
  skate_handling: "stickhandling", shooting: "wrist_shot", passing: "sweep_pass" };
const KNOWN_COMMANDS = new Set(["analyze", "iq", "match"]);
const INSTANT_COMMANDS = new Set(["pb", "pro"]);
const HISTORY_PATH = "bot/data/history.json";
const COLOR_BLUE = 0x38bdf8, COLOR_GREEN = 0x34d399, COLOR_AMBER = 0xf59e0b;
const TECH_LABELS = { forward_stride: "フォワードストライド", crossover: "クロスオーバー",
  stickhandling: "スティックハンドリング", wrist_shot: "リストショット",
  slap_shot: "スラップショット", sweep_pass: "スイープパス" };

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return bytes;
}

async function verifySignature(request, bodyText, publicKeyHex) {
  const signature = request.headers.get("x-signature-ed25519");
  const timestamp = request.headers.get("x-signature-timestamp");
  if (!signature || !timestamp || !publicKeyHex) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(publicKeyHex),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const message = new TextEncoder().encode(timestamp + bodyText);
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      hexToBytes(signature),
      message,
    );
  } catch {
    return false;
  }
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// Flatten interaction options into {name: value}; attachment options carry
// an attachment id, resolved via data.resolved.attachments.
function parseOptions(interaction) {
  const opts = {};
  for (const opt of interaction.data?.options ?? []) {
    opts[opt.name] = opt.value;
  }
  const attachments = interaction.data?.resolved?.attachments ?? {};
  let video = null;
  if (opts.video && attachments[opts.video]) {
    const a = attachments[opts.video];
    video = { url: a.url, filename: a.filename ?? "video.mp4",
      content_type: a.content_type ?? "", size: a.size ?? 0 };
  }
  return { opts, video };
}

async function dispatchWorkflow(env, interaction) {
  const { opts, video } = parseOptions(interaction);
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const workflow = env.GH_WORKFLOW || "analyze.yml";
  const inputs = {
    command: interaction.data.name,
    video_url: video?.url ?? "",
    filename: video?.filename ?? "",
    youtube_url: opts.youtube_url ?? "",
    drill: opts.drill ?? "",
    start: opts.start != null ? String(opts.start) : "",
    end: opts.end != null ? String(opts.end) : "",
    focus: opts.focus ?? "",
    channel_id: interaction.channel_id ?? "",
    guild_id: interaction.guild_id ?? "",
    application_id: interaction.application_id ?? "",
    interaction_token: interaction.token ?? "",
    user_id: userId(interaction),
  };
  const resp = await fetch(
    `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "hockeymotion-discord-worker",
        "content-type": "application/json",
      },
      body: JSON.stringify({ ref: env.GH_REF || "main", inputs }),
    },
  );
  if (!resp.ok) {
    // Tell the user in the deferred message instead of hanging forever.
    const detail = (await resp.text()).slice(0, 300);
    console.error(`workflow_dispatch failed: ${resp.status} ${detail}`);
    await fetch(
      `https://discord.com/api/v10/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: `解析ジョブの起動に失敗しました (GitHub API ${resp.status})。WorkerのGH_TOKEN設定を確認してください。`,
        }),
      },
    ).catch(() => {});
  }
}

async function fetchHistory(env) {
  try { return await fetchRepoJson(env, HISTORY_PATH); }
  catch { return fetchRepoJson(env, "bot/history.json"); } // legacy path
}
async function fetchRepoJson(env, path) {
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const resp = await fetch(
    `https://raw.githubusercontent.com/${repo}/${env.GH_REF || "main"}/${path}`,
    { headers: { authorization: `Bearer ${env.GH_TOKEN}`,
                 "user-agent": "hockeymotion-discord-worker" } });
  if (!resp.ok) throw new Error(`GitHub raw ${resp.status}`);
  return resp.json();
}

function embedReply(title, description, color = COLOR_BLUE) {
  return jsonResponse({ type: 4, data: { embeds: [{ title, description, color }] } });
}

function ephemeral(content, extra = {}) {
  return jsonResponse({ type: RESPONSE_MESSAGE,
    data: { content, flags: EPHEMERAL, ...extra } });
}
function deferredEphemeral() {
  return jsonResponse({ type: RESPONSE_DEFERRED, data: { flags: EPHEMERAL } });
}
function button(customId, label, style = 1) {
  return { type: 2, style, label, custom_id: customId };
}
function actionRow(...buttons) { return { type: 1, components: buttons }; }
function genreSelect() {
  return { type: 1, components: [{
    type: 3, custom_id: "panel:genre",
    placeholder: "ジャンルを選ぶ（解析精度UP）",
    options: [
      { label: "⛸️ スケート", value: "skate" },
      { label: "🏒 ハンドリング", value: "handling" },
      { label: "⛸️🏒 スケート+ハンドリング", value: "skate_handling" },
      { label: "🥅 シュート", value: "shooting" },
      { label: "🎯 パス", value: "passing" },
      { label: "🤖 自動判定", value: "auto" },
    ] }] };
}
function userId(interaction) {
  return interaction.member?.user?.id ?? interaction.user?.id ?? "";
}
function isAdmin(env, interaction) {
  return userId(interaction) === String(env.ADMIN_USER_ID || DEFAULT_ADMIN_ID);
}
async function editOriginal(interaction, data) {
  await fetch(`https://discord.com/api/v10/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`,
    { method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify(data) }).catch(() => {});
}
async function discordApi(env, method, path, body) {
  const token = String(env.DISCORD_TOKEN || "").replace(/^Bot\s+/i, "");
  const resp = await fetch(`https://discord.com/api/v10${path}`, {
    method,
    headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await resp.text();
  let data = null; try { data = JSON.parse(text); } catch {}
  if (!resp.ok) throw new Error(`Discord API ${resp.status}: ${text.slice(0, 200)}`);
  return data;
}
function needToken(env) {
  return env.DISCORD_TOKEN ? null : ephemeral(
    "⚙️ このボタンにはWorker Secret `DISCORD_TOKEN` の設定が必要です。" +
    "Cloudflareダッシュボード > Worker > Settings > Variables and secrets で" +
    "BotトークンをSecretとして追加してください。");
}
// Run async work after a deferred ephemeral ack, then edit the ack.
function deferredWork(ctx, interaction, work) {
  ctx.waitUntil((async () => {
    try { await editOriginal(interaction, await work()); }
    catch (e) { await editOriginal(interaction,
      { content: `❌ 失敗しました: ${String(e.message || e).slice(0, 300)}` }); }
  })());
  return deferredEphemeral();
}

// Per-user /analyze cooldown (best effort: in-memory, per isolate).
const analyzeCooldown = new Map();
const COOLDOWN_MS = 60_000;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
function checkAnalyzeGate(env, interaction) {
  const { video } = parseOptions(interaction);
  if (video) {
    if (video.content_type && !video.content_type.startsWith("video/")) {
      return ephemeral(`❌ 動画ファイルではありません（${video.content_type}）。` +
        "mp4/mov等の動画を添付してください。");
    }
    if (video.size > MAX_VIDEO_BYTES) {
      return ephemeral(`❌ 動画が大きすぎます（${(video.size/1048576).toFixed(1)}MB > 100MB）。` +
        "15秒程度に切り取るか圧縮してください。");
    }
  }
  if (interaction.data?.name === "analyze" && !isAdmin(env, interaction)) {
    const uid = userId(interaction);
    const last = analyzeCooldown.get(uid) ?? 0;
    const wait = Math.ceil((COOLDOWN_MS - (Date.now() - last)) / 1000);
    if (wait > 0) return ephemeral(
      `⏳ 解析は1分に1本までです。あと${wait}秒待ってください。`);
    analyzeCooldown.set(uid, Date.now());
    if (analyzeCooldown.size > 1000) { // prune stale entries
      for (const [k, v] of analyzeCooldown)
        if (Date.now() - v > COOLDOWN_MS) analyzeCooldown.delete(k);
    }
  }
  return null;
}
// Result buttons (DM/share): only the result owner or admin.
// custom_id: result:dm|share:<entryId>:<technique>:<score>[:<ownerId>]
// Legacy buttons without ownerId fall back to history entry user_id;
// if that is also unknown (pre-owner-tracking), allow.
async function checkResultOwner(env, interaction) {
  if (isAdmin(env, interaction)) return null;
  const parts = String(interaction.data.custom_id).split(":");
  const owner = parts[5];
  if (owner) {
    return owner === userId(interaction) ? null
      : ephemeral("この結果の所有者か管理者だけが使えます。");
  }
  try {
    const entries = (await fetchHistory(env)).entries ?? [];
    const entry = entries.find(e => e.id === parts[2]);
    if (entry?.user_id && entry.user_id !== userId(interaction)) {
      return ephemeral("この結果の所有者か管理者だけが使えます。");
    }
  } catch { /* history unreadable: allow legacy button */ }
  return null;
}

async function handlePb(env, interaction) {
  const { opts } = parseOptions(interaction);
  let entries = [];
  try {
    entries = (await fetchHistory(env)).entries ?? [];
  } catch { /* no history yet */ }
  const techs = opts.drill ? [opts.drill] : Object.keys(TECH_LABELS);
  const lines = [];
  for (const tech of techs) {
    const rows = entries.filter(e => e.technique === tech)
      .sort((a, b) => b.overall - a.overall).slice(0, 5);
    lines.push(`**${TECH_LABELS[tech] ?? tech}**`);
    if (!rows.length) { lines.push("記録なし"); continue; }
    rows.forEach((e, i) => {
      const date = (e.ts ?? "").slice(0, 10);
      const link = e.message_url ? ` [結果](${e.message_url})` : "";
      lines.push(`${i + 1}. ${e.overall}点 (${date})${link}`);
    });
  }
  return embedReply("🏆 自己ベスト TOP5", lines.join("\n"), COLOR_GREEN);
}

async function handlePro(env, interaction) {
  const { opts } = parseOptions(interaction);
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const ref = env.GH_REF || "main";
  let templates = [];
  try {
    templates = (await fetchRepoJson(env, "shared/pro_library/manifest.json")).templates ?? [];
  } catch {
    return embedReply("プロライブラリ取得失敗", "manifest.jsonを読めませんでした。", COLOR_AMBER);
  }
  const rows = opts.drill ? templates.filter(t => t.technique === opts.drill) : templates;
  const lines = rows.map(t => {
    const url = t.video_url ||
      `https://raw.githubusercontent.com/${repo}/${ref}/shared/pro_library/${t.video_file}`;
    const score = t.overall_score != null ? ` ${t.overall_score}点` : "";
    const genre = t.genre ? ` [${GENRE_LABELS[t.genre] ?? t.genre}]` : "";
    return `**${t.title}**${score}${genre} — ${t.subtitle ?? ""}\n[お手本動画](${url}) / ${t.attribution ?? ""} (id: ${t.id})`;
  });
  return embedReply("🎬 プロお手本ライブラリ", lines.join("\n\n") || "該当なし");
}

// ---- Button UI: private channels, DM/share, admin panel ----

async function createPrivateChannel(env, interaction) {
  const uid = userId(interaction);
  const username = (interaction.member?.user?.username ?? "user")
    .toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").slice(0, 20) || "user";
  const allow = String(1024 | 2048 | 32768 | 65536); // view/send/attach/history
  const channel = await discordApi(env, "POST",
    `/guilds/${interaction.guild_id}/channels`, {
      name: `private-${username}-${uid.slice(-4)}`,
      type: 0,
      parent_id: env.PRIVATE_CATEGORY_ID || undefined,
      topic: `owner:${uid} プライベート解析チャンネル`,
      permission_overwrites: [
        { id: interaction.guild_id, type: 0, deny: "1024" }, // @everyone
        { id: uid, type: 1, allow },
        { id: interaction.application_id, type: 1, allow: String(Number(allow) | 16) },
      ],
    });
  await discordApi(env, "POST", `/channels/${channel.id}/messages`, {
    content: `<@${uid}> ここはあなただけの解析チャンネルです。\n` +
      "`/analyze` に動画を添付すると、結果はこのチャンネルのスレッドに返ります。" +
      "ジャンル（スケート/ハンドリング等）を指定すると精度が上がります。\n" +
      "終わったら下のボタンで削除できます。",
    components: [genreSelect(),
      actionRow(button("private:delete", "🗑️ このチャンネルを削除", 4))],
  });
  return { content: `🔒 プライベートチャンネルを作りました: <#${channel.id}>` };
}

async function deletePrivateChannel(env, interaction) {
  const channel = await discordApi(env, "GET", `/channels/${interaction.channel_id}`);
  if (!String(channel.name || "").startsWith("private-")) {
    return { content: "このチャンネルはプライベート解析チャンネルではないため削除できません。" };
  }
  const owner = /owner:(\d+)/.exec(channel.topic || "")?.[1];
  if (userId(interaction) !== owner && !isAdmin(env, interaction)) {
    return { content: "チャンネルの所有者か管理者だけが削除できます。" };
  }
  await discordApi(env, "DELETE", `/channels/${interaction.channel_id}`);
  return { content: "🗑️ チャンネルを削除しました。" };
}

// Share/DM copies the actual result (embeds + files re-uploaded) via
// GitHub Actions (bot/share_job.py), instead of linking to the source
// thread — so deleting the private channel does not break the shared post.
async function dispatchCopy(env, interaction, mode, source = null) {
  if (mode === "share" && !env.SHARE_CHANNEL_ID) {
    return { content: "⚙️ Worker変数 `SHARE_CHANNEL_ID`（共有先チャンネルID）が未設定です。" };
  }
  const srcChannel = source?.channelId ?? interaction.channel_id;
  const srcMessage = source?.messageId ?? interaction.message?.id;
  if (!srcChannel || !srcMessage) {
    return { content: "元メッセージを特定できませんでした。" };
  }
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const inputs = {
    mode,
    source_channel_id: srcChannel,
    source_message_id: srcMessage,
    target_channel_id: mode === "share" ? String(env.SHARE_CHANNEL_ID) : "",
    user_id: userId(interaction),
    entry_ref: source?.entryRef ??
      String(interaction.data.custom_id).split(":").slice(2).join(":"),
    application_id: interaction.application_id ?? "",
    interaction_token: interaction.token ?? "",
  };
  const resp = await fetch(
    `https://api.github.com/repos/${repo}/actions/workflows/share.yml/dispatches`,
    { method: "POST",
      headers: { authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "hockeymotion-discord-worker",
        "content-type": "application/json" },
      body: JSON.stringify({ ref: env.GH_REF || "main", inputs }) });
  if (!resp.ok) {
    const detail = (await resp.text()).slice(0, 200);
    return { content: `❌ コピージョブの起動に失敗しました (GitHub API ${resp.status}) ${detail}` };
  }
  return { content: mode === "dm"
    ? "📩 DMへコピー送信中です（数十秒かかります）…"
    : `🌐 <#${env.SHARE_CHANNEL_ID}> へコピー共有中です（数十秒かかります）…` };
}

// Share needs one confirmation tap (ephemeral). The confirm button
// carries the ORIGINAL channel/message ids because the confirm message
// itself is ephemeral and not the result message.
// custom_id: result:share-ok:<channelId>:<messageId>:<entryId>:<ownerId>
function shareConfirm(env, interaction) {
  const parts = String(interaction.data.custom_id).split(":");
  const ref = parts.slice(2).join(":");
  const owner = parts[5] ?? userId(interaction);
  const okId = `result:share-ok:${interaction.channel_id}:` +
    `${interaction.message?.id}:${parts[2]}:${owner}`;
  if (okId.length > 100) { // fall back to immediate share
    return deferredWork(ctxRef.current, interaction,
      () => dispatchCopy(env, interaction, "share"));
  }
  return jsonResponse({ type: RESPONSE_MESSAGE, data: {
    flags: EPHEMERAL,
    content: `🌐 この結果を <#${env.SHARE_CHANNEL_ID || "?"}> に全体共有しますか？` +
      "（実体コピーなので、プライベートを消しても残ります）",
    components: [actionRow(
      button(okId, "🌐 共有する", 3),
      button("result:share-cancel", "やめる", 2))],
  }});
}
// ctx is threaded through handleComponent; shareConfirm needs it only
// for the >100-char fallback path.
const ctxRef = { current: null };

async function dispatchMirror(env, interaction) {
  const entryId = String(interaction.data.custom_id).split(":")[2];
  let entry = null;
  try {
    entry = ((await fetchHistory(env)).entries ?? [])
      .find(e => e.id === entryId) ?? null;
  } catch { /* handled below */ }
  const src = entry?.source;
  if (!src?.video_url) {
    return { content: "元動画の情報がありません（旧結果、またはURL期限切れ）。" +
      "`/analyze` で動画を再アップロードしてください。" };
  }
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const inputs = {
    command: "analyze",
    video_url: src.video_url,
    filename: src.filename ?? "video.mp4",
    youtube_url: "",
    drill: src.drill ?? "",
    start: src.start ?? "", end: src.end ?? "",
    focus: src.focus ?? "center",
    mirror: src.mirror ? "" : "true",  // toggle: mirror of mirror = original
    channel_id: interaction.channel_id ?? "",
    guild_id: interaction.guild_id ?? "",
    application_id: interaction.application_id ?? "",
    interaction_token: interaction.token ?? "",
    user_id: userId(interaction),
  };
  const resp = await fetch(
    `https://api.github.com/repos/${repo}/actions/workflows/` +
    `${env.GH_WORKFLOW || "analyze.yml"}/dispatches`,
    { method: "POST",
      headers: { authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "hockeymotion-discord-worker",
        "content-type": "application/json" },
      body: JSON.stringify({ ref: env.GH_REF || "main", inputs }) });
  if (!resp.ok) {
    const detail = (await resp.text()).slice(0, 200);
    return { content: `❌ 反転再解析の起動に失敗しました (GitHub API ${resp.status}) ${detail}` };
  }
  return { content: "🔁 L/R反転で再解析中です（利き手入替、数分かかります）…" };
}

// ---- Admin panel ----

function adminPanel() {
  return jsonResponse({ type: RESPONSE_MESSAGE, data: {
    flags: EPHEMERAL,
    embeds: [{ title: "🛠️ 管理者パネル", color: COLOR_AMBER,
      description: "プロ動画ライブラリと統計を管理します。" }],
    components: [
      actionRow(
        button("admin:list", "🎬 プロ動画一覧"),
        button("admin:add", "➕ プロ動画追加", 3),
        button("admin:edit", "✏️ プロ動画編集")),
      actionRow(
        button("admin:delete", "🗑️ プロ動画削除", 4),
        button("admin:stats", "📊 統計"))],
  }});
}
function modal(customId, title, fields) {
  return jsonResponse({ type: RESPONSE_MODAL, data: {
    custom_id: customId, title,
    components: fields.map(([id, label, style = 1, required = true]) =>
      actionRow({ type: 4, custom_id: id, label, style, required })),
  }});
}
function modalValues(interaction) {
  const out = {};
  for (const row of interaction.data?.components ?? [])
    for (const c of row.components ?? []) out[c.custom_id] = c.value ?? "";
  return out;
}
const MANIFEST_PATH = "shared/pro_library/manifest.json";
async function adminList(env) {
  const templates = (await fetchRepoJson(env, MANIFEST_PATH)).templates ?? [];
  const lines = templates.map(t =>
    `- id: \`${t.id}\` **${t.title}** [${GENRE_LABELS[t.genre] ?? t.technique}]` +
    (t.video_url ? " (外部URL)" : ""));
  return { embeds: [{ title: `🎬 プロ動画一覧 (${templates.length}件)`,
    description: lines.join("\n").slice(0, 4000) || "なし", color: COLOR_BLUE }] };
}
async function adminStats(env) {
  const entries = (await fetchHistory(env)).entries ?? [];
  const byTech = {};
  for (const e of entries) (byTech[e.technique] ??= []).push(e.overall);
  const lines = [`総解析数: **${entries.length}件**`];
  for (const [tech, scores] of Object.entries(byTech)) {
    const avg = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
    lines.push(`- ${TECH_LABELS[tech] ?? tech}: ${scores.length}件 / 平均${avg}点 / 最高${Math.max(...scores)}点`);
  }
  return { embeds: [{ title: "📊 統計", description: lines.join("\n"), color: COLOR_GREEN }] };
}
// Add/edit/delete run on GitHub Actions (admin.yml + bot/admin_job.py),
// which commits manifest.json with the workflow GITHUB_TOKEN. The old
// path updated the manifest via the Contents API with GH_TOKEN, but that
// PAT only has Actions permissions, so it always failed with 403.
async function dispatchAdmin(env, interaction, action) {
  const v = modalValues(interaction);
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const inputs = {
    action,
    pro_id: (v.id ?? "").trim() ||
      (action === "add" ? "pro_custom_" + Date.now().toString(36) : ""),
    title: v.title ?? "", url: v.url ?? "", genre: v.genre ?? "",
    description: v.description ?? "",
    application_id: interaction.application_id ?? "",
    interaction_token: interaction.token ?? "",
  };
  const resp = await fetch(
    `https://api.github.com/repos/${repo}/actions/workflows/admin.yml/dispatches`,
    { method: "POST",
      headers: { authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "hockeymotion-discord-worker",
        "content-type": "application/json" },
      body: JSON.stringify({ ref: env.GH_REF || "main", inputs }) });
  if (!resp.ok) {
    const detail = (await resp.text()).slice(0, 200);
    return { content: `❌ 管理者ジョブの起動に失敗しました (GitHub API ${resp.status}) ${detail}` };
  }
  const label = { add: "追加", edit: "編集", delete: "削除" }[action];
  return { content: `🛠️ プロ動画の${label}を実行中です（数十秒かかります）…` };
}

function handleComponent(env, interaction, ctx) {
  ctxRef.current = ctx;
  const id = String(interaction.data?.custom_id ?? "");
  if (id === "panel:genre") {
    const genre = interaction.data?.values?.[0] ?? "auto";
    return ephemeral(
      `ジャンル「${GENRE_LABELS[genre] ?? genre}」を選びました。\n` +
      `このチャンネルで \`/analyze\` に動画を添付し、drill に ` +
      `**${genre}** を指定してください（選択はコマンド側で確定します）。`);
  }
  if (id === "result:share-cancel") {
    return jsonResponse({ type: 7, data: {
      content: "共有をやめました。", components: [] } });
  }
  if (id.startsWith("result:share-ok:")) {
    const [, , channelId, messageId, entryId, owner] = id.split(":");
    if (!isAdmin(env, interaction) && owner &&
        owner !== userId(interaction)) {
      return ephemeral("この結果の所有者か管理者だけが使えます。");
    }
    return deferredWork(ctx, interaction, () => dispatchCopy(
      env, interaction, "share",
      { channelId, messageId, entryRef: entryId }));
  }
  if (id.startsWith("result:mirror:")) {
    return (async () => await checkResultOwner(env, interaction) ??
      deferredWork(ctx, interaction,
        () => dispatchMirror(env, interaction)))();
  }
  if (id === "panel:private") {
    return needToken(env) ?? deferredWork(ctx, interaction,
      () => createPrivateChannel(env, interaction));
  }
  if (id === "private:delete") {
    return needToken(env) ?? deferredWork(ctx, interaction,
      () => deletePrivateChannel(env, interaction));
  }
  if (id.startsWith("result:dm:") || id.startsWith("result:share:")) {
    const mode = id.startsWith("result:dm:") ? "dm" : "share";
    return (async () => {
      const denied = await checkResultOwner(env, interaction);
      if (denied) return denied;
      // Share gets one confirmation tap; DM is private, run directly.
      if (mode === "share") return shareConfirm(env, interaction);
      return deferredWork(ctx, interaction,
        () => dispatchCopy(env, interaction, mode));
    })();
  }
  if (id.startsWith("admin:")) {
    if (!isAdmin(env, interaction)) return ephemeral("管理者だけが使えます。");
    if (id === "admin:list") return deferredWork(ctx, interaction, () => adminList(env));
    if (id === "admin:stats") return deferredWork(ctx, interaction, () => adminStats(env));
    if (id === "admin:add") return modal("admin:add:modal", "プロ動画追加", [
      ["title", "タイトル"], ["url", "動画URL"],
      ["genre", "ジャンル (skate/handling/skate_handling/shooting/passing)"],
      ["description", "説明", 2, false]]);
    if (id === "admin:edit") return modal("admin:edit:modal", "プロ動画編集（空欄は現状維持）", [
      ["id", "編集するプロ動画のid（一覧で確認）"],
      ["title", "タイトル（空欄=現状維持）", 1, false],
      ["url", "動画URL（空欄=現状維持）", 1, false],
      ["genre", "ジャンル skate/handling等（空欄=現状維持）", 1, false],
      ["description", "説明（空欄=現状維持）", 2, false]]);
    if (id === "admin:delete") return modal("admin:delete:modal", "プロ動画削除",
      [["id", "削除するプロ動画のid"]]);
  }
  return ephemeral("未対応のボタンです。");
}

function handleModal(env, interaction, ctx) {
  const id = String(interaction.data?.custom_id ?? "");
  if (!isAdmin(env, interaction)) return ephemeral("管理者だけが使えます。");
  const action = { "admin:add:modal": "add", "admin:edit:modal": "edit",
                   "admin:delete:modal": "delete" }[id];
  if (action)
    return deferredWork(ctx, interaction,
      () => dispatchAdmin(env, interaction, action));
  return ephemeral("未対応のフォームです。");
}


export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return new Response("HockeyMotion interactions endpoint: OK\n", {
        headers: { "content-type": "text/plain" },
      });
    }
    if (request.method !== "POST" || url.pathname !== "/interactions") {
      return new Response("not found", { status: 404 });
    }
    const bodyText = await request.text();
    const valid = await verifySignature(request, bodyText, env.DISCORD_PUBLIC_KEY);
    if (!valid) {
      return new Response("invalid request signature", { status: 401 });
    }
    let interaction;
    try {
      interaction = JSON.parse(bodyText);
    } catch {
      return new Response("bad json", { status: 400 });
    }
    if (interaction.type === INTERACTION_PING) {
      return jsonResponse({ type: RESPONSE_PONG });
    }
    if (interaction.type === INTERACTION_COMMAND &&
        INSTANT_COMMANDS.has(interaction.data?.name)) {
      return interaction.data.name === "pb"
        ? handlePb(env, interaction) : handlePro(env, interaction);
    }
    if (interaction.type === INTERACTION_COMPONENT) {
      return handleComponent(env, interaction, ctx);
    }
    if (interaction.type === INTERACTION_MODAL) {
      return handleModal(env, interaction, ctx);
    }
    if (interaction.type === INTERACTION_COMMAND &&
        interaction.data?.name === "admin") {
      return isAdmin(env, interaction) ? adminPanel()
        : ephemeral("管理者だけが使えます。");
    }
    if (interaction.type === INTERACTION_COMMAND &&
        KNOWN_COMMANDS.has(interaction.data?.name)) {
      if (interaction.data.name === "analyze" ||
          interaction.data.name === "match") {
        const gate = checkAnalyzeGate(env, interaction);
        if (gate) return gate;
      }
      // Ack within Discord's 3s window; analysis runs on GitHub Actions.
      ctx.waitUntil(dispatchWorkflow(env, interaction));
      return jsonResponse({ type: RESPONSE_DEFERRED });
    }
    return jsonResponse({
      type: 4,
      data: { content: "未対応のコマンドです。", flags: 64 },
    });
  },
};

export const __test = { handleComponent, handleModal, checkResultOwner,
  dispatchCopy, dispatchMirror, shareConfirm, genreSelect, verifySignature };
