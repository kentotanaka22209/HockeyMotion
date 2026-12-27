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
//   VERIFIED_ROLE_ID    (var)    role granted by the verify panel button
//                                (panel:verify); unset = button explains
//                                that setup is missing. Bot needs the
//                                Manage Roles permission and its role must
//                                sit above the verified role.
//   MAINTENANCE_MESSAGE (var)    if set, new analyses are refused with
//                                this message (admin exempt); unset/empty
//                                = normal operation. See wrangler.toml.
//   FORM_INBOX_CHANNEL_ID / MATCH_IQ_CHANNEL_ID / GROWTH_LOG_CHANNEL_ID /
//   ADMIN_PANEL_CHANNEL_ID / HOME_CHANNEL_ID (vars, defaults below)
//                                channel-role map for command routing
//   CHANNEL_GENRE_MAP   (var)    optional JSON {"<channelId>":"skate"}
//                                default genre per channel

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
const GENRE_LABELS = Object.assign(Object.create(null), { skate: "スケート", handling: "ハンドリング",
  skate_handling: "スケート+ハンドリング", shooting: "シュート",
  passing: "パス", auto: "自動" });
const GENRE_TECHNIQUE = { skate: "forward_stride", handling: "stickhandling",
  skate_handling: "stickhandling", shooting: "wrist_shot", passing: "sweep_pass" };
// Genre -> candidate techniques (mirrors bot/pipeline.py GENRES).
const GENRE_TECHNIQUES = { skate: ["forward_stride", "crossover"],
  handling: ["stickhandling"],
  skate_handling: ["stickhandling", "crossover", "forward_stride"],
  shooting: ["wrist_shot", "slap_shot"], passing: ["sweep_pass"] };
const KNOWN_COMMANDS = new Set(["analyze", "iq", "match"]);
const INSTANT_COMMANDS = new Set(["pb", "pro", "help", "mystats", "quiz", "leaderboard", "compare", "find", "voice", "goal", "drill", "streak", "report", "checklist", "badge", "today", "next", "consistency", "forecast", "axis", "plan", "warmup", "season", "milestone", "calendar", "export", "sessions", "peak", "volume", "recovery", "distribution", "weekday", "balance", "momentum", "hour", "focus", "grade", "records", "improve", "tags", "recent", "climb", "dormant", "synergy", "gap", "outlier", "range", "comeback", "plateau", "firstlast", "variety", "percentile", "efficiency", "heatmap", "volatility", "bestday", "axisgap", "depth", "weekend", "ceiling", "peakwindow", "rhythm", "weaktrend", "drought", "sessionbest", "techgap", "quality", "coverage", "metrics", "genremix", "promix", "shooting", "handmix", "tagrate", "prouse", "detecttrend", "archive", "strongtrend", "techtrend", "conftrend", "topclips", "floortrend", "lowclips", "genretrend", "recentbest", "tagperf", "handperf", "mirrorperf", "voltrend", "consisttrend"]);
// Button/select/modal UI menu: the 91 former slash commands that are
// no longer registered (only /analyze, /help, /admin remain).
// Mirrors bot/register_commands.py UI_MENU (tests cross-check);
// iq/match are panel buttons, the rest live in these categories.
const STATS_CATEGORIES = {
  basic: { label: "📊 基本", items: [
    ["mystats", "自分の成績・推移"],
    ["pb", "自己ベストTOP5"],
    ["leaderboard", "全員のベストTOP5"],
    ["compare", "直近2本を比較"],
    ["find", "過去解析を検索"],
    ["goal", "目標までの差"],
    ["drill", "今日の練習メニュー"],
    ["streak", "継続・連続日数"],
    ["report", "7/28日レポート"],
    ["today", "今日やること"],
    ["next", "次に撮る1本"],
    ["badge", "実績バッジ"],
    ["recent", "直近10本"],
    ["topclips", "高得点クリップTOP5"],
    ["lowclips", "低得点クリップTOP5"],
    ["quiz", "戦術IQクイズ"],
  ] },
  trend: { label: "📈 推移", items: [
    ["forecast", "スコア予測"],
    ["consistency", "スコア安定度"],
    ["improve", "改善率"],
    ["firstlast", "初回→直近の伸び"],
    ["climb", "ベスト更新履歴"],
    ["plateau", "停滞判定"],
    ["momentum", "直近の勢い"],
    ["volatility", "振れ幅と床"],
    ["ceiling", "天井と普段の差"],
    ["peakwindow", "ピーク期"],
    ["weaktrend", "弱点軸の推移"],
    ["strongtrend", "強み軸の推移"],
    ["techtrend", "種目別の推移"],
    ["genretrend", "ジャンル別の推移"],
    ["floortrend", "床の推移"],
    ["conftrend", "信頼度の推移"],
    ["detecttrend", "検出率の推移"],
    ["voltrend", "撮影ペースの推移"],
    ["consisttrend", "ばらつきの推移"],
    ["recentbest", "直近ベスト"],
    ["sessionbest", "日別ベストの推移"],
  ] },
  axis: { label: "🎯 弱点・軸", items: [
    ["axis", "5軸プロフィール"],
    ["focus", "弱点軸の頻度"],
    ["axisgap", "軸ギャップ推移"],
    ["coverage", "軸カバー率"],
    ["records", "軸別自己記録"],
    ["grade", "グレード分布"],
    ["synergy", "軸の連動"],
    ["quality", "撮影品質"],
    ["metrics", "生指標の推移"],
    ["shooting", "シュート指標"],
    ["checklist", "撮影チェックリスト"],
    ["warmup", "撮影前ウォームアップ"],
    ["plan", "7日間練習プラン"],
    ["pro", "プロお手本リスト"],
  ] },
  mix: { label: "⚖️ 比較・内訳", items: [
    ["balance", "種目バランス"],
    ["variety", "種目の多様性"],
    ["percentile", "自分の位置・百分位"],
    ["efficiency", "伸びの効率"],
    ["techgap", "種目間ギャップ"],
    ["genremix", "ジャンル配分"],
    ["promix", "比較対象の配分"],
    ["handmix", "利き手・反転内訳"],
    ["tagrate", "タグ付け率"],
    ["prouse", "比較したプロ内訳"],
    ["archive", "アーカイブ完全度"],
    ["tags", "タグ別集計"],
    ["tagperf", "タグ有無の点差"],
    ["handperf", "利き手別の点差"],
    ["mirrorperf", "反転有無の点差"],
    ["distribution", "スコア分布"],
    ["range", "種目別スコア範囲"],
  ] },
  habit: { label: "🗓️ 習慣・その他", items: [
    ["season", "月別サマリー"],
    ["milestone", "次のマイルストーン"],
    ["calendar", "28日活動カレンダー"],
    ["export", "直近30本CSV"],
    ["sessions", "日別セッション"],
    ["peak", "ピーク記録"],
    ["volume", "練習量"],
    ["recovery", "休み方の目安"],
    ["weekday", "曜日別"],
    ["hour", "時間帯別"],
    ["heatmap", "撮影ヒートマップ"],
    ["depth", "セッション位置別"],
    ["weekend", "平日vs週末"],
    ["rhythm", "撮影リズム"],
    ["drought", "ベスト更新からの日数"],
    ["gap", "撮影間隔"],
    ["outlier", "外れ値クリップ"],
    ["comeback", "ブランク明け"],
    ["dormant", "撮っていない種目"],
    ["bestday", "ベストデー"],
    ["voice", "音声メモガイド"],
  ] },
};
const STATS_ARG_COMMANDS = new Set(["pb", "leaderboard", "compare",
  "find", "goal", "drill", "consistency", "forecast", "checklist",
  "warmup", "pro"]);
const HISTORY_PATH = "bot/data/history.json";
const COLOR_BLUE = 0x38bdf8, COLOR_GREEN = 0x34d399, COLOR_AMBER = 0xf59e0b;
const TECH_LABELS = Object.assign(Object.create(null), { forward_stride: "フォワードストライド", crossover: "クロスオーバー",
  stickhandling: "スティックハンドリング", wrist_shot: "リストショット",
  slap_shot: "スラップショット", sweep_pass: "スイープパス" });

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
  if (!/^[0-9a-fA-F]{128}$/.test(signature) ||
      !/^[0-9a-fA-F]{64}$/.test(publicKeyHex)) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) ||
      Math.abs(Date.now() / 1000 - ts) > 300) return false; // replay guard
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

// Every outbound fetch gets a hard timeout so a hung GitHub/Discord
// call cannot leave the deferred "考え中…" message spinning forever.
async function fetchWithTimeout(url, opts = {}, ms = 10000) {
  return fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
}

function logEvent(event, fields = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(),
    service: "hockeymotion-worker", event, ...fields }));
}

// Flatten interaction options into {name: value}; attachment options carry
// an attachment id, resolved via data.resolved.attachments.
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
function parseOptions(interaction) {
  const opts = {};
  for (const opt of interaction.data?.options ?? []) {
    if (typeof opt?.name !== "string" || UNSAFE_KEYS.has(opt.name)) continue;
    opts[opt.name] = opt.value;
  }
  const attachments = interaction.data?.resolved?.attachments ?? {};
  const attachment = (id) => {
    const a = id && attachments[id];
    return a ? { url: a.url, filename: a.filename ?? "video.mp4",
      content_type: a.content_type ?? "", size: a.size ?? 0,
      duration_secs: a.duration_secs ?? null } : null;
  };
  return { opts, video: attachment(opts.video),
           proVideo: attachment(opts.pro_video) };
}

// Comparison-target (pro) selection from /analyze options. Explicit
// pro_mode wins; otherwise an attached pro_video means custom and a
// chosen pro_template means template; default is auto (technique
// default template, the previous behavior).
function resolveProSelection(opts, proVideo) {
  const mode = opts.pro_mode ||
    (proVideo ? "custom" : opts.pro_template ? "template" : "auto");
  return { mode, template: opts.pro_template ?? "" };
}

// Analysis tier: "standard" (default, MediaPipe on Actions) or "pro"
// （上位版: RTMPose on a Colab GPU, slower). Anything else = standard,
// so legacy history sources without a tier re-analyze as standard.
function resolveTier(value) {
  return value === "pro" ? "pro" : "standard";
}

async function dispatchWorkflow(env, interaction, overrides = {}) {
  const { opts, video, proVideo } = parseOptions(interaction);
  const pro = resolveProSelection(opts, proVideo);
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const workflow = env.GH_WORKFLOW || "analyze.yml";
  const inputs = {
    command: interaction.data.name,
    video_url: video?.url ?? "",
    filename: video?.filename ?? "",
    youtube_url: opts.youtube_url ?? "",
    drill: overrides.drill ?? opts.drill ?? "",
    pro_mode: pro.mode,
    pro_template: pro.template,
    pro_video_url: proVideo?.url ?? "",
    pro_filename: proVideo?.filename ?? "",
    start: opts.start != null ? String(opts.start) : "",
    end: opts.end != null ? String(opts.end) : "",
    focus: opts.focus ?? "",
    hand: opts.hand ?? "",
    tier: interaction.data.name === "analyze"
      ? resolveTier(overrides.tier ?? opts.tier) : "standard",
    tags: String(opts.tags ?? "").slice(0, 120),
    channel_id: interaction.channel_id ?? "",
    guild_id: interaction.guild_id ?? "",
    application_id: interaction.application_id ?? "",
    interaction_token: interaction.token ?? "",
    user_id: userId(interaction),
  };
  let resp;
  try {
    resp = await fetchWithTimeout(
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
  } catch (e) {
    logEvent("workflow_dispatch_error", { error: String(e).slice(0, 200) });
    await editOriginal(interaction, {
      content: "❌ 解析ジョブの起動に失敗しました（通信エラー）。" +
        "少し待って再試行してください。" });
    return false;
  }
  if (!resp.ok) {
    // Tell the user in the deferred message instead of hanging forever.
    const detail = (await resp.text()).slice(0, 300);
    logEvent("workflow_dispatch_failed", { status: resp.status, detail });
    await fetchWithTimeout(
      `https://discord.com/api/v10/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: `解析ジョブの起動に失敗しました (GitHub API ${resp.status}): ${detail.slice(0, 200)}`,
        }),
      },
    ).catch(() => {});
    return false;
  }
  return true;
}

async function fetchHistory(env) {
  let data;
  try { data = await fetchRepoJson(env, HISTORY_PATH); }
  catch { data = await fetchRepoJson(env, "bot/history.json"); } // legacy
  // Bound memory/CPU as history grows: instant commands only ever
  // need recent rows (PB uses best-of, kept via the cap being large).
  if (data && Array.isArray(data.entries) && data.entries.length > 5000)
    data = { ...data, entries: data.entries.slice(-5000) };
  return data;
}
// Spread maxOf(arr) stack-overflows on very long arrays.
function maxOf(values) {
  let m = -Infinity;
  for (const v of values) if (v > m) m = v;
  return m;
}
function minOf(values) {
  let m = Infinity;
  for (const v of values) if (v < m) m = v;
  return m;
}
async function fetchRepoJson(env, path) {
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const resp = await fetchWithTimeout(
    `https://raw.githubusercontent.com/${repo}/${env.GH_REF || "main"}/${path}`,
    { headers: { authorization: `Bearer ${env.GH_TOKEN}`,
                 "user-agent": "hockeymotion-discord-worker" } });
  if (!resp.ok) throw new Error(`GitHub raw ${resp.status}`);
  return resp.json();
}

// History rows are user-influenced JSON: keep only rows with a finite
// score so sorts/averages never produce NaN or crash on null rows.
function validEntries(entries) {
  // Cap scan size so a bloated/corrupt history file cannot stall
  // instant commands; newest entries are at the end.
  const rows = Array.isArray(entries) ? entries.slice(-5000) : [];
  return rows.filter(e => e && typeof e === "object" &&
    Number.isFinite(e.overall) && e.overall >= 0 && e.overall <= 100 &&
    (e.technique == null || (typeof e.technique === "string" &&
      /^[a-z0-9_-]{1,40}$/.test(e.technique))));
}
const NO_MENTIONS = { parse: [] };
// History is hand-editable JSON; a message_url containing ")" or
// spaces could break out of the [結果](url) markdown and inject an
// arbitrary link into embeds. Only real Discord channel message
// URLs are ever linked.
function safeMessageUrl(url) {
  return typeof url === "string" &&
    /^https:\/\/(?:canary\.|ptb\.)?discord\.com\/channels\/[0-9]+\/[0-9]+\/[0-9]+$/.test(url)
    ? url : null;
}
// History strings (tags, pro labels) are user-influenced; escape
// markdown so a tag like "[x](https://evil)" cannot inject a link
// or formatting into embeds. Mentions are already disabled.
function mdText(v) {
  return String(v ?? "").replace(/([\\`*~|\[\]()<>])/g, "\\$1");
}
function embedReply(title, description, color = COLOR_BLUE, ephemeralFlag = false) {
  // Discord caps embed description at 4096 / title at 256; truncate
  // instead of failing the whole reply (long /pro lists etc).
  description = String(description ?? "");
  if (description.length > 4000)
    description = description.slice(0, 3990) + "\n…（省略）";
  return jsonResponse({ type: 4, data: {
    embeds: [{ title: String(title).slice(0, 256), description, color }],
    allowed_mentions: NO_MENTIONS,
    ...(ephemeralFlag ? { flags: EPHEMERAL } : {}) } });
}

function ephemeral(content, extra = {}) {
  return jsonResponse({ type: RESPONSE_MESSAGE,
    data: { content, flags: EPHEMERAL, allowed_mentions: NO_MENTIONS, ...extra } });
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
    placeholder: "① ジャンルを選ぶ（任意・わからなければ自動判定）",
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
  await fetchWithTimeout(`https://discord.com/api/v10/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`,
    { method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify(data) }).catch(() => {});
}
async function discordApi(env, method, path, body) {
  if (method === "POST" && /\/messages$/.test(path) && body &&
      !("allowed_mentions" in body))
    body = { ...body, allowed_mentions: NO_MENTIONS };
  const token = String(env.DISCORD_TOKEN || "").replace(/^Bot\s+/i, "");
  const resp = await fetchWithTimeout(`https://discord.com/api/v10${path}`, {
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

// Genre preference from the panel select (best effort: in-memory per
// isolate, 15 min). Selecting a genre used to only print guidance and
// the user still had to repeat it as /analyze drill; now the choice is
// kept and auto-applied when drill is omitted (explicit drill wins,
// then this cache, then the channel default, then auto-classify).
const GENRE_CACHE_MS = 15 * 60_000;
const genreCache = new Map(); // userId -> {genre, expires}
function setGenrePreference(uid, genre, now = Date.now()) {
  genreCache.set(uid, { genre, expires: now + GENRE_CACHE_MS });
  if (genreCache.size > 1000) {
    for (const [k, v] of genreCache)
      if (v.expires <= now) genreCache.delete(k);
  }
}
function channelGenreDefault(env, channelId) {
  try {
    const map = JSON.parse(env.CHANNEL_GENRE_MAP || "{}");
    const genre = map[String(channelId)];
    return GENRE_LABELS[genre] ? genre : null;
  } catch { return null; }
}
function resolveDrill(env, interaction, now = Date.now()) {
  const { opts } = parseOptions(interaction);
  if (opts.drill) return { drill: opts.drill, source: "option" };
  const uid = userId(interaction);
  const cached = genreCache.get(uid);
  if (cached && cached.expires > now) {
    genreCache.delete(uid); // one-shot: consumed by this /analyze
    return { drill: cached.genre, source: "panel" };
  }
  if (cached) genreCache.delete(uid);
  const channelDefault = channelGenreDefault(env, interaction.channel_id);
  if (channelDefault) return { drill: channelDefault, source: "channel" };
  return { drill: "", source: "auto" };
}


// Analyze option preferences from the ⚙️ options selects (same 15-min
// best-effort cache idea as genre): tier / pro_mode / pro_template /
// hand / focus chosen once apply to the next modal /analyze submissions.
const prefCache = new Map(); // userId -> {values:{}, expires}
function setPreference(uid, key, value, now = Date.now()) {
  const cur = prefCache.get(uid);
  const values = cur && cur.expires > now ? cur.values : {};
  values[key] = value;
  prefCache.set(uid, { values, expires: now + GENRE_CACHE_MS });
  if (prefCache.size > 1000)
    for (const [k, v] of prefCache) if (v.expires <= now) prefCache.delete(k);
}
function getPreferences(uid, now = Date.now()) {
  const cur = prefCache.get(uid);
  return cur && cur.expires > now ? cur.values : {};
}
// Fill omitted /analyze options from the preference cache (explicit
// options always win). Mutates interaction.data.options in place.
function applyPreferences(interaction) {
  if (interaction.data?.name !== "analyze") return;
  const prefs = getPreferences(userId(interaction));
  const opts = interaction.data.options ??= [];
  const have = new Set(opts.map(o => o.name));
  for (const key of ["tier", "pro_mode", "pro_template", "hand", "focus"])
    if (prefs[key] && !have.has(key)) opts.push({ name: key, value: prefs[key] });
}

// Channel roles: each command belongs somewhere, so channels mean
// something. form-inbox / home are reception panels only (button to
// create a private channel); /analyze runs only in a private channel
// or a thread so results never spam shared channels. Known channels
// are checked by id; unknown channels are looked up once via the
// Discord API (private channels / threads pass, anything else is
// guided). Lookup failure / no token fails open so a config mistake
// never locks everyone out. Admin is exempt.
const DEFAULT_CHANNEL_IDS = {
  form_inbox: "1585889365706547200",   // 🎯-form-inbox
  match_iq: "1585889368088911916",     // 🧠-match-iq
  growth_log: "1585889371859722421",   // 📈-growth-log
  admin_panel: "1585976720077361173",  // 🛠️-admin-panel
  home: "1585967197094805616",         // 📌-はじめに (panel lives here)
};
const CHANNEL_ENV_KEYS = {
  form_inbox: "FORM_INBOX_CHANNEL_ID", match_iq: "MATCH_IQ_CHANNEL_ID",
  growth_log: "GROWTH_LOG_CHANNEL_ID",
  admin_panel: "ADMIN_PANEL_CHANNEL_ID", home: "HOME_CHANNEL_ID",
};
const CHANNEL_LABELS = { form_inbox: "🎯-form-inbox", match_iq: "🧠-match-iq",
  growth_log: "📈-growth-log", admin_panel: "🛠️-admin-panel",
  home: "📌-はじめに", private: "🔒プライベート解析",
  thread: "スレッド" };
const COMMAND_CHANNELS = {
  // form-inbox / home are reception panels only: running /analyze
  // there would spam the shared channel with results, so analysis
  // runs only in a private channel or a thread.
  analyze: ["private", "thread"],
  iq: ["match_iq", "private", "thread"],
  match: ["match_iq", "private", "thread"],
  pb: ["growth_log", "home", "private", "thread"],
  leaderboard: ["growth_log", "home", "private", "thread"],
  mystats: ["growth_log", "home", "private", "thread"],
  compare: ["growth_log", "home", "private", "thread"],
  find: ["growth_log", "home", "private", "thread"],
  goal: ["growth_log", "home", "private", "thread"],
  drill: ["growth_log", "home", "private", "thread"],
  streak: ["growth_log", "home", "private", "thread"],
  report: ["growth_log", "home", "private", "thread"],
  badge: ["growth_log", "home", "private", "thread"],
  today: ["growth_log", "home", "private", "thread"],
  next: ["growth_log", "home", "private", "thread"],
  consistency: ["growth_log", "home", "private", "thread"],
  forecast: ["growth_log", "home", "private", "thread"],
  axis: ["growth_log", "home", "private", "thread"],
  plan: ["growth_log", "home", "private", "thread"],
  season: ["growth_log", "home", "private", "thread"],
  milestone: ["growth_log", "home", "private", "thread"],
  calendar: ["growth_log", "home", "private", "thread"],
  export: ["growth_log", "home", "private", "thread"],
  recovery: ["growth_log", "home", "private", "thread"],
  distribution: ["growth_log", "home", "private", "thread"],
  balance: ["growth_log", "home", "private", "thread"],
  weekday: ["growth_log", "home", "private", "thread"],
  focus: ["growth_log", "home", "private", "thread"],
  hour: ["growth_log", "home", "private", "thread"],
  momentum: ["growth_log", "home", "private", "thread"],
  grade: ["growth_log", "home", "private", "thread"],
  records: ["growth_log", "home", "private", "thread"],
  improve: ["growth_log", "home", "private", "thread"],
  tags: ["growth_log", "home", "private", "thread"],
  recent: ["growth_log", "home", "private", "thread"],
  synergy: ["growth_log", "home", "private", "thread"],
  dormant: ["growth_log", "home", "private", "thread"],
  climb: ["growth_log", "home", "private", "thread"],
  gap: ["growth_log", "home", "private", "thread"],
  outlier: ["growth_log", "home", "private", "thread"],
  comeback: ["growth_log", "home", "private", "thread"],
  range: ["growth_log", "home", "private", "thread"],
  percentile: ["growth_log", "home", "private", "thread"],
  efficiency: ["growth_log", "home", "private", "thread"],
  axisgap: ["growth_log", "home", "private", "thread"],
  bestday: ["growth_log", "home", "private", "thread"],
  volatility: ["growth_log", "home", "private", "thread"],
  heatmap: ["growth_log", "home", "private", "thread"],
  depth: ["growth_log", "home", "private", "thread"],
  weekend: ["growth_log", "home", "private", "thread"],
  ceiling: ["growth_log", "home", "private", "thread"],
  peakwindow: ["growth_log", "home", "private", "thread"],
  rhythm: ["growth_log", "home", "private", "thread"],
  weaktrend: ["growth_log", "home", "private", "thread"],
  drought: ["growth_log", "home", "private", "thread"],
  sessionbest: ["growth_log", "home", "private", "thread"],
  techgap: ["growth_log", "home", "private", "thread"],
  quality: ["growth_log", "home", "private", "thread"],
  coverage: ["growth_log", "home", "private", "thread"],
  metrics: ["growth_log", "home", "private", "thread"],
  genremix: ["growth_log", "home", "private", "thread"],
  promix: ["growth_log", "home", "private", "thread"],
  shooting: ["growth_log", "home", "private", "thread"],
  handmix: ["growth_log", "home", "private", "thread"],
  tagrate: ["growth_log", "home", "private", "thread"],
  prouse: ["growth_log", "home", "private", "thread"],
  detecttrend: ["growth_log", "home", "private", "thread"],
  archive: ["growth_log", "home", "private", "thread"],
  strongtrend: ["growth_log", "home", "private", "thread"],
  techtrend: ["growth_log", "home", "private", "thread"],
  conftrend: ["growth_log", "home", "private", "thread"],
  topclips: ["growth_log", "home", "private", "thread"],
  floortrend: ["growth_log", "home", "private", "thread"],
  lowclips: ["growth_log", "home", "private", "thread"],
  genretrend: ["growth_log", "home", "private", "thread"],
  recentbest: ["growth_log", "home", "private", "thread"],
  tagperf: ["growth_log", "home", "private", "thread"],
  handperf: ["growth_log", "home", "private", "thread"],
  mirrorperf: ["growth_log", "home", "private", "thread"],
  voltrend: ["growth_log", "home", "private", "thread"],
  consisttrend: ["growth_log", "home", "private", "thread"],
  variety: ["growth_log", "home", "private", "thread"],
  firstlast: ["growth_log", "home", "private", "thread"],
  plateau: ["growth_log", "home", "private", "thread"],
  volume: ["growth_log", "home", "private", "thread"],
  peak: ["growth_log", "home", "private", "thread"],
  sessions: ["growth_log", "home", "private", "thread"],
  admin: ["admin_panel"],
  // help / pro / quiz: ephemeral learning tools, allowed anywhere.
};
function channelIds(env) {
  const out = {};
  for (const [kind, fallback] of Object.entries(DEFAULT_CHANNEL_IDS))
    out[kind] = String(env[CHANNEL_ENV_KEYS[kind]] || fallback);
  return out;
}
function channelKind(env, channelId) {
  for (const [kind, id] of Object.entries(channelIds(env)))
    if (id === String(channelId)) return kind;
  return null;
}
const channelKindCache = new Map(); // channelId -> {kind, expires}
async function lookupChannelKind(env, channelId, depth = 0) {
  const known = channelKind(env, channelId);
  if (known) return known;
  const cached = channelKindCache.get(String(channelId));
  if (cached && cached.expires > Date.now()) return cached.kind;
  if (!env.DISCORD_TOKEN) return "unknown"; // fail closed
  let kind = null;
  try {
    const ch = await discordApi(env, "GET", `/channels/${channelId}`);
    if (ch.parent_id && String(ch.parent_id) ===
        String(env.PRIVATE_CATEGORY_ID || "") ||
        String(ch.name || "").startsWith("private-")) {
      kind = "private";
    } else if (ch.type === 11 || ch.type === 12) {
      // Thread: results stay inside it, so it never spams the parent
      // channel; analysis and record commands may run here.
      kind = "thread";
    } else {
      kind = "other";
    }
  } catch { kind = "unknown"; } // fail closed: unverifiable channel
  if (kind) channelKindCache.set(String(channelId),
    { kind, expires: Date.now() + 10 * 60_000 });
  return kind;
}
async function checkChannelGate(env, interaction) {
  const name = interaction.data?.name;
  const allowed = COMMAND_CHANNELS[name];
  if (!allowed || isAdmin(env, interaction)) return null;
  const kind = await lookupChannelKind(env, interaction.channel_id);
  if (allowed.includes(kind)) return null;
  if (kind === "unknown") return ephemeral(
    "⚠️ チャンネル種別を確認できませんでした。少し待って、" +
    "🔒プライベート解析チャンネルか指定チャンネルで再実行してください。");
  if (name === "analyze") {
    // Reception channels (form-inbox / home) and everywhere else:
    // guide to a private channel with a one-tap button instead of
    // letting results spam the shared channel.
    return ephemeral(
      "🔒 解析は**自分専用チャンネル**の中で行います" +
      "（ここで実行すると結果でチャンネルが埋まってしまいます）。\n\n" +
      "下のボタンでプライベートチャンネルを作って、" +
      "その中で「🎥 動画を解析する」ボタンを押してください。" +
      "必須は動画だけで、他は全部任意です。",
      { components: [actionRow(
          button("panel:private", "🔒 プライベート解析チャンネルを作る"))] });
  }
  const ids = channelIds(env);
  const targets = allowed.filter(k => ids[k])
    .map(k => `<#${ids[k]}>（${CHANNEL_LABELS[k]}）`).join(" か ");
  const privateHint = allowed.includes("private")
    ? "、または🔒プライベート解析チャンネル" : "";
  return ephemeral(
    `📍 この機能はこのチャンネルでは使えません。` +
    `${targets}${privateHint} のパネルからどうぞ。`);
}

// Per-user /analyze cooldown (best effort: in-memory, per isolate).
const analyzeCooldown = new Map();
const COOLDOWN_MS = 60_000;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
// URL allowlists (SSRF guard, mirrored in bot/security.py): video
// attachments only from Discord CDN, /iq only YouTube hosts.
const DISCORD_CDN_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com",
  "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be",
  "youtube-nocookie.com", "www.youtube-nocookie.com"]);
function urlHostAllowed(url, hosts) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password &&
      (!u.port || u.port === "443") && hosts.has(u.hostname.toLowerCase());
  } catch { return false; }
}
const isDiscordCdnUrl = (url) => urlHostAllowed(url, DISCORD_CDN_HOSTS);
const isYoutubeUrl = (url) => urlHostAllowed(url, YOUTUBE_HOSTS);

// Global daily quota (best effort, in-memory per isolate): 100
// dispatched jobs/day across all users; admin exempt.
const DAILY_QUOTA = 100;
let quotaDay = "";
let quotaCount = 0;
function checkDailyQuota(env, interaction, now = new Date()) {
  if (isAdmin(env, interaction)) return null;
  const day = now.toISOString().slice(0, 10);
  if (day !== quotaDay) { quotaDay = day; quotaCount = 0; }
  if (quotaCount >= DAILY_QUOTA) return ephemeral(
    "本日の解析上限（100件）に達しました。明日また試してください。");
  quotaCount += 1;
  return null;
}

// Shared per-user cooldown for every analysis dispatch path
// (/analyze, mirror, retry, pro-change) so buttons cannot bypass it.
function checkCooldown(env, interaction) {
  if (isAdmin(env, interaction)) return null;
  const uid = userId(interaction);
  const last = analyzeCooldown.get(uid) ?? 0;
  const wait = Math.ceil((COOLDOWN_MS - (Date.now() - last)) / 1000);
  if (wait > 0) return ephemeral(
    `⏳ 解析は1分に1本までです。あと${wait}秒待ってください。`);
  analyzeCooldown.set(uid, Date.now());
  if (analyzeCooldown.size > 1000) {
    for (const [k, v] of analyzeCooldown)
      if (Date.now() - v > COOLDOWN_MS) analyzeCooldown.delete(k);
  }
  return null;
}

// Emergency maintenance mode (no KV needed): set the Worker var
// MAINTENANCE_MESSAGE to any text and new analyses (analyze/iq/match,
// mirror/retry re-analysis) are refused ephemerally with that text.
// Admin is exempt so recovery can be verified before reopening.
// Instant commands (help/mystats/quiz/leaderboard/pro/pb) stay up.
function maintenanceMessage(env) {
  const msg = String(env.MAINTENANCE_MESSAGE ?? "").trim();
  return msg || null;
}
// Generic per-user action cooldown (buttons that dispatch Actions or
// create channels): stops double-tap / spam from spawning many jobs.
const actionCooldown = new Map();
function checkActionCooldown(env, interaction, action, ms = 15_000) {
  if (isAdmin(env, interaction)) return null;
  const key = `${userId(interaction)}:${action}`;
  const last = actionCooldown.get(key) ?? 0;
  const wait = Math.ceil((ms - (Date.now() - last)) / 1000);
  if (wait > 0) return ephemeral(`⏳ 連打防止中です。あと${wait}秒待ってください。`);
  actionCooldown.set(key, Date.now());
  if (actionCooldown.size > 2000)
    for (const [k, v] of actionCooldown)
      if (Date.now() - v > 60_000) actionCooldown.delete(k);
  return null;
}
function checkMaintenance(env, interaction) {
  const msg = maintenanceMessage(env);
  if (!msg || isAdmin(env, interaction)) return null;
  return ephemeral(`🛠️ メンテナンス中です。\n${msg}`);
}

// start/end sanity: Discord min_value covers negatives in the UI, but
// the Worker must not trust it (direct API calls, stale clients).
function checkTimeRange(opts) {
  const { start, end } = opts;
  for (const [name, v] of [["start", start], ["end", end]]) {
    if (v != null && (!Number.isFinite(v) || v < 0 || v > 3600))
      return ephemeral(`❌ ${name} は0〜3600秒で指定してください。`);
  }
  if (start != null && end != null && end <= start)
    return ephemeral("❌ end は start より後の秒数を指定してください" +
      `（start=${start}秒、end=${end}秒）。`);
  if (start != null && end != null && end - start > 60)
    return ephemeral("❌ 解析範囲は60秒以内にしてください" +
      `（指定: ${(end - start).toFixed(1)}秒）。` +
      "見たい場面を15秒程度に絞ると精度も上がります。");
  return null;
}

function checkAnalyzeGate(env, interaction) {
  const { opts, video, proVideo } = parseOptions(interaction);
  const rangeError = checkTimeRange(opts);
  if (rangeError) return rangeError;
  if (video && !isDiscordCdnUrl(video.url)) {
    return ephemeral("❌ 動画URLが許可されていません。" +
      "Discordに添付した動画を使ってください。");
  }
  if (proVideo && !isDiscordCdnUrl(proVideo.url)) {
    return ephemeral("❌ 比較対象動画のURLが許可されていません。" +
      "Discordに添付した動画を使ってください。");
  }
  if (interaction.data?.name === "analyze") {
    const pro = resolveProSelection(opts, proVideo);
    if (pro.mode === "custom" && !proVideo) {
      return ephemeral("❌ 比べる相手「自分の動画と比べる」には、" +
        "解析フォームの「比較対象の動画（任意）」にお手本動画を" +
        "添付してください。（自動で選ぶ場合は⚙️オプションで自動に戻す）");
    }
    if (pro.mode === "template" && !pro.template) {
      return ephemeral("❌ 比べる相手「お手本リストから選ぶ」には、" +
        "⚙️解析オプションでお手本テンプレートも選んでください。");
    }
    if (proVideo) {
      if (proVideo.content_type &&
          !proVideo.content_type.startsWith("video/")) {
        return ephemeral(`❌ 比較対象が動画ファイルではありません（${proVideo.content_type}）。`);
      }
      if (proVideo.size > MAX_VIDEO_BYTES) {
        return ephemeral(`❌ 比較対象動画が大きすぎます（${(proVideo.size/1048576).toFixed(1)}MB > 100MB）。` +
          "15秒程度に切り取るか圧縮してください。");
      }
    }
  }
  if (interaction.data?.name === "iq" && opts.youtube_url &&
      !isYoutubeUrl(opts.youtube_url)) {
    return ephemeral("❌ YouTubeのURLを指定してください（youtube.com / youtu.be）。");
  }
  if (video) {
    // Discord reports duration_secs for video attachments: reject
    // too-short clips up front (pose stats need ~1s+) and long clips
    // without a start/end window, instead of burning an Actions run.
    const dur = Number(video.duration_secs);
    if (Number.isFinite(dur) && dur > 0 && dur < 1)
      return ephemeral(`❌ 動画が短すぎます（${dur.toFixed(1)}秒）。` +
        "1秒以上、できれば3〜15秒のクリップを送ってください。");
    if (Number.isFinite(dur) && dur > 60 &&
        !(opts.start != null && opts.end != null))
      return ephemeral(`❌ 動画が長すぎます（約${Math.round(dur)}秒）。` +
        "15秒程度に切り取るか、start/endで範囲を指定してください。");
    if (video.content_type && !video.content_type.startsWith("video/")) {
      return ephemeral(`❌ 動画ファイルではありません（${video.content_type}）。` +
        "mp4/mov等の動画を添付してください。");
    }
    if (video.size > MAX_VIDEO_BYTES) {
      return ephemeral(`❌ 動画が大きすぎます（${(video.size/1048576).toFixed(1)}MB > 100MB）。` +
        "15秒程度に切り取るか圧縮してください。");
    }
  }
  if (interaction.data?.name === "analyze") {
    const cooled = checkCooldown(env, interaction);
    if (cooled) return cooled;
  }
  return null;
}
// Result buttons (DM/share): only the result owner or admin.
// custom_id: result:dm|share:<entryId>:<technique>:<score>[:<ownerId>]
// Legacy buttons without ownerId fall back to history entry user_id;
// unknown owner / unreadable history fails closed.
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
    if (!entry?.user_id) {
      return ephemeral("この結果の所有者を確認できませんでした。" +
        "もう一度 `/analyze` して新しい結果から操作してください。");
    }
    if (entry.user_id !== userId(interaction)) {
      return ephemeral("この結果の所有者か管理者だけが使えます。");
    }
  } catch {
    return ephemeral("所有者確認に失敗しました。少し待って再試行してください。");
  }
  return null;
}

async function handlePb(env, interaction, ephemeralFlag = true) {
  const { opts } = parseOptions(interaction);
  let entries = [];
  try {
    entries = validEntries((await fetchHistory(env)).entries);
  } catch { /* no history yet */ }
  const techs = opts.drill ? [opts.drill] : Object.keys(TECH_LABELS);
  const lines = [];
  for (const tech of techs) {
    // Own records only: /pb must never leak other users' private
    // result links (leaderboard is the opt-out-aware shared view).
    const rows = entries.filter(e => e.technique === tech &&
      e.user_id && e.user_id === userId(interaction))
      .sort((a, b) => b.overall - a.overall).slice(0, 5);
    lines.push(`**${TECH_LABELS[tech] ?? tech}**`);
    if (!rows.length) { lines.push("記録なし"); continue; }
    rows.forEach((e, i) => {
      const date = (e.ts ?? "").slice(0, 10);
      const mu = safeMessageUrl(e.message_url);
      const link = mu ? ` [結果](${mu})` : "";
      lines.push(`${i + 1}. ${e.overall}点 (${date})${link}`);
    });
  }
  return embedReply("🏆 自己ベスト TOP5", lines.join("\n"), COLOR_GREEN, ephemeralFlag);
}


// /leaderboard: per-technique best score per user, TOP5 (ephemeral).
// Only scores/dates/mentions are shown (no result links), so private
// analyses stay private; entries without user_id are excluded.
async function handleLeaderboard(env, interaction) {
  const { opts } = parseOptions(interaction);
  let entries = [];
  try { entries = validEntries((await fetchHistory(env)).entries); } catch { /* none */ }
  const settings = await fetchUserSettings(env);
  const techs = opts.drill ? [opts.drill] : Object.keys(TECH_LABELS);
  const lines = [];
  for (const tech of techs) {
    const bestByUser = new Map();
    for (const e of entries) {
      if (e.technique !== tech || !e.user_id) continue;
      if (e.reliability === "低") continue; // poor capture: not ranked
      if (leaderboardOptedOut(settings, e.user_id)) continue;
      const cur = bestByUser.get(e.user_id);
      if (!cur || e.overall > cur.overall) bestByUser.set(e.user_id, e);
    }
    const rows = [...bestByUser.values()]
      .sort((a, b) => b.overall - a.overall).slice(0, 5);
    lines.push(`**${TECH_LABELS[tech] ?? tech}**`);
    if (!rows.length) { lines.push("記録なし"); continue; }
    const medals = ["🥇", "🥈", "🥉", "4.", "5."];
    rows.forEach((e, i) => {
      lines.push(`${medals[i]} <@${e.user_id}> ${e.overall}点 (${String(e.ts ?? "").slice(0, 10)})`);
    });
  }
  return embedReply("🏆 リーダーボード（種目別ベスト）", lines.join("\n"),
    COLOR_GREEN, true);
}

const AXIS_LABELS = Object.assign(Object.create(null), { stance: "姿勢・膝", rom_power: "可動・移動",
  vision: "視野", tempo_release: "テンポ・リリース",
  stability: "安定・対称" });
function compareLines(prev, cur) {
  const d = cur.overall - prev.overall;
  const lines = [`総合: ${prev.overall}点 → **${cur.overall}点**（${d >= 0 ? "+" : ""}${d}点）`];
  for (const [axis, label] of Object.entries(AXIS_LABELS)) {
    const a = prev.axes?.[axis], b = cur.axes?.[axis];
    if (a == null || b == null) continue;
    const dd = b - a;
    lines.push(`- ${label}: ${a} → ${b}（${dd >= 0 ? "+" : ""}${dd}）${dd >= 5 ? " ⬆" : dd <= -5 ? " ⬇" : ""}`);
  }
  return lines;
}
async function handleCompare(env, interaction) {
  const { opts } = parseOptions(interaction);
  let entries = [];
  try { entries = (await fetchHistory(env)).entries ?? []; } catch {}
  if (!Array.isArray(entries)) entries = [];
  let mine = entries.filter(e => e && e.user_id === userId(interaction) && Number.isFinite(e.overall))
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  if (opts.drill) mine = mine.filter(e => e.technique === opts.drill);
  else if (mine.length) {
    const tech = mine[mine.length - 1].technique;
    mine = mine.filter(e => e.technique === tech);
  }
  if (mine.length < 2)
    return embedReply("🔀 比較", "同じ種目の記録が2本以上必要です。もう1本解析してみよう。", COLOR_AMBER, true);
  const prev = mine[mine.length - 2], cur = mine[mine.length - 1];
  const lines = [`**${TECH_LABELS[cur.technique] ?? cur.technique}** 前回 ${String(prev.ts).slice(0,10)} → 最新 ${String(cur.ts).slice(0,10)}`,
                 ...compareLines(prev, cur)];
  const curUrl = safeMessageUrl(cur.message_url);
  if (curUrl) lines.push(`[最新結果](${curUrl})`);
  return embedReply("🔀 直近2本の比較", lines.join("\n"),
    cur.overall >= prev.overall ? COLOR_GREEN : COLOR_AMBER, true);
}


// /find: search own history by tag / technique / genre / date /
// reliability / weak axis. Own entries only (links stay private).
function entryHaystack(e) {
  const weak = e.axes ? Object.entries(e.axes)
    .sort((a, b) => a[1] - b[1])[0]?.[0] : "";
  return [e.technique, TECH_LABELS[e.technique], e.genre,
    GENRE_LABELS[e.genre], e.reliability, String(e.ts ?? "").slice(0, 10),
    weak, AXIS_LABELS[weak], ...(Array.isArray(e.tags) ? e.tags : [])]
    .filter(Boolean).join(" ").toLowerCase();
}
async function handleFind(env, interaction) {
  const { opts } = parseOptions(interaction);
  let entries = [];
  try { entries = (await fetchHistory(env)).entries ?? []; } catch {}
  const q = String(opts.query ?? "").trim().toLowerCase()
    .replace(/^#/, "").slice(0, 80);
  const minScore = Number(opts.min_score ?? 0) || 0;
  const rows = validEntries(entries)
    .filter(e => e.user_id === userId(interaction))
    .filter(e => e.overall >= minScore)
    .filter(e => !q || q.split(/\s+/).every(w => entryHaystack(e).includes(w)))
    .sort((a, b) => String(b.ts).localeCompare(String(a.ts)))
    .slice(0, 10);
  if (!rows.length)
    return embedReply("🔎 検索結果", "該当する自分の記録がありません。`/analyze` の `tags` にタグを付けると次から探せます（例: 試合前）。", COLOR_AMBER, true);
  const lines = rows.map(e => {
    const tags = (Array.isArray(e.tags) ? e.tags : [])
      .filter(t => typeof t === "string" && t.trim())
      .map(t => `#${mdText(t.trim().slice(0, 40))}`).join(" ");
    const mu = safeMessageUrl(e.message_url);
      const link = mu ? ` [結果](${mu})` : "";
    return `- ${String(e.ts ?? "").slice(0, 10)} **${TECH_LABELS[e.technique] ?? e.technique}** ${e.overall}点 ${tags}${link}`;
  });
  return embedReply(`🔎 検索結果（${rows.length}件）`, lines.join("\n"), COLOR_BLUE, true);
}


// /goal: gap to a target score + rough sessions estimate from own
// recent trend (no storage; target passed each time, default best+5).
function goalLines(rows, target) {
  const best = maxOf(rows.map(e => e.overall));
  const recent = rows.slice(-5);
  const avg = recent.reduce((a, e) => a + e.overall, 0) / recent.length;
  const gap = target - best;
  const lines = [`自己ベスト **${best}点** / 直近${recent.length}本平均 **${Math.round(avg)}点**`,
    `目標 **${target}点** まであと **${Math.max(gap, 0)}点**`];
  if (gap <= 0) { lines.push("🎉 目標達成済み！次は +5点 を狙おう。"); return lines; }
  // Trend: linear slope over last up to 8 entries (points/session).
  const tail = rows.slice(-8);
  if (tail.length >= 3) {
    const n = tail.length, mx = (n - 1) / 2;
    const my = tail.reduce((a, e) => a + e.overall, 0) / n;
    let num = 0, den = 0;
    tail.forEach((e, i) => { num += (i - mx) * (e.overall - my); den += (i - mx) ** 2; });
    const slope = den ? num / den : 0;
    if (slope > 0.2)
      lines.push(`直近の伸び 約+${slope.toFixed(1)}点/本 → このペースで約**${Math.ceil(gap / slope)}本**（目安）`);
    else lines.push("直近は横ばい。弱点軸のドリル（/drill）で1点集中がおすすめ。");
  }
  const weak = Object.create(null);
  for (const e of recent) for (const [ax, v] of Object.entries(e.axes ?? {}))
    (weak[ax] ??= []).push(v);
  const weakSorted = Object.entries(weak)
    .map(([ax, vs]) => [ax, vs.reduce((a, b) => a + b, 0) / vs.length])
    .sort((a, b) => a[1] - b[1]);
  if (weakSorted.length)
    lines.push(`伸ばす軸: **${AXIS_LABELS[weakSorted[0][0]] ?? weakSorted[0][0]}**（直近平均${Math.round(weakSorted[0][1])}点）`);
  return lines;
}
async function handleGoal(env, interaction) {
  const { opts } = parseOptions(interaction);
  let entries = [];
  try { entries = (await fetchHistory(env)).entries ?? []; } catch {}
  if (!Array.isArray(entries)) entries = [];
  let mine = entries.filter(e => e && e.user_id === userId(interaction) &&
      Number.isFinite(e.overall))
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  if (opts.drill) mine = mine.filter(e => e.technique === opts.drill);
  else if (mine.length) mine = mine.filter(e => e.technique === mine[mine.length - 1].technique);
  if (!mine.length)
    return embedReply("🎯 目標", "まだ記録がありません。まず1本解析して基準を作ろう。", COLOR_AMBER, true);
  const best = maxOf(mine.map(e => e.overall));
  const target = Math.min(100, Math.max(1,
    Math.round(Number(opts.target) || Math.min(100, best + 5))));
  const tech = mine[mine.length - 1].technique;
  return embedReply(`🎯 目標（${TECH_LABELS[tech] ?? tech}）`,
    goalLines(mine, target).join("\n"), COLOR_BLUE, true);
}

// /drill: today's menu from own weakest axis (recent 5 average).
const AXIS_DRILLS = {
  stance: ["低姿勢保持60秒×3", "壁際スクワット姿勢30秒×3", "低姿勢グライド20m×4"],
  rom_power: ["最大可動域でゆっくり反復×15", "片足プッシュ→2秒グライド×10", "ラテラルバウンド15回×3"],
  vision: ["ヘッドアップ反復60秒×3", "コーン3点を見ながら滑走×6", "壁の数字読みドリブル60秒×3"],
  tempo_release: ["メトロノーム反復60秒×3", "クイック反復20秒×5", "合図で即リリース×15"],
  stability: ["片足バランス60秒×左右3", "ゆっくり反復（3秒/回）×10", "左右均等チェック反復×左右10"],
};
async function handleDrill(env, interaction) {
  const { opts } = parseOptions(interaction);
  let entries = [];
  try { entries = (await fetchHistory(env)).entries ?? []; } catch {}
  if (!Array.isArray(entries)) entries = [];
  let mine = entries.filter(e => e && e.user_id === userId(interaction) &&
      e.axes && typeof e.axes === "object")
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  if (opts.drill) mine = mine.filter(e => e.technique === opts.drill);
  const recent = mine.slice(-5);
  if (!recent.length)
    return embedReply("🏋️ 今日のドリル",
      "記録がまだありません。まず1本解析すると、弱点軸に合わせたメニューを出します。\n" +
      "とりあえず: 低姿勢保持60秒×3 / ヘッドアップ反復60秒×3", COLOR_AMBER, true);
  const avg = Object.create(null);
  for (const e of recent) for (const [ax, v] of Object.entries(e.axes))
    if (Number.isFinite(v)) (avg[ax] ??= []).push(v);
  const sorted = Object.entries(avg)
    .map(([ax, vs]) => [ax, vs.reduce((a, b) => a + b, 0) / vs.length])
    .sort((a, b) => a[1] - b[1]);
  if (!sorted.length)
    return embedReply("🏋️ 今日のドリル",
      "軸データのある記録がまだありません。まず1本解析してみよう。", COLOR_AMBER, true);
  const [weakAx, weakVal] = sorted[0];
  const tech = recent[recent.length - 1].technique;
  const lines = [
    `対象: **${TECH_LABELS[tech] ?? tech}**（直近${recent.length}本）`,
    `弱点軸: **${AXIS_LABELS[weakAx] ?? weakAx}**（平均${Math.round(weakVal)}点）`,
    "", "**今日のメニュー（15分）**",
    ...(AXIS_DRILLS[weakAx] ?? []).map((d, i) => `${i + 1}. ${d}`),
    "", "終わったら同じ種目を1本撮って `/analyze` → `/compare` で変化を確認。",
  ];
  if (sorted.length > 1)
    lines.push(`次点: ${AXIS_LABELS[sorted[1][0]] ?? sorted[1][0]}（平均${Math.round(sorted[1][1])}点）`);
  return embedReply("🏋️ 今日のドリル", lines.join("\n"), COLOR_GREEN, true);
}

// /streak: last-14-days activity calendar (analysis + quiz, JST days)
// and current consecutive-day streak. Dates from entry ts (ISO).
function jstDay(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}
function streakLines(days, today = new Date()) {
  const set = new Set(days.filter(Boolean));
  const todayJst = jstDay(today.toISOString());
  const cal = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(new Date(todayJst + "T00:00:00Z").getTime() - i * 86400_000)
      .toISOString().slice(0, 10);
    cal.push(set.has(d) ? "🟩" : "⬜");
  }
  let streak = 0;
  // Today not yet active does not break yesterday's streak.
  let cursor = set.has(todayJst) ? 0 : 1;
  for (;; cursor++) {
    const d = new Date(new Date(todayJst + "T00:00:00Z").getTime() - cursor * 86400_000)
      .toISOString().slice(0, 10);
    if (!set.has(d)) break;
    streak++;
  }
  const active14 = cal.filter(c => c === "🟩").length;
  return [`直近14日: ${cal.join("")}（活動 ${active14}日）`,
    `🔥 連続 **${streak}日**${set.has(todayJst) ? "" : "（今日まだ。1本解析かクイズで継続）"}`];
}
async function handleStreak(env, interaction) {
  const uid = userId(interaction);
  let entries = [];
  try { entries = (await fetchHistory(env)).entries ?? []; } catch {}
  if (!Array.isArray(entries)) entries = [];
  const quiz = await fetchQuizScores(env).catch(() => []);
  const days = [
    ...entries.filter(e => e && e.user_id === uid).map(e => jstDay(e.ts)),
    ...(Array.isArray(quiz) ? quiz : []).filter(e => e && e.user_id === uid).map(e => jstDay(e.ts)),
  ];
  if (!days.filter(Boolean).length)
    return embedReply("🔥 継続記録", "まだ活動記録がありません。解析1本かクイズ1問から始めよう。", COLOR_AMBER, true);
  return embedReply("🔥 継続記録（解析＋クイズ）",
    streakLines(days).join("\n"), COLOR_GREEN, true);
}


// /report: personal 7/28-day summary (own entries only).
function reportLines(entries, now = new Date()) {
  const valid = entries.filter(e => e && Number.isFinite(e.overall) && jstDay(e.ts));
  const within = d => valid.filter(e => (now - new Date(e.ts)) <= d*86400_000 && new Date(e.ts) <= now);
  const w7 = within(7), w28 = within(28);
  const avg = rows => rows.length ? Math.round(rows.reduce((a,e)=>a+e.overall,0)/rows.length) : null;
  const lines = [`直近7日: **${w7.length}本** 平均${avg(w7) ?? "-"}点 / 直近28日: **${w28.length}本** 平均${avg(w28) ?? "-"}点`];
  if (w28.length) {
    const best = w28.reduce((a,e)=>e.overall>a.overall?e:a);
    lines.push(`28日ベスト: **${best.overall}点**（${TECH_LABELS[best.technique] ?? best.technique} ${String(best.ts).slice(0,10)}）`);
    const axes = Object.create(null);
    for (const e of w28) for (const [ax,v] of Object.entries(e.axes ?? {}))
      if (Number.isFinite(v)) (axes[ax] ??= []).push(v);
    const sorted = Object.entries(axes).map(([ax,vs])=>[ax,vs.reduce((a,b)=>a+b,0)/vs.length]).sort((a,b)=>a[1]-b[1]);
    if (sorted.length) lines.push(`弱点: **${AXIS_LABELS[sorted[0][0]] ?? sorted[0][0]}** ${Math.round(sorted[0][1])}点 / 強み: **${AXIS_LABELS[sorted.at(-1)[0]] ?? sorted.at(-1)[0]}** ${Math.round(sorted.at(-1)[1])}点`);
    const counts = Object.create(null);
    for (const e of w28) counts[e.technique]=(counts[e.technique]??0)+1;
    lines.push("種目: " + Object.entries(counts).sort((a,b)=>b[1]-a[1]).map(([t,c])=>`${TECH_LABELS[t]??t}×${c}`).join("、"));
  }
  lines.push("次の一手: \`/drill\` で弱点メニュー → 撮って `/compare`。");
  return lines;
}
async function handleReport(env, interaction) {
  let entries = [];
  try { entries = (await fetchHistory(env)).entries ?? []; } catch {}
  if (!Array.isArray(entries)) entries = [];
  const mine = entries.filter(e => e && e.user_id === userId(interaction));
  if (!mine.length) return embedReply("📋 レポート", "まだ記録がありません。まず1本解析しよう。", COLOR_AMBER, true);
  return embedReply("📋 自分のレポート", reportLines(mine).join("\n"), COLOR_BLUE, true);
}

// /badge: achievement badges from own history + quiz (ephemeral).
// Purely derived, no storage; malformed rows are ignored.
function badgeLines(entries, quiz = []) {
  const valid = (Array.isArray(entries) ? entries : [])
    .filter(e => e && Number.isFinite(e.overall));
  const quizValid = (Array.isArray(quiz) ? quiz : []).filter(e => e);
  const best = valid.length ? maxOf(valid.map(e => e.overall)) : 0;
  const techs = new Set(valid.map(e => e.technique).filter(t => TECH_LABELS[t]));
  const days = new Set(valid.map(e => jstDay(e.ts)).filter(Boolean));
  const quizCorrect = quizValid.filter(e => e.correct).length;
  const defs = [
    ["🌱", "初解析", valid.length >= 1, `あと${Math.max(0, 1 - valid.length)}本`],
    ["🔟", "解析10本", valid.length >= 10, `あと${Math.max(0, 10 - valid.length)}本`],
    ["🏅", "解析25本", valid.length >= 25, `あと${Math.max(0, 25 - valid.length)}本`],
    ["⭐", "ベスト70点", best >= 70, `現在${best}点`],
    ["🌟", "ベスト80点", best >= 80, `現在${best}点`],
    ["👑", "ベスト90点", best >= 90, `現在${best}点`],
    ["🎯", "全6種目制覇", techs.size >= 6, `現在${techs.size}/6種目`],
    ["📅", "活動7日", days.size >= 7, `現在${days.size}日`],
    ["🧠", "クイズ正解10問", quizCorrect >= 10, `現在${quizCorrect}問`],
  ];
  const earned = defs.filter(d => d[2]);
  const lines = [`獲得 **${earned.length}/${defs.length}**`];
  for (const [icon, name, ok, hint] of defs)
    lines.push(ok ? `${icon} **${name}** ✅` : `⬜ ${name}（${hint}）`);
  if (!valid.length && !quizValid.length)
    lines.push("", "まず1本解析かクイズ1問で最初のバッジを取ろう。");
  return lines;
}
async function handleBadge(env, interaction) {
  let entries = [];
  try { entries = (await fetchHistory(env)).entries ?? []; } catch {}
  if (!Array.isArray(entries)) entries = [];
  const mine = entries.filter(e => e && e.user_id === userId(interaction));
  const quiz = (await fetchQuizScores(env).catch(() => []))
    .filter(e => e && e.user_id === userId(interaction));
  return embedReply("🏅 実績バッジ", badgeLines(mine, quiz).join("\n"),
    COLOR_GREEN, true);
}

// /today: one-screen daily plan from own recent data (ephemeral).
function todayLines(entries, quiz = [], now = new Date()) {
  const valid = validEntries(entries)
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  const today = jstDay(now.toISOString());
  const analyzedToday = valid.some(e => jstDay(e.ts) === today);
  const quizToday = (Array.isArray(quiz) ? quiz : [])
    .some(e => e && jstDay(e.ts) === today);
  const lines = [];
  lines.push(analyzedToday ? "✅ 今日の解析: 済み" :
    "🎬 今日の解析: まだ（1本撮って `/analyze`）");
  lines.push(quizToday ? "✅ 今日のクイズ: 済み" :
    "🧠 今日のクイズ: まだ（`/quiz` 1問）");
  if (valid.length) {
    const recent = valid.slice(-5);
    const axes = Object.create(null);
    for (const e of recent) for (const [ax, v] of Object.entries(e.axes ?? {}))
      if (Number.isFinite(v)) (axes[ax] ??= []).push(v);
    const sorted = Object.entries(axes)
      .map(([ax, vs]) => [ax, vs.reduce((a, b) => a + b, 0) / vs.length])
      .sort((a, b) => a[1] - b[1]);
    if (sorted.length) {
      const [ax, val] = sorted[0];
      lines.push(`🏋️ 重点軸: **${AXIS_LABELS[ax] ?? ax}**（直近平均${Math.round(val)}点）`);
      const menu = (AXIS_DRILLS[ax] ?? [])[0];
      if (menu) lines.push(`　→ ${menu}（詳細は \`/drill\`）`);
    }
    const last = valid[valid.length - 1];
    lines.push(`📌 最新: ${TECH_LABELS[last.technique] ?? last.technique} ${last.overall}点` +
      `（${String(last.ts ?? "").slice(0, 10)}）→ 次は \`/compare\` で変化確認`);
  } else {
    lines.push("🌱 まずは1本解析して基準を作ろう（`/checklist` で撮影準備）。");
  }
  return lines;
}
async function handleToday(env, interaction) {
  let entries = [];
  try { entries = (await fetchHistory(env)).entries ?? []; } catch {}
  const mine = (Array.isArray(entries) ? entries : [])
    .filter(e => e && e.user_id === userId(interaction));
  const quiz = (await fetchQuizScores(env).catch(() => []))
    .filter(e => e && e.user_id === userId(interaction));
  return embedReply("📅 今日やること", todayLines(mine, quiz).join("\n"),
    COLOR_BLUE, true);
}

// /next: choose the next clip to shoot. Balances neglected techniques
// against the recent weak axis, instead of always repeating the latest
// drill. Pure/derived from own history; no storage.
function nextLines(entries, now = new Date()) {
  const valid = validEntries(entries)
    .filter(e => TECH_LABELS[e.technique] && jstDay(e.ts))
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  if (!valid.length) return [
    "🌱 まずは得意な動きを1本解析して基準を作ろう。",
    "おすすめ: スティックハンドリング10秒（正面〜斜め45度）。撮影は `/checklist`。",
  ];
  const byTech = new Map();
  for (const e of valid) {
    const cur = byTech.get(e.technique) ?? { count: 0, last: e.ts, scores: [] };
    cur.count++; cur.last = e.ts; cur.scores.push(e.overall);
    byTech.set(e.technique, cur);
  }
  const unseen = Object.keys(TECH_LABELS).filter(t => !byTech.has(t));
  let tech, reason;
  if (unseen.length) {
    tech = unseen[0]; reason = "まだ記録がない種目です。新しい基準を作れます";
  } else {
    // Oldest last-practised technique wins; count breaks ties.
    tech = [...byTech.entries()].sort((a, b) =>
      String(a[1].last).localeCompare(String(b[1].last)) ||
      a[1].count - b[1].count)[0][0];
    const days = Math.max(0, Math.floor((now - new Date(byTech.get(tech).last)) / 86400_000));
    reason = `最後に撮ってから約${days}日。間隔が空いた種目から戻すのがおすすめ`;
  }
  const rows = byTech.get(tech)?.scores ?? [];
  const lines = [`🎬 次に撮るなら **${TECH_LABELS[tech]}**`, reason];
  if (rows.length) lines.push(`この種目: ${rows.length}本 / ベスト${maxOf(rows)}点 / 直近${rows.at(-1)}点`);
  const recent = valid.slice(-5), axes = {};
  for (const e of recent) for (const [ax, v] of Object.entries(e.axes ?? {}))
    if (Number.isFinite(v)) (axes[ax] ??= []).push(v);
  const weak = Object.entries(axes)
    .map(([ax, vs]) => [ax, vs.reduce((a,b)=>a+b,0)/vs.length])
    .sort((a,b)=>a[1]-b[1])[0];
  if (weak) lines.push(`意識する軸: **${AXIS_LABELS[weak[0]] ?? weak[0]}**（直近平均${Math.round(weak[1])}点）`);
  lines.push("撮ったら `/analyze` → `/compare`。撮影条件は `/checklist` で確認。");
  return lines;
}
async function handleNext(env, interaction) {
  let entries = [];
  try { entries = (await fetchHistory(env)).entries ?? []; } catch {}
  const mine = (Array.isArray(entries) ? entries : [])
    .filter(e => e && e.user_id === userId(interaction));
  return embedReply("⏭️ 次に撮る1本", nextLines(mine).join("\n"), COLOR_GREEN, true);
}

// /consistency: score stability for one technique. Median/IQR are used
// instead of mean/SD so one bad capture does not dominate the verdict.
function percentile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
function consistencyLines(entries) {
  const rows = validEntries(entries)
    .filter(e => TECH_LABELS[e.technique])
    .sort((a,b)=>String(a.ts).localeCompare(String(b.ts))).slice(-12);
  if (rows.length < 3) return ["同じ種目の記録が3本以上あると安定度を出せます。まずあと数本撮ろう。"];
  const scores = rows.map(e=>e.overall).sort((a,b)=>a-b);
  const med = percentile(scores,.5), q1=percentile(scores,.25), q3=percentile(scores,.75);
  const iqr=q3-q1, spread=scores.at(-1)-scores[0];
  const grade = iqr <= 5 ? "安定" : iqr <= 10 ? "まずまず" : "ばらつき大";
  const lines=[`**${TECH_LABELS[rows.at(-1).technique]}** 直近${rows.length}本`,
    `中央値 **${Math.round(med)}点** / 四分位範囲 **${Math.round(q1)}〜${Math.round(q3)}点**（幅${Math.round(iqr)}）`,
    `最小〜最大 ${scores[0]}〜${scores.at(-1)}点（幅${spread}）→ **${grade}**`];
  // Axis with widest IQR is the main source of score swing.
  const axes=Object.create(null);
  for(const e of rows) for(const [ax,v] of Object.entries(e.axes??{}))
    if(Number.isFinite(v)) (axes[ax]??=[]).push(v);
  const swings=Object.entries(axes).filter(([,vs])=>vs.length>=3)
    .map(([ax,vs])=>{const a=[...vs].sort((x,y)=>x-y);return [ax,percentile(a,.75)-percentile(a,.25)];})
    .sort((a,b)=>b[1]-a[1]);
  if(swings.length) lines.push(`ばらつき最大の軸: **${AXIS_LABELS[swings[0][0]] ?? swings[0][0]}**（四分位幅${Math.round(swings[0][1])}）→ \`/drill\` で固定しよう。`);
  if(rows.some(e=>e.reliability==="低")) lines.push("⚠️ 信頼度「低」の記録を含むため、撮影条件の差もばらつきに入っています。");
  return lines;
}
async function handleConsistency(env, interaction) {
  const { opts } = parseOptions(interaction);
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  let mine=(Array.isArray(entries)?entries:[])
    .filter(e=>e&&e.user_id===userId(interaction)&&Number.isFinite(e.overall))
    .sort((a,b)=>String(a.ts).localeCompare(String(b.ts)));
  if(opts.drill) mine=mine.filter(e=>e.technique===opts.drill);
  else if(mine.length) mine=mine.filter(e=>e.technique===mine.at(-1).technique);
  return embedReply("📐 安定度", consistencyLines(mine).join("\n"), COLOR_BLUE, true);
}

// /forecast: least-squares trend over own scores for one technique.
// Slope is points/day; forecast is capped 0..100 and labelled as a
// rough estimate, never a promise. Needs >=4 points spanning >=3 days.
function forecastLines(entries, target=null, now=new Date()) {
  const rows=validEntries(entries).filter(e=>TECH_LABELS[e.technique]&&jstDay(e.ts))
    .sort((a,b)=>String(a.ts).localeCompare(String(b.ts))).slice(-20);
  if(rows.length<4) return ["同じ種目の記録が4本以上あると伸びの予測を出せます。"];
  const t0=new Date(rows[0].ts).getTime();
  const xs=rows.map(e=>(new Date(e.ts).getTime()-t0)/86400_000);
  const ys=rows.map(e=>e.overall);
  if(xs.at(-1)<3) return ["記録の期間が3日以上あると予測できます（今は短すぎて誤差が大きい）。"];
  const n=xs.length, mx=xs.reduce((a,b)=>a+b,0)/n, my=ys.reduce((a,b)=>a+b,0)/n;
  let num=0, den=0;
  for(let i=0;i<n;i++){num+=(xs[i]-mx)*(ys[i]-my); den+=(xs[i]-mx)**2;}
  const slope=den?num/den:0, intercept=my-slope*mx;
  const lastX=(now.getTime()-t0)/86400_000;
  const pred=d=>Math.max(0,Math.min(100,Math.round(intercept+slope*(lastX+d))));
  const perWeek=slope*7;
  const trend=perWeek>=1?"📈 上昇中":perWeek<=-1?"📉 下降中":"➡️ 横ばい";
  const lines=[`**${TECH_LABELS[rows.at(-1).technique]}** 直近${n}本・${Math.round(xs.at(-1))}日間`,
    `${trend}（週あたり ${perWeek>=0?"+":""}${perWeek.toFixed(1)}点ペース）`,
    `予測（目安）: 1週間後 **${pred(7)}点** / 4週間後 **${pred(28)}点**（直近${ys.at(-1)}点）`];
  const goal=Number.isFinite(target)?target:Math.min(100,maxOf(ys)+5);
  if(slope>0.05){
    const days=Math.ceil((goal-(intercept+slope*lastX))/slope);
    lines.push(days<=0?`🎯 目標${goal}点は予測上すでに到達圏です。`:
      `🎯 目標${goal}点まで今のペースで約**${days}日**（${Math.ceil(days/7)}週間）`);
  } else lines.push(`🎯 目標${goal}点へは今のペースでは届きません。弱点軸を \`/drill\` で変えよう。`);
  lines.push("※ 直線近似の目安です。撮影条件や体調で大きくぶれます。");
  return lines;
}
async function handleForecast(env, interaction) {
  const { opts } = parseOptions(interaction);
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  let mine=(Array.isArray(entries)?entries:[])
    .filter(e=>e&&e.user_id===userId(interaction)&&Number.isFinite(e.overall))
    .sort((a,b)=>String(a.ts).localeCompare(String(b.ts)));
  if(opts.drill) mine=mine.filter(e=>e.technique===opts.drill);
  else if(mine.length) mine=mine.filter(e=>e.technique===mine.at(-1).technique);
  return embedReply("🔮 スコア予測", forecastLines(mine, opts.target??null).join("\n"), COLOR_BLUE, true);
}

// /axis: 5-axis profile across all own records (recent 15). Bar is
// 10 blocks; weakest/strongest called out with drill guidance.
function axisLines(entries) {
  const rows=validEntries(entries).filter(e=>e.axes&&typeof e.axes==="object")
    .sort((a,b)=>String(a.ts).localeCompare(String(b.ts))).slice(-15);
  const agg=Object.create(null);
  for(const e of rows) for(const [ax,v] of Object.entries(e.axes))
    if(AXIS_LABELS[ax]&&Number.isFinite(v)&&v>=0&&v<=100) (agg[ax]??=[]).push(v);
  const stats=Object.entries(agg).filter(([,vs])=>vs.length)
    .map(([ax,vs])=>[ax,vs.reduce((a,b)=>a+b,0)/vs.length,vs.length])
    .sort((a,b)=>b[1]-a[1]);
  if(!stats.length) return ["軸データのある記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const lines=[`直近${rows.length}本の5軸プロフィール`];
  for(const [ax,avg,n] of stats){
    const filled=Math.round(avg/10);
    lines.push(`**${AXIS_LABELS[ax]}** ${"█".repeat(filled)}${"░".repeat(10-filled)} ${Math.round(avg)}点（${n}本）`);
  }
  const strong=stats[0], weak=stats.at(-1);
  if(stats.length>1){
    lines.push(`💪 強み: **${AXIS_LABELS[strong[0]]}** / 🎯 伸ばしどころ: **${AXIS_LABELS[weak[0]]}**（差${Math.round(strong[1]-weak[1])}点）`);
    lines.push("弱点軸の練習は `/drill`、安定度は `/consistency` で確認。");
  }
  return lines;
}
async function handleAxis(env, interaction) {
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[])
    .filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🕸️ 5軸プロフィール", axisLines(mine).join("\n"), COLOR_BLUE, true);
}

// /plan: 7-day practice plan from own history. Rotates techniques by
// neglect (oldest last-practised first), inserts a rest/quiz day, and
// pins the weakest recent axis as the week's theme. Derived only.
function planLines(entries, now=new Date()) {
  const valid=validEntries(entries).filter(e=>TECH_LABELS[e.technique]&&jstDay(e.ts))
    .sort((a,b)=>String(a.ts).localeCompare(String(b.ts)));
  const lastByTech=Object.create(null);
  for(const e of valid) lastByTech[e.technique]=e.ts;
  const techs=Object.keys(TECH_LABELS).sort((a,b)=>
    String(lastByTech[a]??"").localeCompare(String(lastByTech[b]??"")));
  const axes=Object.create(null);
  for(const e of valid.slice(-10)) for(const [ax,v] of Object.entries(e.axes??{}))
    if(AXIS_LABELS[ax]&&Number.isFinite(v)) (axes[ax]??=[]).push(v);
  const weak=Object.entries(axes)
    .map(([ax,vs])=>[ax,vs.reduce((a,b)=>a+b,0)/vs.length])
    .sort((a,b)=>a[1]-b[1])[0];
  const dow=["日","月","火","水","木","金","土"];
  const lines=[];
  if(weak) lines.push(`🎯 今週のテーマ軸: **${AXIS_LABELS[weak[0]]}**（直近平均${Math.round(weak[1])}点）`);
  let ti=0;
  for(let d=0;d<7;d++){
    const day=new Date(now.getTime()+d*86400_000);
    const label=`${day.getMonth()+1}/${day.getDate()}(${dow[day.getDay()]})`;
    if(d===3){ lines.push(`${label}: 🧠 休養＋\`/quiz\` 3問＋過去動画見直し`); continue; }
    const tech=techs[ti++%techs.length];
    const last=lastByTech[tech]?`（前回 ${String(lastByTech[tech]).slice(0,10)}）`:"（未記録）";
    lines.push(`${label}: 🎬 **${TECH_LABELS[tech]}** 10秒×3本 ${last}→ \`/analyze\``);
  }
  lines.push("各日1種目だけ。撮ったら `/compare`、週末に `/report` で振り返り。");
  return lines;
}
async function handlePlan(env, interaction) {
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[])
    .filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🗓️ 週間練習プラン", planLines(mine).join("\n"), COLOR_GREEN, true);
}

// /warmup: genre-specific 5-minute warmup before filming (anywhere).
const WARMUPS = {
  skate: ["股関節まわし左右各10回＋ランジ前後左右", "その場で膝を深く曲げて低い姿勢30秒×2", "片足バランス左右30秒（目線は前）"],
  handling: ["手首・前腕ストレッチ左右30秒", "その場ドリブル低速→高速 各30秒", "顔を上げてドリブル30秒（視野確保）"],
  skate_handling: ["股関節まわし＋ランジ", "低い姿勢でその場ドリブル30秒", "片足バランス＋ドリブル左右20秒"],
  shooting: ["肩・胸郭ストレッチ＋体幹回旋左右10回", "素振り低速5本（体重移動を確認）", "素振り高速5本（フォロースルーまで）"],
  passing: ["肩・手首ストレッチ", "壁当て/素振りパス低速10本", "顔を上げてパス動作10本"],
  auto: ["股関節・肩・手首を各30秒ほぐす", "低い姿勢30秒＋片足バランス左右20秒", "今日の動作を低速で5回なぞる"],
};
function handleWarmup(env, interaction) {
  const { opts } = parseOptions(interaction);
  const genre = WARMUPS[opts.genre] ? opts.genre : "auto";
  const lines = WARMUPS[genre].map((c,i)=>`${i+1}. ${c}`);
  lines.push("", "終わったら `/checklist` で撮影条件を確認して `/analyze`。");
  return embedReply(`🔥 ウォームアップ（${GENRE_LABELS[genre] ?? genre}）`, lines.join("\n"), COLOR_GREEN, true);
}

// /season: own monthly summary (count/avg/best per month, last 6).
function seasonLines(entries) {
  const rows=validEntries(entries).filter(e=>jstDay(e.ts))
    .sort((a,b)=>String(a.ts).localeCompare(String(b.ts)));
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const byMonth=Object.create(null);
  for(const e of rows){ const m=jstDay(e.ts).slice(0,7); (byMonth[m]??=[]).push(e); }
  const months=Object.keys(byMonth).sort().slice(-6);
  const lines=["月ごとの自分の記録（直近6か月）"];
  let prevAvg=null;
  for(const m of months){
    const es=byMonth[m], avg=es.reduce((a,e)=>a+e.overall,0)/es.length;
    const best=maxOf(es.map(e=>e.overall));
    const delta=prevAvg===null?"":`（前月比 ${avg>=prevAvg?"+":""}${(avg-prevAvg).toFixed(1)}）`;
    lines.push(`**${m}** ${es.length}本 平均${avg.toFixed(1)}点${delta} ベスト${best}点`);
    prevAvg=avg;
  }
  lines.push("詳しい推移は `/mystats`、予測は `/forecast`。");
  return lines;
}
async function handleSeason(env, interaction) {
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[])
    .filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📅 月別サマリー", seasonLines(mine).join("\n"), COLOR_BLUE, true);
}

// /milestone: next count/score/streak milestones from own history.
function milestoneLines(entries, now=new Date()) {
  const rows=validEntries(entries).filter(e=>jstDay(e.ts))
    .sort((a,b)=>String(a.ts).localeCompare(String(b.ts)));
  if(!rows.length) return ["記録がまだありません。最初の1本が最初のマイルストーンです。"];
  const count=rows.length, best=maxOf(rows.map(e=>e.overall));
  const days=new Set(rows.map(e=>jstDay(e.ts))).size;
  const nextOf=(v,steps)=>steps.find(x=>x>v)??null;
  const lines=[`現在: **${count}本** / ベスト**${best}点** / 活動**${days}日**`];
  const nc=nextOf(count,[5,10,25,50,100,200,500]);
  lines.push(nc?`🎬 本数: あと**${nc-count}本**で${nc}本達成`:"🎬 本数: 500本達成済み🏆");
  const ns=nextOf(best,[60,70,80,85,90,95,100]);
  lines.push(ns?`🎯 スコア: ベストあと**${ns-best}点**で${ns}点台`:"🎯 スコア: 100点達成済み🏆");
  const nd=nextOf(days,[3,7,14,30,60,100,200]);
  lines.push(nd?`📅 継続: あと**${nd-days}日**活動で${nd}日達成`:"📅 継続: 200日達成済み🏆");
  lines.push("次の一手は `/next`、今日の分は `/today`。");
  return lines;
}
async function handleMilestone(env, interaction) {
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[])
    .filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🏁 マイルストーン", milestoneLines(mine).join("\n"), COLOR_GREEN, true);
}

// /calendar: last 28 JST days activity heatmap (count + best per day).
function calendarLines(entries, now=new Date()) {
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const byDay=Object.create(null);
  for(const e of rows){ const d=jstDay(e.ts); (byDay[d]??=[]).push(e); }
  const today=jstDay(now.toISOString());
  const base=new Date(today+"T00:00:00Z").getTime();
  const lines=["直近28日（JST）: ⬜0本 🟩1本 🟦2本 🟪3本以上"];
  for(let w=3;w>=0;w--){
    const cells=[];
    for(let d=6;d>=0;d--){
      const day=new Date(base-(w*7+d)*86400_000).toISOString().slice(0,10);
      const n=(byDay[day]??[]).length;
      cells.push(n===0?"⬜":n===1?"🟩":n===2?"🟦":"🟪");
    }
    const start=new Date(base-(w*7+6)*86400_000).toISOString().slice(5,10);
    lines.push(`${start}週 ${cells.join("")}`);
  }
  const recent=rows.filter(e=>jstDay(e.ts)>=new Date(base-27*86400_000).toISOString().slice(0,10));
  const activeDays=new Set(recent.map(e=>jstDay(e.ts))).size;
  lines.push(`28日で **${recent.length}本** / 活動**${activeDays}日**`+
    (recent.length?` / ベスト**${maxOf(recent.map(e=>e.overall))}点**`:""));
  lines.push("空白を埋めるなら `/today`、継続は `/streak`。");
  return lines;
}
async function handleCalendar(env, interaction) {
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[])
    .filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🗓️ 活動カレンダー", calendarLines(mine).join("\n"), COLOR_BLUE, true);
}

// /export: own history as copyable CSV (latest 30, ephemeral only).
// Fields are sanitized so tags cannot break rows or inject mentions.
function exportLines(entries) {
  const rows=validEntries(entries).filter(e=>jstDay(e.ts))
    .sort((a,b)=>String(b.ts).localeCompare(String(a.ts))).slice(0,30);
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const clean=v=>String(v??"").replace(/[,\r\n"`@]/g," ").trim().slice(0,60);
  const lines=["自分の直近"+rows.length+"本（コピーして表計算に貼れます）","```csv",
    "date,technique,overall,weak_axis,tags"];
  for(const e of rows){
    const tags=Array.isArray(e.tags)?e.tags.map(clean).filter(Boolean).join("/"):"";
    lines.push([jstDay(e.ts),clean(TECH_LABELS[e.technique]??e.technique),
      e.overall,clean(e.weak_axis??""),tags].join(","));
  }
  lines.push("```","全記録は `/find`、推移は `/season`。");
  return lines;
}
async function handleExport(env, interaction) {
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[])
    .filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("⬇️ 記録エクスポート", exportLines(mine).join("\n"), COLOR_BLUE, true);
}

// --- loop14: sessions / peak / volume / recovery (own history only) ---
function dayGroups(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  const by=Object.create(null); for(const e of rows){const d=jstDay(e.ts);(by[d]??=[]).push(e);}
  return {rows,by,days:Object.keys(by).sort()};
}
function sessionLines(entries){
  const {by,days}=dayGroups(entries);
  if(!days.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const lines=["直近7セッション（1日=1セッション）:"];
  for(const d of days.slice(-7).reverse()){
    const es=by[d], avg=es.reduce((a,e)=>a+e.overall,0)/es.length;
    const techs=[...new Set(es.map(e=>TECH_LABELS[e.technique]??e.technique))].slice(0,3).join("・");
    lines.push(`**${d}** ${es.length}本 平均${avg.toFixed(1)}点 ベスト${maxOf(es.map(e=>e.overall))}点（${techs}）`);
  }
  lines.push("日々の空白は `/calendar`、次の一手は `/next`。");
  return lines;
}
async function handleSessions(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎬 セッション履歴", sessionLines(mine).join("\n"), COLOR_BLUE, true);
}
function peakLines(entries){
  const {by,days}=dayGroups(entries);
  if(!days.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  let bestDay=null,bestAvg=-1,mostDay=null,mostN=0;
  for(const d of days){const es=by[d],avg=es.reduce((a,e)=>a+e.overall,0)/es.length;
    if(avg>bestAvg){bestAvg=avg;bestDay=d;} if(es.length>mostN){mostN=es.length;mostDay=d;}}
  const all=days.flatMap(d=>by[d]);
  const top=[...all].sort((a,b)=>b.overall-a.overall)[0];
  return [`🏆 ベストセッション: **${bestDay}** 平均${bestAvg.toFixed(1)}点（${by[bestDay].length}本）`,
    `🔥 最多セッション: **${mostDay}** ${mostN}本`,
    `⭐ 最高の1本: **${top.overall}点** ${TECH_LABELS[top.technique]??top.technique}（${jstDay(top.ts)}）`,
    "再現のコツは `/checklist`、継続は `/streak`。"];
}
async function handlePeak(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🏆 ピーク記録", peakLines(mine).join("\n"), COLOR_GREEN, true);
}
function volumeLines(entries, now=new Date()){
  const {rows}=dayGroups(entries);
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const today=jstDay(now.toISOString()), base=new Date(today+"T00:00:00Z").getTime();
  const lines=["直近4週の練習量（本数）:"];
  for(let w=3;w>=0;w--){
    const from=new Date(base-(w*7+6)*86400_000).toISOString().slice(0,10);
    const to=new Date(base-w*7*86400_000).toISOString().slice(0,10);
    const es=rows.filter(e=>{const d=jstDay(e.ts);return d>=from&&d<=to;});
    const bar="█".repeat(Math.min(20,es.length));
    lines.push(`${from.slice(5)}週 ${bar} ${es.length}本`+(es.length?` 平均${(es.reduce((a,e)=>a+e.overall,0)/es.length).toFixed(1)}点`:""));
  }
  lines.push("量と質の両立は `/plan`、月別は `/season`。");
  return lines;
}
async function handleVolume(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📊 練習量", volumeLines(mine).join("\n"), COLOR_BLUE, true);
}
function recoveryLines(entries, now=new Date()){
  const {rows,days}=dayGroups(entries);
  if(!days.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const today=jstDay(now.toISOString());
  const last=days[days.length-1];
  const gap=Math.round((new Date(today+"T00:00:00Z")-new Date(last+"T00:00:00Z"))/86400_000);
  const last7=rows.filter(e=>jstDay(e.ts)>=new Date(new Date(today+"T00:00:00Z").getTime()-6*86400_000).toISOString().slice(0,10));
  const active7=new Set(last7.map(e=>jstDay(e.ts))).size;
  let advice;
  if(gap>=4) advice="間が空いてる。今日は軽く1本、感覚を取り戻そう（`/warmup`）。";
  else if(active7>=6) advice="直近7日でほぼ毎日。今日は休むか、クイズだけでも十分（`/quiz`）。";
  else if(gap===0) advice="今日すでに記録あり。追加するなら弱点軸を1本だけ（`/drill`）。";
  else advice="いいペース。今日1本撮れば継続が伸びる（`/today`）。";
  return [`最終記録: **${last}**（${gap}日前）`,`直近7日: **${last7.length}本** / 活動**${active7}日**`,advice];
}
async function handleRecovery(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🌿 リカバリー", recoveryLines(mine).join("\n"), COLOR_GREEN, true);
}


// /distribution: own score histogram by decade + median/quartiles.
function distributionLines(entries){
  const rows=validEntries(entries);
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const scores=rows.map(e=>e.overall).sort((a,b)=>a-b);
  const q=p=>scores[Math.min(scores.length-1,Math.floor(p*scores.length))];
  const lines=[`全${scores.length}本 中央値**${q(0.5)}点**（下位25% ${q(0.25)}点 / 上位25% ${q(0.75)}点）`];
  for(let lo=90;lo>=0;lo-=10){
    const n=scores.filter(x=>x>=lo&&(lo===90?x<=100:x<lo+10)).length;
    if(n||lo>=50) lines.push(`${lo}点台 ${"█".repeat(Math.min(20,n))} ${n}本`);
  }
  lines.push("安定度は `/consistency`、予測は `/forecast`。");
  return lines;
}
async function handleDistribution(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📈 スコア分布", distributionLines(mine).join("\n"), COLOR_BLUE, true);
}

// /weekday: own count/average by JST weekday.
function weekdayLines(entries){
  const rows=validEntries(entries);
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const names=["日","月","火","水","木","金","土"];
  const groups=Array.from({length:7},()=>[]);
  for(const e of rows){ const d=jstDay(e.ts); const wd=new Date(d+"T00:00:00Z").getUTCDay(); groups[wd].push(e.overall); }
  const lines=[];
  for(let i=0;i<7;i++){ const g=groups[i]; if(g.length) lines.push(`${names[i]}曜 ${"█".repeat(Math.min(20,g.length))} ${g.length}本 平均${(g.reduce((a,b)=>a+b,0)/g.length).toFixed(1)}点`); }
  const best=groups.map((g,i)=>[g.length?(g.reduce((a,b)=>a+b,0)/g.length):-1,i]).sort((a,b)=>b[0]-a[0])[0];
  lines.push(`一番平均が高いのは**${names[best[1]]}曜**。曜日より継続は \`/streak\`、量は \`/volume\`。`);
  return lines;
}
async function handleWeekday(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📅 曜日別", weekdayLines(mine).join("\n"), COLOR_BLUE, true);
}
// /balance: own technique mix + least-practiced suggestion.
function balanceLines(entries){
  const rows=validEntries(entries).filter(e=>TECH_LABELS[e.technique]);
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const lines=[];
  for(const [tech,label] of Object.entries(TECH_LABELS)){
    const g=rows.filter(e=>e.technique===tech);
    const pct=Math.round(g.length/rows.length*100);
    lines.push(`${label} ${"█".repeat(Math.round(pct/5))} ${g.length}本 (${pct}%)`+(g.length?` 平均${(g.reduce((a,e)=>a+e.overall,0)/g.length).toFixed(1)}点`:""));
  }
  const least=Object.keys(TECH_LABELS).sort((a,b)=>rows.filter(e=>e.technique===a).length-rows.filter(e=>e.technique===b).length)[0];
  lines.push(`一番少ないのは**${TECH_LABELS[least]}**。次の一本は \`/next\` でも確認できる。`);
  return lines;
}
async function handleBalance(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("⚖️ 種目バランス", balanceLines(mine).join("\n"), COLOR_BLUE, true);
}
// /momentum: recent-5 vs previous-5 average + win streak vs own median.
function momentumLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts)).sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<3) return ["記録がまだありません。まず `/analyze` で1本撮ろう（3本以上で勢いが出る）。"];
  const avg=a=>a.reduce((x,e)=>x+e.overall,0)/a.length;
  const recent=rows.slice(-5), prev=rows.slice(-10,-5);
  const lines=[`直近${recent.length}本 平均**${avg(recent).toFixed(1)}点**`];
  if(prev.length) lines.push(`その前${prev.length}本 平均${avg(prev).toFixed(1)}点（差 **${avg(recent)-avg(prev)>=0?"+":""}${(avg(recent)-avg(prev)).toFixed(1)}点**）`);
  const scores=rows.map(e=>e.overall).sort((a,b)=>a-b);
  const median=scores[Math.floor(scores.length/2)];
  let streak=0; for(let i=rows.length-1;i>=0;i--){ if(rows[i].overall>=median) streak++; else break; }
  lines.push(`中央値${median}点以上が**${streak}本連続**中。予測は \`/forecast\`、安定度は \`/consistency\`。`);
  return lines;
}
async function handleMomentum(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🚀 勢い", momentumLines(mine).join("\n"), COLOR_BLUE, true);
}

// /hour: own count/average by JST time-of-day bucket.
function hourLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const buckets=[["早朝(5-9時)",5,9],["午前(9-12時)",9,12],["午後(12-17時)",12,17],["夕方(17-20時)",17,20],["夜(20-24時)",20,24],["深夜(0-5時)",0,5]];
  const lines=[];
  for(const [label,lo,hi] of buckets){
    const g=rows.filter(e=>{const h=new Date(new Date(e.ts).getTime()+9*3600_000).getUTCHours();return h>=lo&&h<hi;});
    if(g.length) lines.push(`${label} ${"█".repeat(Math.min(20,g.length))} ${g.length}本 平均${(g.reduce((a,e)=>a+e.overall,0)/g.length).toFixed(1)}点`);
  }
  lines.push("曜日別は `/weekday`、量は `/volume`。");
  return lines;
}
async function handleHour(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🕐 時間帯別", hourLines(mine).join("\n"), COLOR_BLUE, true);
}

// /focus: weakest-axis frequency across own history.
function focusLines(entries){
  const rows=validEntries(entries).filter(e=>AXIS_LABELS[e.weak_axis]);
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const lines=[`全${rows.length}本で一番弱かった軸の内訳:`];
  const counts=Object.keys(AXIS_LABELS).map(k=>[k,rows.filter(e=>e.weak_axis===k).length]).sort((a,b)=>b[1]-a[1]);
  for(const [k,n] of counts) if(n) lines.push(`${AXIS_LABELS[k]} ${"█".repeat(Math.min(20,n))} ${n}本 (${Math.round(n/rows.length*100)}%)`);
  lines.push(`最優先は**${AXIS_LABELS[counts[0][0]]}**。メニューは \`/drill\`、5軸平均は \`/axis\`。`);
  return lines;
}
async function handleFocus(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎯 弱点集中度", focusLines(mine).join("\n"), COLOR_BLUE, true);
}


// /grade: S/A/B/C/D grade counts + points to next grade from best.
function gradeLines(entries){
  const rows=validEntries(entries);
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const bands=[["S",90],["A",80],["B",70],["C",60],["D",0]];
  const lines=bands.map(([g,lo],i)=>{
    const hi=i?bands[i-1][1]:101;
    const n=rows.filter(e=>e.overall>=lo&&e.overall<hi).length;
    return `${g}（${lo}点〜） ${"█".repeat(Math.min(20,n))} ${n}本`;
  });
  const best=maxOf(rows.map(e=>e.overall));
  const next=[60,70,80,90].find(t=>best<t);
  lines.push(next?`自己ベスト**${best}点**。次のグレードまであと**${next-best}点**。`:`自己ベスト**${best}点**でS到達済み。維持は \`/consistency\`。`);
  return lines;
}
async function handleGrade(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🏅 グレード", gradeLines(mine).join("\n"), COLOR_BLUE, true);
}


// /records: personal best per axis (with date/technique of that clip).
function recordLines(entries){
  const rows=validEntries(entries).filter(e=>e.axes&&typeof e.axes==="object");
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const lines=[];
  for(const [axis,label] of Object.entries(AXIS_LABELS)){
    let best=null;
    for(const e of rows){ const v=e.axes[axis];
      if(Number.isFinite(v)&&(!best||v>best.v)) best={v,e}; }
    if(best) lines.push(`${label} **${Math.round(best.v)}点**（${TECH_LABELS[best.e.technique]??best.e.technique??"-"}${jstDay(best.e.ts)?" "+jstDay(best.e.ts):""}）`);
  }
  if(!lines.length) return ["軸データのある記録がまだありません。"];
  lines.push("総合ベストは `/pb`、弱点頻度は `/focus`。");
  return lines;
}
async function handleRecords(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🏆 軸別自己記録", recordLines(mine).join("\n"), COLOR_BLUE, true);
}


// /improve: improvement rate first-5 vs last-5, overall + per axis.
function improveLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts)).sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<6) return ["記録がまだ少ないです。6本以上で改善率が出る（まず `/analyze`）。"];
  const first=rows.slice(0,5), last=rows.slice(-5);
  const avg=(a,f)=>{const vs=a.map(f).filter(Number.isFinite);return vs.length?vs.reduce((x,y)=>x+y,0)/vs.length:null;};
  const f0=avg(first,e=>e.overall), f1=avg(last,e=>e.overall);
  const lines=[`総合 最初5本平均${f0.toFixed(1)}点 → 直近5本平均**${f1.toFixed(1)}点**（${f1-f0>=0?"+":""}${(f1-f0).toFixed(1)}点）`];
  const deltas=[];
  for(const [axis,label] of Object.entries(AXIS_LABELS)){
    const a=avg(first,e=>e.axes?.[axis]), b=avg(last,e=>e.axes?.[axis]);
    if(a!=null&&b!=null) deltas.push([label,b-a]);
  }
  deltas.sort((a,b)=>b[1]-a[1]);
  for(const [label,d] of deltas) lines.push(`${label} ${d>=0?"+":""}${d.toFixed(1)}点`);
  if(deltas.length) lines.push(`一番伸びたのは**${deltas[0][0]}**。勢いは \`/momentum\`、予測は \`/forecast\`。`);
  return lines;
}
async function handleImprove(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📈 改善率", improveLines(mine).join("\n"), COLOR_BLUE, true);
}

// /tags: own tag frequency + average score per tag.
function tagLines(entries){
  const rows=validEntries(entries);
  const map=new Map();
  for(const e of rows) for(const t of (Array.isArray(e.tags)?e.tags:[])){
    const tag=typeof t==="string"?t.trim().slice(0,40):""; if(!tag) continue;
    const g=map.get(tag)??{n:0,sum:0,best:0}; g.n++; g.sum+=e.overall; g.best=Math.max(g.best,e.overall); map.set(tag,g);
  }
  if(!map.size) return ["タグ付き記録がまだありません。`/analyze` の `tags` に付けると集計される（例: 試合前,膝）。"];
  const lines=[...map.entries()].sort((a,b)=>b[1].n-a[1].n||b[1].sum/b[1].n-a[1].sum/a[1].n).slice(0,12)
    .map(([t,g])=>`#${mdText(t)} ${"█".repeat(Math.min(20,g.n))} ${g.n}本 平均${(g.sum/g.n).toFixed(1)}点 ベスト${g.best}点`);
  lines.push("タグで探すのは `/find`、種目バランスは `/balance`。");
  return lines;
}
async function handleTags(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🏷️ タグ集計", tagLines(mine).join("\n"), COLOR_BLUE, true);
}

// /recent: latest 10 own clips with delta vs previous same-technique clip.
function recentLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts)).sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const lines=[];
  for(let i=rows.length-1;i>=Math.max(0,rows.length-10);i--){
    const e=rows[i];
    let prev=null; for(let j=i-1;j>=0;j--) if(rows[j].technique===e.technique){prev=rows[j];break;}
    const d=prev?`（同種目 前回比 ${e.overall-prev.overall>=0?"+":""}${e.overall-prev.overall}点）`:"";
    const weak=AXIS_LABELS[e.weak_axis]?` 弱点:${AXIS_LABELS[e.weak_axis]}`:"";
    lines.push(`${jstDay(e.ts)} **${TECH_LABELS[e.technique]??e.technique}** ${e.overall}点${d}${weak}`);
  }
  lines.push("直近2本の軸差分は `/compare`、勢いは `/momentum`。");
  return lines;
}
async function handleRecent(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🕘 直近10本", recentLines(mine).join("\n"), COLOR_BLUE, true);
}

// /climb: personal-best update history (when/how much PB rose).
function climbLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts)).sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(!rows.length) return ["記録がまだありません。まず `/analyze` で1本撮ろう。"];
  const events=[]; let best=-1;
  for(const e of rows){ if(e.overall>best){ events.push({e,prev:best}); best=e.overall; } }
  const lines=events.slice(-10).reverse().map(({e,prev})=>
    `${jstDay(e.ts)} **${e.overall}点**（${TECH_LABELS[e.technique]??e.technique}${prev>=0?` +${e.overall-prev}点更新`:" 初記録"}）`);
  lines.unshift(`自己ベスト更新 **${events.length}回** / 現在 **${best}点**（全${rows.length}本中）`);
  if(events.length>1){
    const span=Math.max(1,(new Date(events.at(-1).e.ts)-new Date(events[0].e.ts))/86400_000);
    lines.push(`初記録からベストまで約${Math.round(span)}日で+${best-events[0].e.overall}点。次は \`/goal\`。`);
  }
  return lines;
}
async function handleClimb(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🧗 ベスト更新履歴", climbLines(mine).join("\n"), COLOR_BLUE, true);
}

// /dormant: techniques not filmed recently (or never), longest gap first.
function dormantLines(entries, now=Date.now()){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  const last=Object.create(null);
  for(const e of rows){ const t=new Date(e.ts).getTime();
    if(!last[e.technique]||t>last[e.technique].t) last[e.technique]={t,e}; }
  const lines=Object.keys(TECH_LABELS).map(tech=>{
    const L=last[tech];
    if(!L) return {tech,days:Infinity,line:`**${TECH_LABELS[tech]}** まだ未撮影`};
    const days=Math.floor((now-L.t)/86400_000);
    return {tech,days,line:`**${TECH_LABELS[tech]}** 最終 ${jstDay(L.e.ts)}（${days}日前・${L.e.overall}点）`};
  }).sort((a,b)=>b.days-a.days).map(x=>x.line);
  lines.push("一番空いている種目から撮ると `/balance` も整う。次に撮る1本は `/next`。");
  return lines;
}
async function handleDormant(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("💤 ブランク種目", dormantLines(mine).join("\n"), COLOR_BLUE, true);
}

// /synergy: which axes move together with overall score (Pearson r).
function synergyLines(entries){
  const rows=validEntries(entries).filter(e=>e.axes&&typeof e.axes==="object");
  if(rows.length<6) return ["軸データがまだ少ないです。6本以上で連動が見える（まず `/analyze`）。"];
  const corr=(xs,ys)=>{ const n=xs.length,mx=xs.reduce((a,b)=>a+b,0)/n,my=ys.reduce((a,b)=>a+b,0)/n;
    let num=0,dx=0,dy=0; for(let i=0;i<n;i++){num+=(xs[i]-mx)*(ys[i]-my);dx+=(xs[i]-mx)**2;dy+=(ys[i]-my)**2;}
    return dx&&dy?num/Math.sqrt(dx*dy):0; };
  const out=[];
  for(const [axis,label] of Object.entries(AXIS_LABELS)){
    const pairs=rows.filter(e=>Number.isFinite(e.axes[axis]));
    if(pairs.length>=6) out.push([label,corr(pairs.map(e=>e.axes[axis]),pairs.map(e=>e.overall))]);
  }
  if(!out.length) return ["軸データがまだ少ないです。"];
  out.sort((a,b)=>b[1]-a[1]);
  const lines=out.map(([l,r])=>`${l} r=${r.toFixed(2)} ${"█".repeat(Math.max(0,Math.round(r*10)))}`);
  lines.unshift(`総合点と一緒に伸びている軸（${rows.length}本）:`);
  lines.push(`一番連動するのは**${out[0][0]}**。ここを上げると総合も動きやすい。弱点は \`/focus\`。`);
  return lines;
}
async function handleSynergy(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🔗 軸の連動", synergyLines(mine).join("\n"), COLOR_BLUE, true);
}


// /gap: filming interval stats (days between own clips).
function gapLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts)).sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<2) return ["記録が2本以上で撮影間隔が見える（まず `/analyze`）。"];
  const gaps=[]; for(let i=1;i<rows.length;i++) gaps.push((new Date(rows[i].ts)-new Date(rows[i-1].ts))/86400_000);
  const sorted=[...gaps].sort((a,b)=>a-b);
  const med=sorted[Math.floor(sorted.length/2)], avg=gaps.reduce((a,b)=>a+b,0)/gaps.length;
  const lines=[`撮影間隔 中央値 **${med.toFixed(1)}日** / 平均 ${avg.toFixed(1)}日 / 最長 ${maxOf(gaps).toFixed(1)}日（${rows.length}本）`];
  const recent=gaps.slice(-5).map(g=>g.toFixed(1)).join(" → ");
  lines.push(`直近の間隔（日）: ${recent}`);
  lines.push(med<=2?"いいペース。質は `/consistency` で確認。":med<=5?"週2ペース。あと1本増やすと伸びが見えやすい。":"間隔が空き気味。まず `/today` の1本から。");
  return lines;
}
async function handleGap(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("⏱️ 撮影間隔", gapLines(mine).join("\n"), COLOR_BLUE, true);
}

// /outlier: clips far from own mean (breakthroughs / off days).
function outlierLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  if(rows.length<6) return ["記録が6本以上で外れ値が見える（まず `/analyze`）。"];
  const mean=rows.reduce((a,e)=>a+e.overall,0)/rows.length;
  const sd=Math.sqrt(rows.reduce((a,e)=>a+(e.overall-mean)**2,0)/rows.length)||1;
  const scored=rows.map(e=>({e,z:(e.overall-mean)/sd})).sort((a,b)=>Math.abs(b.z)-Math.abs(a.z));
  const lines=[`平均 ${mean.toFixed(1)}点 / 標準偏差 ${sd.toFixed(1)}点（${rows.length}本）`];
  for(const {e,z} of scored.slice(0,6))
    lines.push(`${z>=0?"🚀":"📉"} ${jstDay(e.ts)} **${TECH_LABELS[e.technique]??e.technique}** ${e.overall}点（平均比 ${e.overall-mean>=0?"+":""}${(e.overall-mean).toFixed(0)}点）`);
  lines.push("🚀の日を再現できるとベストが伸びる。📉は撮影条件も疑う（`/recent`）。");
  return lines;
}
async function handleOutlier(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎯 外れ値クリップ", outlierLines(mine).join("\n"), COLOR_BLUE, true);
}

// /range: per-technique score quartiles (min/Q1/median/Q3/max).
// Quartiles resist one lucky clip better than mean/best alone.
function rangeLines(entries){
  const rows=validEntries(entries).filter(e=>TECH_LABELS[e.technique]);
  const by=Object.create(null); for(const e of rows)(by[e.technique]??=[]).push(e.overall);
  const techs=Object.entries(by).filter(([,v])=>v.length>=3);
  if(!techs.length) return ["同じ種目3本以上でスコア範囲が見える（まず `/analyze`）。"];
  const q=(sorted,p)=>sorted[Math.min(sorted.length-1,Math.floor(p*sorted.length))];
  const lines=["種目ごとのスコア範囲（下位25%〜上位25%が実力帯）:"];
  for(const [tech,vals] of techs.sort((a,b)=>b[1].length-a[1].length)){
    const s=[...vals].sort((a,b)=>a-b);
    lines.push(`**${TECH_LABELS[tech]}** ${s[0]}–${s.at(-1)}点 / 実力帯 ${q(s,.25)}–${q(s,.75)}点 / 中央値 ${q(s,.5)}点（${s.length}本）`);
  }
  lines.push("実力帯の下限を上げるのが安定への近道。安定度は `/consistency`。");
  return lines;
}
async function handleRange(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📏 スコア範囲", rangeLines(mine).join("\n"), COLOR_BLUE, true);
}

// /comeback: score change after a >=7 day filming gap vs the clip
// before the gap. Shows whether rest helps or rusts this user.
function comebackLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  const events=[];
  for(let i=1;i<rows.length;i++){
    const gap=(new Date(rows[i].ts)-new Date(rows[i-1].ts))/86400_000;
    if(gap>=7) events.push({gap:Math.round(gap),before:rows[i-1],after:rows[i],
      delta:rows[i].overall-rows[i-1].overall});
  }
  if(!events.length) return ["7日以上のブランク明け記録がまだありません。空いたら次で見える。"];
  const avg=events.reduce((a,e)=>a+e.delta,0)/events.length;
  const lines=[`ブランク明け（7日以上）${events.length}回 / 平均 ${avg>=0?"+":""}${avg.toFixed(1)}点`];
  for(const e of events.slice(-5))
    lines.push(`${jstDay(e.after.ts)} ${e.gap}日ぶり **${TECH_LABELS[e.after.technique]??e.after.technique}** ${e.before.overall}→${e.after.overall}点（${e.delta>=0?"+":""}${e.delta}）`);
  lines.push(avg>=0?"休み明けは悪くない。間隔は `/gap`、休み方は `/recovery`。":"休み明けに落ちやすい。短くても週2本が効く（`/plan`）。");
  return lines;
}
async function handleComeback(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🔙 ブランク明け", comebackLines(mine).join("\n"), COLOR_BLUE, true);
}


// /plateau: is the recent trend flat? Slope of last 8 clips.
function plateauLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts)).sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<6) return ["記録が6本以上で停滞判定が見える（まず `/analyze`）。"];
  const recent=rows.slice(-8), n=recent.length;
  const mx=(n-1)/2, my=recent.reduce((a,e)=>a+e.overall,0)/n;
  let num=0,den=0; recent.forEach((e,i)=>{num+=(i-mx)*(e.overall-my);den+=(i-mx)**2;});
  const slope=den?num/den:0;
  const verdict=slope>=0.8?"📈 上昇中":slope<=-0.8?"📉 下降気味":"➡️ 停滞気味";
  return [`直近${n}本の傾き **${slope>=0?"+":""}${slope.toFixed(2)}点/本** ${verdict}（平均${my.toFixed(1)}点）`,
    slope>=0.8?"この調子。弱点軸は `/axis`。":slope<=-0.8?"撮影条件と疲労を疑う。`/recovery` と `/recent`。":"刺激を変える: 種目を替える（`/dormant`）かドリル変更（`/drill`）。"];
}
async function handlePlateau(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🧱 停滞判定", plateauLines(mine).join("\n"), COLOR_BLUE, true);
}
// /firstlast: first 3 vs latest 3 average per technique.
function firstlastLines(entries){
  const rows=validEntries(entries).filter(e=>TECH_LABELS[e.technique]&&jstDay(e.ts)).sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  const by=Object.create(null); for(const e of rows)(by[e.technique]??=[]).push(e.overall);
  const techs=Object.entries(by).filter(([,v])=>v.length>=4);
  if(!techs.length) return ["同じ種目4本以上で初回→直近の伸びが見える（まず `/analyze`）。"];
  const avg=v=>v.reduce((a,b)=>a+b,0)/v.length;
  const lines=["種目ごとの初回3本平均 → 直近3本平均:"];
  for(const [tech,vals] of techs.sort((a,b)=>b[1].length-a[1].length)){
    const first=avg(vals.slice(0,3)), last=avg(vals.slice(-3)), d=last-first;
    lines.push(`**${TECH_LABELS[tech]}** ${first.toFixed(1)} → ${last.toFixed(1)}点（${d>=0?"+":""}${d.toFixed(1)}、${vals.length}本）`);
  }
  lines.push("伸びが小さい種目は `/plan` で重点化。");
  return lines;
}
async function handleFirstlast(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🌱 初回→直近", firstlastLines(mine).join("\n"), COLOR_BLUE, true);
}
// /variety: technique diversity (Shannon entropy, effective count).
function varietyLines(entries){
  const rows=validEntries(entries).filter(e=>TECH_LABELS[e.technique]);
  if(rows.length<4) return ["記録が4本以上で種目の多様性が見える（まず `/analyze`）。"];
  const by=Object.create(null); for(const e of rows) by[e.technique]=(by[e.technique]??0)+1;
  let h=0; for(const c of Object.values(by)){const p=c/rows.length; h-=p*Math.log(p);}
  const eff=Math.exp(h), kinds=Object.keys(by).length;
  const lines=[`撮影${rows.length}本 / ${kinds}種目 / 実効種目数 **${eff.toFixed(1)}**（偏りが少ないほど種目数に近づく）`];
  for(const [tech,c] of Object.entries(by).sort((a,b)=>b[1]-a[1]))
    lines.push(`**${TECH_LABELS[tech]}** ${c}本（${Math.round(c/rows.length*100)}%）`);
  lines.push(eff>=kinds*0.8?"バランス良好。":"偏りあり。手薄な種目は `/dormant` / `/balance`。");
  return lines;
}
async function handleVariety(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎨 種目の多様性", varietyLines(mine).join("\n"), COLOR_BLUE, true);
}
// /percentile: own best vs all users' bests (anonymous percentile).
function percentileLines(entries, uid, settings){
  const rows=validEntries(entries);
  const best=Object.create(null); for(const e of rows){ if(!e.user_id) continue;
    if(e.reliability==="低") continue;
    // Respect leaderboard opt-out for others (self always counted).
    if(e.user_id!==uid && leaderboardOptedOut(settings, e.user_id)) continue;
    if(best[e.user_id]==null||e.overall>best[e.user_id]) best[e.user_id]=e.overall; }
  const vals=Object.values(best);
  if(best[uid]==null) return ["まず `/analyze` で1本撮ると順位が見える。"];
  if(vals.length<2) return [`自己ベスト **${best[uid]}点**。他の人の記録が増えると百分位が見える。`];
  const below=vals.filter(v=>v<best[uid]).length;
  const pct=Math.round(below/(vals.length-1)*100);
  return [`自己ベスト **${best[uid]}点** は参加者${vals.length}人中 上位 **${100-pct}%** 圏（下から${pct}パーセンタイル）`,
    "名前は出さない集計。順位表は `/leaderboard`（掲載ONの人のみ）。"];
}
async function handlePercentile(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  return embedReply("🏅 自分の位置", percentileLines(Array.isArray(entries)?entries:[], userId(interaction), await fetchUserSettings(env)).join("\n"), COLOR_BLUE, true);
}


// /efficiency: score gain per clip and per week since first clip.
function efficiencyLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts)).sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<4) return ["記録が4本以上で効率が見える（まず `/analyze`）。"];
  const avg=v=>v.reduce((a,e)=>a+e.overall,0)/v.length;
  const gain=avg(rows.slice(-3))-avg(rows.slice(0,3));
  const weeks=Math.max(1,(new Date(rows.at(-1).ts)-new Date(rows[0].ts))/604800_000);
  return [`初回3本→直近3本 **${gain>=0?"+":""}${gain.toFixed(1)}点**（${rows.length}本 / ${weeks.toFixed(1)}週間）`,
    `1本あたり **${(gain/rows.length>=0?"+":"")}${(gain/rows.length).toFixed(2)}点** / 1週間あたり **${(gain/weeks>=0?"+":"")}${(gain/weeks).toFixed(1)}点**`,
    gain>0?"伸びてる。停滞判定は `/plateau`。":"伸びが止まってる。刺激変更は `/drill` / `/dormant`。"];
}
async function handleEfficiency(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("⚡ 伸びの効率", efficiencyLines(mine).join("\n"), COLOR_BLUE, true);
}


// /heatmap: weekday x time-band filming counts (JST).
function heatmapLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  if(rows.length<4) return ["記録が4本以上でヒートマップが見える（まず `/analyze`）。"];
  const bands=["深夜","朝","昼","夕","夜"]; const grid=Array.from({length:7},()=>[0,0,0,0,0]);
  for(const e of rows){ const d=new Date(new Date(e.ts).getTime()+9*3600_000);
    const h=d.getUTCHours(); const b=h<5?0:h<11?1:h<15?2:h<19?3:4;
    grid[d.getUTCDay()][b]++; }
  const days=["日","月","火","水","木","金","土"]; const max=Math.max(1,...grid.flat());
  const cell=v=>v===0?"・":v>=max*0.75?"█":v>=max*0.4?"▓":"░";
  const lines=["　　"+bands.join(" ")];
  for(let i=0;i<7;i++) lines.push(`${days[i]}曜 ${grid[i].map(cell).join("　")} (${grid[i].reduce((a,b)=>a+b,0)}本)`);
  let bi=0,bj=0; grid.forEach((r,i)=>r.forEach((v,j)=>{if(v>grid[bi][bj]){bi=i;bj=j;}}));
  lines.push(`最多は **${days[bi]}曜・${bands[bj]}**（${grid[bi][bj]}本）。空き枠に1本足すと継続しやすい。`);
  return lines;
}
async function handleHeatmap(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🗓️ 撮影ヒートマップ", heatmapLines(mine).join("\n"), COLOR_BLUE, true);
}


// /volatility: clip-to-clip score swings, recent vs earlier.
function volatilityLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts)).sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<6) return ["記録が6本以上で振れ幅が見える（まず `/analyze`）。"];
  const swings=v=>{const d=[];for(let i=1;i<v.length;i++)d.push(Math.abs(v[i].overall-v[i-1].overall));
    return d.reduce((a,b)=>a+b,0)/d.length;};
  const half=Math.floor(rows.length/2);
  const early=swings(rows.slice(0,half+1)), recent=swings(rows.slice(half));
  const floor=Math.min(...rows.slice(-5).map(e=>e.overall));
  return [`1本ごとの振れ幅: 前半 **±${early.toFixed(1)}点** → 直近 **±${recent.toFixed(1)}点**`,
    `直近5本の最低（床）: **${floor}点**`,
    recent<early?"振れが小さくなってる＝再現性が上がってる。":"振れが大きい。撮影条件をそろえると比較しやすい（`/checklist`）。"];
}
async function handleVolatility(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎢 スコアの振れ幅", volatilityLines(mine).join("\n"), COLOR_BLUE, true);
}


// /bestday: best filming days by average score (2+ clips).
function bestdayLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  if(rows.length<4) return ["記録が4本以上でベストデーが見える（まず `/analyze`）。"];
  const byDay=Object.create(null); for(const e of rows)(byDay[jstDay(e.ts)]??=[]).push(e.overall);
  const days=Object.entries(byDay).filter(([,v])=>v.length>=2)
    .map(([d,v])=>[d,v.reduce((a,b)=>a+b,0)/v.length,v.length,Math.max(...v)])
    .sort((a,b)=>b[1]-a[1]).slice(0,3);
  if(!days.length) return ["同じ日に2本以上撮った日がまだない。1日2本で比較できる。"];
  return days.map(([d,avg,n,best],i)=>`${i+1}. **${d}** 平均${avg.toFixed(1)}点（${n}本・最高${best}点）`)
    .concat(["調子のいい日の条件（時間帯・種目）を `/heatmap` `/recent` で振り返ると再現しやすい。"]);
}
async function handleBestday(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🌟 ベストデー", bestdayLines(mine).join("\n"), COLOR_BLUE, true);
}


// /axisgap: strongest vs weakest axis gap, recent vs earlier.
function axisgapLines(entries){
  const rows=validEntries(entries).filter(e=>e.axes&&typeof e.axes==="object"&&jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<6) return ["軸データ付き記録が6本以上で軸ギャップが見える。"];
  const gapOf=v=>{const m=Object.create(null);for(const e of v)for(const [ax,x] of Object.entries(e.axes))
      if(Number.isFinite(x))(m[ax]??=[]).push(x);
    const av=Object.entries(m).map(([ax,xs])=>[ax,xs.reduce((a,b)=>a+b,0)/xs.length]).sort((a,b)=>a[1]-b[1]);
    return av.length>=2?{weak:av[0],strong:av.at(-1),gap:av.at(-1)[1]-av[0][1]}:null;};
  const half=Math.floor(rows.length/2);
  const early=gapOf(rows.slice(0,half)), recent=gapOf(rows.slice(half));
  if(!early||!recent) return ["軸データが足りない。"];
  return [`軸ギャップ（最強−最弱）: 前半 **${early.gap.toFixed(1)}点** → 直近 **${recent.gap.toFixed(1)}点**`,
    `直近の最弱 **${AXIS_LABELS[recent.weak[0]]??recent.weak[0]} ${recent.weak[1].toFixed(0)}点** / 最強 **${AXIS_LABELS[recent.strong[0]]??recent.strong[0]} ${recent.strong[1].toFixed(0)}点**`,
    recent.gap<early.gap?"バランスが良くなってる。":"弱点が置いていかれてる。`/focus` で集中先を確認。"];
}
async function handleAxisgap(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("⚖️ 軸ギャップ", axisgapLines(mine).join("\n"), COLOR_BLUE, true);
}

// /depth: score by position within the day's session (warm-up/fatigue).
function depthLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<6) return ["記録が6本以上でセッション内の位置が見える（まず `/analyze`）。"];
  const buckets=[[],[],[]]; const seen=Object.create(null);
  for(const e of rows){ const d=jstDay(e.ts); const i=seen[d]=(seen[d]??0)+1;
    buckets[i===1?0:i<=3?1:2].push(e.overall); }
  if(!buckets[1].length&&!buckets[2].length)
    return ["同じ日に2本以上撮った日がまだない。1日複数本でウォームアップ効果が見える。"];
  const labels=["1本目","2〜3本目","4本目以降"];
  const lines=buckets.map((v,i)=>v.length?
    `${labels[i]}: 平均 **${(v.reduce((a,b)=>a+b,0)/v.length).toFixed(1)}点**（${v.length}本）`:null).filter(Boolean);
  const avg=v=>v.reduce((a,b)=>a+b,0)/v.length;
  if(buckets[0].length&&buckets[2].length)
    lines.push(avg(buckets[2])>=avg(buckets[0])?
      "後半も落ちてない。持久力か集中が持ってる。":
      "4本目以降で落ちてる。疲労サインかも。休憩を挟むか本数を絞ると質が上がる。");
  else if(buckets[0].length&&buckets[1].length)
    lines.push(avg(buckets[1])>avg(buckets[0])?
      "2本目以降で上がってる＝ウォームアップが効いてる。1本目は捨て撮りでOK。":
      "1本目が一番いい。集中が最初にピーク。");
  return lines;
}
async function handleDepth(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🔁 セッション内の位置", depthLines(mine).join("\n"), COLOR_BLUE, true);
}


// /weekend: weekend vs weekday filming quality (JST).
function weekendLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  if(rows.length<4) return ["記録が4本以上で平日/週末の差が見える（まず `/analyze`）。"];
  const groups={weekday:[],weekend:[]};
  for(const e of rows){ const d=new Date(new Date(e.ts).getTime()+9*3600_000);
    groups[[0,6].includes(d.getUTCDay())?"weekend":"weekday"].push(e.overall); }
  if(!groups.weekday.length||!groups.weekend.length)
    return ["平日と週末の両方に記録があると比較できる。"];
  const stat=v=>`平均 **${(v.reduce((a,b)=>a+b,0)/v.length).toFixed(1)}点**（${v.length}本・最高${maxOf(v)}点）`;
  const diff=(groups.weekend.reduce((a,b)=>a+b,0)/groups.weekend.length)-
             (groups.weekday.reduce((a,b)=>a+b,0)/groups.weekday.length);
  return [`平日: ${stat(groups.weekday)}`,`週末: ${stat(groups.weekend)}`,
    Math.abs(diff)<2?"平日/週末で差は小さい。":
    diff>0?"週末の方が調子いい。時間に余裕がある日にベストを狙える。":
           "平日の方が調子いい。短時間集中が合ってるかも。"];
}
async function handleWeekend(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📅 平日 vs 週末", weekendLines(mine).join("\n"), COLOR_BLUE, true);
}

// /ceiling: top-3 average (ceiling) vs median (usual level).
function ceilingLines(entries){
  const rows=validEntries(entries);
  if(rows.length<6) return ["記録が6本以上で天井と普段の差が見える（まず `/analyze`）。"];
  const sorted=rows.map(e=>e.overall).sort((a,b)=>a-b);
  const top3=sorted.slice(-3);
  const ceiling=top3.reduce((a,b)=>a+b,0)/3;
  const median=sorted.length%2?sorted[(sorted.length-1)/2]:
    (sorted[sorted.length/2-1]+sorted[sorted.length/2])/2;
  const gap=ceiling-median;
  return [`天井（上位3本平均）: **${ceiling.toFixed(1)}点**`,
    `普段（中央値）: **${median.toFixed(1)}点** / 差 **${gap.toFixed(1)}点**`,
    gap<=5?"普段から天井近くで安定してる。次は天井自体を上げる段階。":
    gap<=12?"いい日の再現が課題。ベスト日の条件を `/bestday` で確認。":
            "波が大きい。天井は高いので、撮影条件と体調の記録（タグ）で再現条件を探せる。"];
}
async function handleCeiling(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🚀 天井と普段", ceilingLines(mine).join("\n"), COLOR_BLUE, true);
}


// /peakwindow: best / worst / latest rolling-5 average (form window).
function peakwindowLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<8) return ["記録が8本以上で5本移動平均のピーク期が見える（まず `/analyze`）。"];
  const wins=[];
  for(let i=0;i+5<=rows.length;i++){
    const v=rows.slice(i,i+5);
    wins.push({avg:v.reduce((a,e)=>a+e.overall,0)/5,
      from:jstDay(v[0].ts),to:jstDay(v[4].ts)}); }
  const best=wins.reduce((a,w)=>w.avg>a.avg?w:a);
  const worst=wins.reduce((a,w)=>w.avg<a.avg?w:a);
  const latest=wins.at(-1);
  const gap=best.avg-latest.avg;
  return [`ピーク期（5本平均）: **${best.avg.toFixed(1)}点**（${best.from}〜${best.to}）`,
    `直近5本平均: **${latest.avg.toFixed(1)}点** / 最低期 **${worst.avg.toFixed(1)}点**（${worst.from}〜${worst.to}）`,
    gap<=2?"今がほぼピーク期。この条件をタグで残すと再現しやすい。":
    gap<=8?"ピーク期まであと少し。ベスト日の条件を `/bestday` で確認。":
            "ピーク期から離れてる。`/comeback`・`/gap` で間隔の影響も確認。"];
}
async function handlePeakwindow(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🏔️ ピーク期", peakwindowLines(mine).join("\n"), COLOR_BLUE, true);
}

// /rhythm: regularity of filming intervals (CV of gaps in days).
function rhythmLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<6) return ["記録が6本以上で撮影リズムの規則性が見える（まず `/analyze`）。"];
  const gaps=[];
  for(let i=1;i<rows.length;i++)
    gaps.push((new Date(rows[i].ts)-new Date(rows[i-1].ts))/86400_000);
  const mean=gaps.reduce((a,b)=>a+b,0)/gaps.length;
  if(!(mean>0)) return ["撮影間隔を計算できない（同じ時刻の記録だけ）。"];
  const sd=Math.sqrt(gaps.reduce((a,g)=>a+(g-mean)**2,0)/gaps.length);
  const cv=sd/mean;
  const sorted=[...gaps].sort((a,b)=>a-b);
  const median=sorted.length%2?sorted[(sorted.length-1)/2]:
    (sorted[sorted.length/2-1]+sorted[sorted.length/2])/2;
  return [`撮影間隔: 中央値 **${median.toFixed(1)}日** / 平均 ${mean.toFixed(1)}日（${rows.length}本）`,
    `ばらつき（変動係数）: **${cv.toFixed(2)}**`,
    cv<0.6?"かなり規則的。習慣化できてる。":
    cv<1.2?"だいたい一定ペース。曜日を固定するともっと安定する。":
           "間隔がバラバラ。まとめ撮り型かも。短くても定期的に撮ると伸びが測りやすい。"];
}
async function handleRhythm(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🥁 撮影リズム", rhythmLines(mine).join("\n"), COLOR_BLUE, true);
}


// /weaktrend: is the weakest axis actually improving? Per-axis
// first-half vs recent-half averages, weakest recent axis first.
function weaktrendLines(entries){
  const rows=validEntries(entries).filter(e=>e.axes&&typeof e.axes==="object"&&jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<8) return ["軸データ付き記録が8本以上で弱点軸の推移が見える。"];
  const half=Math.floor(rows.length/2);
  const avgOf=(v,ax)=>{const xs=v.map(e=>e.axes[ax]).filter(Number.isFinite);
    return xs.length>=3?xs.reduce((a,b)=>a+b,0)/xs.length:null;};
  const axes=[...new Set(rows.flatMap(e=>Object.keys(e.axes)))];
  const stats=axes.map(ax=>({ax,early:avgOf(rows.slice(0,half),ax),
    recent:avgOf(rows.slice(half),ax)}))
    .filter(x=>x.early!==null&&x.recent!==null)
    .sort((a,b)=>a.recent-b.recent);
  if(!stats.length) return ["軸データが足りない。"];
  const lines=stats.slice(0,3).map(x=>{
    const d=x.recent-x.early;
    return `${AXIS_LABELS[x.ax]??x.ax}: ${x.early.toFixed(0)}→**${x.recent.toFixed(0)}点**（${d>=0?"+":""}${d.toFixed(1)}）`;});
  const w=stats[0], d=w.recent-w.early;
  lines.push(d>=3?"一番弱い軸も伸びてる。底上げが進んでる。":
    d<=-3?"弱点軸が後退してる。`/drill` でその軸のメニューを優先。":
          "弱点軸は横ばい。`/focus` と合わせて集中先を決めると動きやすい。");
  return lines;
}
async function handleWeaktrend(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📉 弱点軸の推移", weaktrendLines(mine).join("\n"), COLOR_BLUE, true);
}


// /drought: days since the last personal-best update, per technique.
// A long drought with regular filming means plateau; with no filming
// it just means no chances, so filming count since PB is shown too.
function droughtLines(entries, now = new Date()){
  const rows=validEntries(entries).filter(e=>e.technique&&jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<3) return ["記録が3本以上でベスト更新からの日数が見える（まず `/analyze`）。"];
  const byTech=Object.create(null);
  for(const e of rows){ (byTech[e.technique]??=[]).push(e); }
  const stats=Object.entries(byTech).map(([tech,v])=>{
    let best=-1, pb=v[0];
    for(const e of v){ if(e.overall>best){best=e.overall;pb=e;} }
    const days=Math.max(0,Math.floor((now-new Date(pb.ts))/86400_000));
    const since=v.filter(e=>new Date(e.ts)>new Date(pb.ts)).length;
    return {tech,best,days,since,day:jstDay(pb.ts)};
  }).sort((a,b)=>b.days-a.days);
  const lines=stats.map(x=>
    `${TECH_LABELS[x.tech]??x.tech}: ベスト **${x.best.toFixed(0)}点**（${x.day}）から **${x.days}日**・その後${x.since}本`);
  const worst=stats[0];
  lines.push(worst.days<=7?"最近ベスト更新できてる。勢いがある。":
    worst.since>=5?"撮ってるのに更新できてない種目がある。`/plateau` と `/drill` で刺激を変えよう。":
    worst.days>=30?"しばらくベスト更新の機会自体が少ない。まず撮る本数を増やそう。":
                 "更新間隔は普通。`/next` で次に撮る種目を確認。");
  return lines;
}
async function handleDrought(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🌵 ベスト更新からの日数", droughtLines(mine).join("\n"), COLOR_BLUE, true);
}

// /sessionbest: best score of each filming day; daily-best trend is
// less noisy than every clip (warm-up clips drag averages down).
function sessionbestLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  const byDay=Object.create(null);
  for(const e of rows){ const d=jstDay(e.ts);
    if(!byDay[d]||e.overall>byDay[d].best) byDay[d]={best:e.overall,count:(byDay[d]?.count??0)+1};
    else byDay[d].count++; }
  const days=Object.entries(byDay).sort((a,b)=>a[0]<b[0]?-1:1);
  if(days.length<4) return ["撮影日が4日以上で日別ベストの推移が見える（まず `/analyze`）。"];
  const recent=days.slice(-7);
  const lines=recent.map(([d,v])=>`${d}: ベスト **${v.best.toFixed(0)}点**（${v.count}本）`);
  const half=Math.floor(days.length/2);
  const avg=v=>v.reduce((a,[,x])=>a+x.best,0)/v.length;
  const early=avg(days.slice(0,half)), late=avg(days.slice(half)), d=late-early;
  lines.push(`日別ベスト平均: 前半 ${early.toFixed(1)}点 → 直近 **${late.toFixed(1)}点**（${d>=0?"+":""}${d.toFixed(1)}）`);
  lines.push(d>=3?"その日の最高到達点が上がってる。":
    d<=-3?"日別ベストが下がってる。`/recovery` で休み方も確認。":
          "日別ベストは横ばい。`/ceiling` で天井との差を確認。");
  return lines;
}
async function handleSessionbest(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📅 日別ベスト", sessionbestLines(mine).join("\n"), COLOR_BLUE, true);
}


// /techgap: strongest vs weakest technique (average, >=3 clips each).
// A big gap usually means practice allocation, not talent.
function techgapLines(entries){
  const rows=validEntries(entries).filter(e=>e.technique);
  const byTech=Object.create(null);
  for(const e of rows){ (byTech[e.technique]??=[]).push(e.overall); }
  const stats=Object.entries(byTech).filter(([,v])=>v.length>=3)
    .map(([tech,v])=>({tech,n:v.length,
      avg:v.reduce((a,b)=>a+b,0)/v.length,best:maxOf(v)}))
    .sort((a,b)=>b.avg-a.avg);
  if(stats.length<2) return ["3本以上撮った種目が2つ以上で種目間ギャップが見える。"];
  const lines=stats.map(x=>
    `${TECH_LABELS[x.tech]??x.tech}: 平均 **${x.avg.toFixed(1)}点** / ベスト ${x.best.toFixed(0)}点（${x.n}本）`);
  const gap=stats[0].avg-stats.at(-1).avg;
  lines.push(`最強−最弱の差: **${gap.toFixed(1)}点**`);
  lines.push(gap<=8?"種目間の差は小さい。バランスよく伸びてる。":
    gap<=18?"弱い種目を週1回固定で撮ると差が縮みやすい。`/dormant` も確認。":
            "差が大きい。弱い種目は撮影本数自体が少ないかも。`/balance` で配分を確認。");
  return lines;
}
async function handleTechgap(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("⚖️ 種目間ギャップ", techgapLines(mine).join("\n"), COLOR_BLUE, true);
}


// /quality: capture reliability mix + mean detection rate. Scores
// from low-reliability clips are noisier, so a rising low share is
// a filming problem to fix before reading score trends.
function qualityLines(entries){
  const rows=validEntries(entries);
  if(rows.length<3) return ["記録が3本以上で撮影品質の内訳が見える（まず `/analyze`）。"];
  const counts={"高":0,"中":0,"低":0};
  let unknown=0; const rates=[];
  for(const e of rows){
    if(Object.hasOwn(counts,e.reliability)) counts[e.reliability]++; else unknown++;
    const r=typeof e.detection_rate==="number"?e.detection_rate:NaN;
    if(Number.isFinite(r)&&r>=0&&r<=1) rates.push(r);
  }
  const lines=[`信頼度: 高 **${counts["高"]}本** / 中 ${counts["中"]}本 / 低 ${counts["低"]}本`+
    (unknown?` / 不明 ${unknown}本`:"")];
  if(rates.length) lines.push(`骨格検出率 平均 **${(100*rates.reduce((a,b)=>a+b,0)/rates.length).toFixed(0)}%**（${rates.length}本）`);
  const lowShare=counts["低"]/rows.length;
  lines.push(lowShare>=0.3?"⚠️ 信頼度「低」が多い。全身が大きく入る距離・明るさ・横〜斜め45度を `/checklist` で確認。":
    lowShare>0?"撮影条件はおおむね安定。低信頼度の本は点数の±を大きく見て。":
               "撮影品質は安定してる。点数の推移をそのまま読める。");
  return lines;
}
async function handleQuality(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎥 撮影品質", qualityLines(mine).join("\n"), COLOR_BLUE, true);
}

// /coverage: share of clips where each axis reaches 70+. Averages
// hide how often an axis is actually "there"; coverage shows it.
function coverageLines(entries){
  const rows=validEntries(entries).filter(e=>e.axes&&typeof e.axes==="object");
  if(rows.length<5) return ["軸データのある記録が5本以上でカバー率が見える（まず `/analyze`）。"];
  const stats=Object.entries(AXIS_LABELS).map(([axis,label])=>{
    const vals=rows.map(e=>typeof e.axes[axis]==="number"?e.axes[axis]:NaN).filter(v=>Number.isFinite(v)&&v>=0&&v<=100);
    const hit=vals.filter(v=>v>=70).length;
    return {label,n:vals.length,rate:vals.length?hit/vals.length:0};
  }).filter(x=>x.n>=5).sort((a,b)=>b.rate-a.rate);
  if(!stats.length) return ["軸データがまだ足りない（まず `/analyze`）。"];
  const lines=stats.map(x=>`${x.label}: 70点以上 **${Math.round(100*x.rate)}%**（${x.n}本）`);
  const worst=stats.at(-1);
  lines.push(worst.rate>=0.7?"全軸で安定して70点以上が出てる。次は天井上げ（`/ceiling`）。":
    `一番出にくいのは **${worst.label}**。平均より「出る回数」を増やす意識で \`/drill\`。`);
  return lines;
}
async function handleCoverage(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🧩 軸カバー率（70点以上）", coverageLines(mine).join("\n"), COLOR_BLUE, true);
}


// /metrics: raw form metrics (head-up, knee angle, dribble tempo)
// first-half vs recent. Axis scores compress these; the raw trend
// shows which physical quantity actually moved.
const METRIC_LABELS={look_up_ratio:["ヘッドアップ率","%",100],
  avg_knee_angle:["平均膝角","°",1],dribble_hz:["ドリブル頻度","Hz",1],
  weight_transfer_vel:["体重移動速度","",1],quick_release_ms:["リリース時間","ms",1]};
function metricsLines(entries){
  const rows=validEntries(entries).filter(e=>e.summary&&typeof e.summary==="object")
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<6) return ["指標データのある記録が6本以上で生指標の推移が見える（まず `/analyze`）。"];
  const half=Math.floor(rows.length/2), lines=[];
  for(const [key,[label,unit,scale]] of Object.entries(METRIC_LABELS)){
    const vals=rows.map(e=>typeof e.summary[key]==="number"?e.summary[key]:NaN);
    const early=vals.slice(0,half).filter(Number.isFinite);
    const late=vals.slice(half).filter(Number.isFinite);
    if(early.length<3||late.length<3) continue;
    const avg=v=>v.reduce((a,b)=>a+b,0)/v.length*scale;
    const a=avg(early), b=avg(late);
    lines.push(`${label}: ${a.toFixed(scale===100?0:1)}${unit} → **${b.toFixed(scale===100?0:1)}${unit}**`);
  }
  if(!lines.length) return ["生指標がまだ足りない（まず `/analyze`）。"];
  lines.push("膝角は小さいほど深い姿勢、リリース時間は短いほどクイック。軸の内訳は `/axis`。");
  return lines;
}
async function handleMetrics(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📐 生指標の推移", metricsLines(mine).join("\n"), COLOR_BLUE, true);
}

// /genremix: what share of filming goes to each genre. Technique
// balance (/balance) is finer; genre mix shows training intent.
function genremixLines(entries){
  const rows=validEntries(entries).filter(e=>typeof e.genre==="string"
    &&/^[a-z0-9_-]{1,40}$/.test(e.genre));
  if(rows.length<5) return ["記録が5本以上でジャンル配分が見える（まず `/analyze`）。"];
  const by=Object.create(null);
  for(const e of rows){ (by[e.genre]??=[]).push(e.overall); }
  const stats=Object.entries(by).map(([g,v])=>({g,n:v.length,
    share:v.length/rows.length,avg:v.reduce((a,b)=>a+b,0)/v.length}))
    .sort((a,b)=>b.n-a.n);
  const lines=stats.map(x=>`${GENRE_LABELS[x.g]??x.g}: **${Math.round(100*x.share)}%**（${x.n}本・平均${x.avg.toFixed(1)}点）`);
  const top=stats[0];
  lines.push(top.share>=0.7?`「${GENRE_LABELS[top.g]??top.g}」に偏ってる。週1回は別ジャンルを混ぜると全体が伸びやすい。`:
             "ジャンル配分はバランス取れてる。種目別の偏りは `/balance`。");
  return lines;
}
async function handleGenremix(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎛️ ジャンル配分", genremixLines(mine).join("\n"), COLOR_BLUE, true);
}

// /promix: which comparison target (auto/template/custom/none) the
// clips used. Custom-pro clips score against a different reference,
// so mixing modes makes raw trend reading misleading.
const PROMODE_LABELS={auto:"自動（内蔵プロ）",template:"テンプレート指定",
  custom:"自前プロ",none:"比較なし",unknown:"不明"};
function promixLines(entries){
  const rows=validEntries(entries);
  if(rows.length<5) return ["記録が5本以上で比較対象の配分が見える（まず `/analyze`）。"];
  const by=Object.create(null);
  for(const e of rows){ const m=Object.hasOwn(PROMODE_LABELS,e.pro_mode)?e.pro_mode:(e.pro_mode?"unknown":"none");
    (by[m]??=[]).push(e.overall); }
  const stats=Object.entries(by).map(([m,v])=>({m,n:v.length,
    share:v.length/rows.length,avg:v.reduce((a,b)=>a+b,0)/v.length}))
    .sort((a,b)=>b.n-a.n);
  const lines=stats.map(x=>`${PROMODE_LABELS[x.m]}: **${Math.round(100*x.share)}%**（${x.n}本・平均${x.avg.toFixed(1)}点）`);
  const custom=stats.find(x=>x.m==="custom");
  lines.push(custom&&custom.share>=0.3?
    "自前プロ比較が多い。点数は比較相手次第で動くので、推移は自動比較の本だけで読むのが安全。":
    "比較対象はほぼ統一されてる。点数の推移をそのまま読める。");
  return lines;
}
async function handlePromix(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎬 比較対象の配分", promixLines(mine).join("\n"), COLOR_BLUE, true);
}

// /shooting: shooting-mode metrics trend (release time, weight
// transfer, peak wrist speed) first-half vs recent. Only clips
// analysed in shooting mode carry these.
const SHOOT_LABELS={release_time_ms:["リリース時間","ms",0],
  weight_transfer_ratio:["体重移動率","%",100],
  peak_wrist_speed_tl_s:["ピーク手首速度"," TL/s",1],
  follow_through_deg:["フォロースルー角","°",1]};
function shootingLines(entries){
  const rows=validEntries(entries)
    .filter(e=>e.shooting&&typeof e.shooting==="object")
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<6) return ["シュート指標のある記録が6本以上で推移が見える（シュート動画を `/analyze`）。"];
  const half=Math.floor(rows.length/2), lines=[];
  for(const [key,[label,unit,scale]] of Object.entries(SHOOT_LABELS)){
    const vals=rows.map(e=>typeof e.shooting[key]==="number"?e.shooting[key]:NaN);
    const early=vals.slice(0,half).filter(Number.isFinite);
    const late=vals.slice(half).filter(Number.isFinite);
    if(early.length<3||late.length<3) continue;
    const avg=v=>v.reduce((a,b)=>a+b,0)/v.length*(scale===100?100:1);
    const dec=scale===1?1:0;
    lines.push(`${label}: ${avg(early).toFixed(dec)}${unit} → **${avg(late).toFixed(dec)}${unit}**`);
  }
  if(!lines.length) return ["シュート指標がまだ足りない（シュート動画を `/analyze`）。"];
  lines.push("リリース時間は短いほどクイック、体重移動率は高いほど踏み込めてる。手首速度は誤差帯つき参考値。");
  return lines;
}
async function handleShooting(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🥅 シュート指標の推移", shootingLines(mine).join("\n"), COLOR_BLUE, true);
}

// /handmix: declared hand (left/right) and L/R-mirror share from
// source info. Mirror clips flip the comparison; a silent mix
// confuses left/right asymmetry reading.
function handmixLines(entries){
  const rows=validEntries(entries);
  if(rows.length<5) return ["記録が5本以上で利き手・反転の内訳が見える（まず `/analyze`）。"];
  let left=0,right=0,unknown=0,mirror=0;
  for(const e of rows){
    const h=e.source&&typeof e.source==="object"?e.source.hand:null;
    if(h==="left") left++; else if(h==="right") right++; else unknown++;
    if(e.source&&e.source.mirror===true) mirror++;
  }
  const lines=[`利き手指定: 左 **${left}本** / 右 ${right}本`+(unknown?` / 未指定 ${unknown}本`:""),
    `L/R反転で再解析: **${mirror}本**（${Math.round(100*mirror/rows.length)}%）`];
  lines.push(unknown>=rows.length/2?
    "`/analyze` の hand 指定が半分以上ない。利き手を指定すると比較の左右が安定する。":
    mirror?"反転本は左右が入れ替わってる。非対称の読みは通常本と分けて。":
           "利き手指定が揃ってる。左右の比較をそのまま読める。");
  return lines;
}
async function handleHandmix(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🖐️ 利き手・反転の内訳", handmixLines(mine).join("\n"), COLOR_BLUE, true);
}

// /tagrate: share of clips carrying tags. Untagged clips are
// invisible to /find and /tags, so a low rate wastes the archive.
function tagrateLines(entries){
  const rows=validEntries(entries);
  if(rows.length<5) return ["記録が5本以上でタグ付け率が見える（まず `/analyze`）。"];
  const tagged=rows.filter(e=>Array.isArray(e.tags)&&e.tags.some(t=>typeof t==="string"&&t.trim())).length;
  const rate=tagged/rows.length;
  const lines=[`タグ付き: **${tagged}/${rows.length}本（${Math.round(100*rate)}%）**`];
  lines.push(rate>=0.7?"タグ付けが習慣化してる。`/find`・`/tags` で振り返りやすい。":
    rate>0?"タグなしが多い。`/analyze` の tags に場所・意識点を1語入れると後で探せる。":
           "まだタグが付いてない。次回から tags（例: 氷上, 膝）を付けると `/find` が効く。");
  return lines;
}
async function handleTagrate(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🏷️ タグ付け率", tagrateLines(mine).join("\n"), COLOR_BLUE, true);
}


// /prouse: which specific pro reference each clip was compared
// against (pro_label/pro_id). One reference dominating means scores
// are comparable; rotating references makes trends hard to read.
function prouseLines(entries){
  const rows=validEntries(entries);
  if(rows.length<5) return ["記録が5本以上で比較したプロの内訳が見える（まず `/analyze`）。"];
  const by=Object.create(null);
  for(const e of rows){
    const label=typeof e.pro_label==="string"&&e.pro_label.trim()?e.pro_label.trim().slice(0,60)
      :typeof e.pro_id==="string"&&e.pro_id.trim()?e.pro_id.trim().slice(0,60)
      :e.pro_mode==="none"||!e.pro_mode?"比較なし":"不明";
    (by[label]??=[]).push(e.overall);
  }
  const stats=Object.entries(by).map(([label,v])=>({label,n:v.length,
    share:v.length/rows.length,avg:v.reduce((a,b)=>a+b,0)/v.length}))
    .sort((a,b)=>b.n-a.n);
  const lines=stats.slice(0,5).map(x=>
    `${mdText(x.label)}: **${Math.round(100*x.share)}%**（${x.n}本・平均${x.avg.toFixed(1)}点）`);
  if(stats.length>5) lines.push(`ほか${stats.length-5}種類`);
  lines.push(stats[0].share>=0.7&&stats[0].label!=="比較なし"?
    "同じプロとの比較が中心。点数の推移をそのまま読める。":
    "比較相手が分散してる。推移は `/promix` と合わせて、同じ相手の本同士で読むのが安全。");
  return lines;
}
async function handleProuse(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎬 比較したプロの内訳", prouseLines(mine).join("\n"), COLOR_BLUE, true);
}

// /detecttrend: skeleton detection-rate trend, first half vs
// recent. /quality shows the overall average; this shows whether
// filming conditions are getting better or worse.
function detecttrendLines(entries){
  const rows=validEntries(entries)
    .filter(e=>typeof e.detection_rate==="number"&&Number.isFinite(e.detection_rate)
      &&e.detection_rate>=0&&e.detection_rate<=1&&jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<6) return ["検出率のある記録が6本以上で推移が見える（まず `/analyze`）。"];
  const half=Math.floor(rows.length/2);
  const avg=v=>v.reduce((a,e)=>a+e.detection_rate,0)/v.length;
  const early=avg(rows.slice(0,half)), recent=avg(rows.slice(half));
  const lowRecent=rows.slice(half).filter(e=>e.detection_rate<0.7).length;
  const d=100*(recent-early);
  const lines=[`骨格検出率: ${Math.round(100*early)}% → **${Math.round(100*recent)}%**（${d>=0?"+":""}${d.toFixed(0)}pt）`,
    `直近で検出率70%未満: **${lowRecent}/${rows.length-half}本**`];
  lines.push(recent>=0.9?"検出は安定してる。点数の推移をそのまま読める。":
    d<=-10?"検出率が落ちてる。距離・明るさ・画角を `/checklist` で見直そう。":
    lowRecent?"一部の本で検出が不安定。その本の点数は±を大きく見て。":
              "検出率は横ばい。全身が大きく入る距離を意識すると安定する。");
  return lines;
}
async function handleDetecttrend(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎥 検出率の推移", detecttrendLines(mine).join("\n"), COLOR_BLUE, true);
}

// /archive: how complete the stored record is (result link, source
// clip for re-analysis, tags). Missing pieces limit /find, the
// mirror button and sharing later.
function archiveLines(entries){
  const rows=validEntries(entries);
  if(rows.length<5) return ["記録が5本以上でアーカイブの完全度が見える（まず `/analyze`）。"];
  const pct=n=>`${n}/${rows.length}本（${Math.round(100*n/rows.length)}%）`;
  const linked=rows.filter(e=>safeMessageUrl(e.message_url)).length;
  const sourced=rows.filter(e=>e.source&&typeof e.source==="object"
    &&typeof e.source.video_url==="string"
    &&e.source.video_url.startsWith("https://")).length;
  const tagged=rows.filter(e=>Array.isArray(e.tags)
    &&e.tags.some(t=>typeof t==="string"&&t.trim())).length;
  const lines=[`結果リンクあり: **${pct(linked)}**`,
    `元動画（再解析用）あり: **${pct(sourced)}**`,
    `タグ付き: **${pct(tagged)}**`];
  lines.push(linked===rows.length&&sourced>=rows.length*0.8?
    "記録はほぼ完全。`/find`・再解析・共有がそのまま使える。":
    "欠けてる記録がある。古い本はリンク切れ・再解析不可の場合があるので、振り返りは新しい本中心で。");
  return lines;
}
async function handleArchive(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🗄️ アーカイブ完全度", archiveLines(mine).join("\n"), COLOR_BLUE, true);
}

// /strongtrend: strongest axes trend (mirror of /weaktrend).
// Knowing whether the weapon is still growing or plateauing tells
// whether to keep polishing it or shift time to weak axes.
function strongtrendLines(entries){
  const rows=validEntries(entries)
    .filter(e=>e.axes&&typeof e.axes==="object"&&!Array.isArray(e.axes)&&jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<8) return ["軸データ付き記録が8本以上で強み軸の推移が見える。"];
  const half=Math.floor(rows.length/2);
  const avgOf=(v,ax)=>{const xs=v.map(e=>e.axes[ax])
      .filter(x=>typeof x==="number"&&Number.isFinite(x)&&x>=0&&x<=100);
    return xs.length>=3?xs.reduce((a,b)=>a+b,0)/xs.length:null;};
  const stats=Object.keys(AXIS_LABELS).map(ax=>({ax,
      early:avgOf(rows.slice(0,half),ax),recent:avgOf(rows.slice(half),ax)}))
    .filter(x=>x.early!==null&&x.recent!==null)
    .sort((a,b)=>b.recent-a.recent);
  if(!stats.length) return ["軸データが足りない。"];
  const lines=stats.slice(0,3).map(x=>{const d=x.recent-x.early;
    return `${AXIS_LABELS[x.ax]}: ${x.early.toFixed(0)}→**${x.recent.toFixed(0)}点**（${d>=0?"+":""}${d.toFixed(1)}）`;});
  const top=stats[0], d=top.recent-top.early;
  lines.push(d>=3?"一番の強みがまだ伸びてる。武器として磨き続けよう。":
    d<=-3?"強み軸が後退してる。`/drill` で維持メニューを混ぜよう。":
          "強みは横ばい。維持しつつ、時間は弱点軸（`/weaktrend`）へ回す時期。");
  return lines;
}
async function handleStrongtrend(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("💪 強み軸の推移", strongtrendLines(mine).join("\n"), COLOR_BLUE, true);
}

// /techtrend: per-technique early -> recent average. /techgap
// shows the current spread; this shows which technique is moving.
function techtrendLines(entries){
  const rows=validEntries(entries).filter(e=>typeof e.technique==="string"
    &&e.technique&&jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<10) return ["記録が10本以上で種目別の推移が見える（まず `/analyze`）。"];
  const by=Object.create(null);
  for(const e of rows) (by[e.technique]??=[]).push(e.overall);
  const stats=Object.entries(by).filter(([,v])=>v.length>=6).map(([tech,v])=>{
    const half=Math.floor(v.length/2);
    const avg=a=>a.reduce((x,y)=>x+y,0)/a.length;
    return {tech,n:v.length,early:avg(v.slice(0,half)),recent:avg(v.slice(half))};
  }).sort((a,b)=>(b.recent-b.early)-(a.recent-a.early));
  if(!stats.length) return ["同じ種目で6本以上撮ると、その種目の推移が見える。"];
  const lines=stats.map(x=>{const d=x.recent-x.early;
    return `${TECH_LABELS[x.tech]||x.tech}: ${x.early.toFixed(0)}→**${x.recent.toFixed(0)}点**（${d>=0?"+":""}${d.toFixed(1)}・${x.n}本）`;});
  const top=stats[0], bottom=stats[stats.length-1];
  lines.push(top.recent-top.early>=3?
    `一番伸びてるのは${TECH_LABELS[top.tech]||top.tech}。この調子。`:
    bottom.recent-bottom.early<=-3?
    `${TECH_LABELS[bottom.tech]||bottom.tech}が後退気味。撮影条件が同じか確認して、\`/drill\` で戻そう。`:
    "種目ごとの推移は横ばい。伸ばしたい種目を決めて本数を寄せよう（`/balance`）。");
  return lines;
}
async function handleTechtrend(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📈 種目別の推移", techtrendLines(mine).join("\n"), COLOR_BLUE, true);
}

// /conftrend: reliability-grade share, early vs recent. Rising
// low-grade share means filming conditions are degrading even if
// scores look flat (low-grade scores carry wider error bands).
function conftrendLines(entries){
  const rows=validEntries(entries)
    .filter(e=>["high","medium","low"].includes(e.reliability)&&jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<10) return ["信頼度付き記録が10本以上で推移が見える（まず `/analyze`）。"];
  const half=Math.floor(rows.length/2);
  const share=v=>({high:v.filter(e=>e.reliability==="high").length/v.length,
                   low:v.filter(e=>e.reliability==="low").length/v.length});
  const early=share(rows.slice(0,half)), recent=share(rows.slice(half));
  const pct=x=>`${Math.round(100*x)}%`;
  const lines=[`信頼度「高」: ${pct(early.high)} → **${pct(recent.high)}**`,
               `信頼度「低」: ${pct(early.low)} → **${pct(recent.low)}**`];
  lines.push(recent.low-early.low>=0.2?
    "低信頼度の割合が増えてる。距離・明るさ・画角を `/checklist` で見直そう。点数の推移も割り引いて読んで。":
    recent.high-early.high>=0.2?
    "撮影条件が良くなってる。点数の推移をそのまま読める。":
    "信頼度の内訳は安定してる。");
  return lines;
}
async function handleConftrend(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎯 信頼度の推移", conftrendLines(mine).join("\n"), COLOR_BLUE, true);
}

// /topclips: own highest-scoring clips across techniques with
// dates (and result links when stored). /pb is per-technique;
// this is the personal highlight reel.
function topclipsLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  if(rows.length<5) return ["記録が5本以上でトップクリップが見える（まず `/analyze`）。"];
  const top=[...rows].sort((a,b)=>b.overall-a.overall).slice(0,5);
  const lines=top.map((e,i)=>{
    const mu=safeMessageUrl(e.message_url);
    const link=mu?` [結果](${mu})`:"";
    return `${i+1}. **${e.overall}点** ${TECH_LABELS[e.technique]||e.technique||"種目不明"}（${jstDay(e.ts)}）${link}`;});
  lines.push("一番良い本の撮影条件・意識を思い出して再現しよう。振り返りは `/recent`・`/compare`。");
  return lines;
}
async function handleTopclips(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🏆 トップクリップ", topclipsLines(mine).join("\n"), COLOR_BLUE, true);
}

// /floortrend: the floor (25th percentile) early vs recent.
// A rising floor means bad days are getting better, which is
// match reliability; /ceiling covers the top end.
function floortrendLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<12) return ["記録が12本以上で床の推移が見える（まず `/analyze`）。"];
  const half=Math.floor(rows.length/2);
  const q25=v=>{const xs=v.map(e=>e.overall).sort((a,b)=>a-b);
    return xs[Math.floor(0.25*(xs.length-1))];};
  const early=q25(rows.slice(0,half)), recent=q25(rows.slice(half));
  const d=recent-early;
  const lines=[`床（下位25%ライン）: ${early} → **${recent}点**（${d>=0?"+":""}${d}）`];
  lines.push(d>=3?"悪い日でも崩れなくなってる。試合での再現性が上がってる証拠。":
    d<=-3?"床が下がってる。疲労・撮影条件のばらつきを確認して（`/quality`・`/recovery`）。":
    "床は横ばい。天井（`/ceiling`）と合わせて見ると全体像が分かる。");
  return lines;
}
async function handleFloortrend(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🧱 床の推移", floortrendLines(mine).join("\n"), COLOR_BLUE, true);
}


// /lowclips: own lowest-scoring clips (mirror of /topclips).
// Reviewing the worst days separates filming problems from form
// problems; reliability is shown so low-grade clips are discounted.
function lowclipsLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  if(rows.length<5) return ["記録が5本以上で低得点クリップが見える（まず `/analyze`）。"];
  const low=[...rows].sort((a,b)=>a.overall-b.overall).slice(0,5);
  const lines=low.map((e,i)=>{
    const mu=safeMessageUrl(e.message_url);
    const link=mu?` [結果](${mu})`:"";
    const rel=["high","medium","low"].includes(e.reliability)?
      `・信頼度${{high:"高",medium:"中",low:"低"}[e.reliability]}`:"";
    return `${i+1}. **${e.overall}点** ${TECH_LABELS[e.technique]||e.technique||"種目不明"}（${jstDay(e.ts)}${rel}）${link}`;});
  const lowRel=low.filter(e=>e.reliability==="low").length;
  lines.push(lowRel>=3?
    "低得点の多くは信頼度「低」。フォームより先に撮影条件（`/checklist`）を直そう。":
    "一番悪い本と `/topclips` の一番良い本を見比べると、崩れる条件が見える。");
  return lines;
}
async function handleLowclips(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🔍 低得点クリップ", lowclipsLines(mine).join("\n"), COLOR_BLUE, true);
}

// /genretrend: per-genre early -> recent average. /genremix shows
// allocation; this shows which genre is actually moving.
function genretrendLines(entries){
  const rows=validEntries(entries)
    .filter(e=>typeof e.genre==="string"&&/^[a-z0-9_-]{1,40}$/.test(e.genre)
      &&e.genre!=="auto"&&jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<10) return ["ジャンル指定の記録が10本以上でジャンル別の推移が見える。"];
  const by=Object.create(null);
  for(const e of rows) (by[e.genre]??=[]).push(e.overall);
  const stats=Object.entries(by).filter(([,v])=>v.length>=6).map(([genre,v])=>{
    const half=Math.floor(v.length/2);
    const avg=a=>a.reduce((x,y)=>x+y,0)/a.length;
    return {genre,n:v.length,early:avg(v.slice(0,half)),recent:avg(v.slice(half))};
  }).sort((a,b)=>(b.recent-b.early)-(a.recent-a.early));
  if(!stats.length) return ["同じジャンルで6本以上撮ると、そのジャンルの推移が見える。"];
  const lines=stats.map(x=>{const d=x.recent-x.early;
    return `${GENRE_LABELS[x.genre]||x.genre}: ${x.early.toFixed(0)}→**${x.recent.toFixed(0)}点**（${d>=0?"+":""}${d.toFixed(1)}・${x.n}本）`;});
  const top=stats[0], bottom=stats[stats.length-1];
  lines.push(top.recent-top.early>=3?
    `${GENRE_LABELS[top.genre]||top.genre}が一番伸びてる。`:
    bottom.recent-bottom.early<=-3?
    `${GENRE_LABELS[bottom.genre]||bottom.genre}が後退気味。配分（\`/genremix\`）と撮影条件を確認しよう。`:
    "ジャンルごとの推移は横ばい。伸ばしたいジャンルに本数を寄せよう。");
  return lines;
}
async function handleGenretrend(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📈 ジャンル別の推移", genretrendLines(mine).join("\n"), COLOR_BLUE, true);
}

// /recentbest: best score in the last 7 / 28 days vs all-time.
// Shows whether current form is near the personal peak or stale.
function recentbestLines(entries, now=Date.now()){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  if(rows.length<5) return ["記録が5本以上で直近ベストが見える（まず `/analyze`）。"];
  const best=v=>v.length?maxOf(v.map(e=>e.overall)):null;
  const within=days=>rows.filter(e=>now-new Date(e.ts).getTime()<=days*86400000);
  const all=best(rows), w7=within(7), w28=within(28);
  const fmt=(label,v)=>v.length?
    `${label}: **${best(v)}点**（${v.length}本）`:`${label}: 記録なし`;
  const lines=[fmt("直近7日",w7),fmt("直近28日",w28),`全期間ベスト: **${all}点**`];
  const rb=best(w28);
  lines.push(rb===null?
    "直近28日に記録がない。まず1本撮って現在地を測ろう（`/today`）。":
    rb>=all-2?"直近でもベスト圏内。今のフォームは再現できてる。":
    rb>=all-8?"ベストまであと少し。`/topclips` の条件を再現しよう。":
              "直近はベストから離れてる。`/recovery`・`/quality` で条件を確認しよう。");
  return lines;
}
async function handleRecentbest(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🏁 直近ベスト", recentbestLines(mine).join("\n"), COLOR_BLUE, true);
}

// /tagperf: tagged vs untagged average. Tags are usually added to
// deliberate sessions, so a gap hints which sessions work; it is
// correlation, not proof, and the text says so.
function tagperfLines(entries){
  const rows=validEntries(entries);
  if(rows.length<10) return ["記録が10本以上でタグ有無の点差が見える（まず `/analyze`）。"];
  const tagged=rows.filter(e=>Array.isArray(e.tags)
    &&e.tags.some(t=>typeof t==="string"&&t.trim()));
  const untagged=rows.filter(e=>!tagged.includes(e));
  if(tagged.length<3||untagged.length<3)
    return [`タグ付き${tagged.length}本／タグなし${untagged.length}本。両方3本以上で比較できる。`];
  const avg=v=>v.reduce((a,e)=>a+e.overall,0)/v.length;
  const ta=avg(tagged), ua=avg(untagged), d=ta-ua;
  const lines=[`タグ付き: **${ta.toFixed(1)}点**（${tagged.length}本）`,
               `タグなし: **${ua.toFixed(1)}点**（${untagged.length}本）`,
               `差: **${d>=0?"+":""}${d.toFixed(1)}点**`];
  lines.push(Math.abs(d)<3?
    "タグ有無で点差はほぼない。タグは点数より振り返り用（`/find`）。":
    d>0?"意識して撮った（タグ付けした）本の方が高い傾向。次も狙いをタグに残そう。※相関であって因果ではない。":
        "タグなしの方が高い傾向。悪い本だけタグ付けしてないか確認しよう。※相関であって因果ではない。");
  return lines;
}
async function handleTagperf(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🏷️ タグ有無の点差", tagperfLines(mine).join("\n"), COLOR_BLUE, true);
}

// /handperf: average by declared hand. /handmix counts the mix;
// this shows whether left-declared and right-declared clips score
// differently (usually a filming-side / comparison-side effect,
// not a real skill gap, and the text says so).
function handperfLines(entries){
  const rows=validEntries(entries).filter(e=>e.source&&typeof e.source==="object"
    &&(e.source.hand==="left"||e.source.hand==="right"));
  if(rows.length<6) return ["利き手指定のある記録が6本以上で利き手別の点差が見える。"];
  const left=rows.filter(e=>e.source.hand==="left");
  const right=rows.filter(e=>e.source.hand==="right");
  if(left.length<3||right.length<3)
    return [`左指定${left.length}本／右指定${right.length}本。両方3本以上で比較できる。`];
  const avg=v=>v.reduce((a,e)=>a+e.overall,0)/v.length;
  const la=avg(left), ra=avg(right), d=la-ra;
  const lines=[`左指定: **${la.toFixed(1)}点**（${left.length}本）`,
               `右指定: **${ra.toFixed(1)}点**（${right.length}本）`,
               `差（左−右）: **${d>=0?"+":""}${d.toFixed(1)}点**`];
  lines.push(Math.abs(d)<3?
    "利き手指定で点差はほぼない。指定は比較の左右を揃えるためで十分。":
    "点差がある。実力差より撮影方向・比較相手の左右が効いてる可能性が高いので、推移は同じ指定の本同士で読もう。");
  return lines;
}
async function handleHandperf(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🖐️ 利き手別の点差", handperfLines(mine).join("\n"), COLOR_BLUE, true);
}

// /mirrorperf: L/R-mirrored re-analysis vs normal clips. Mirrored
// clips are usually the ones that looked wrong, so a gap is
// selection bias first, form second.
function mirrorperfLines(entries){
  const rows=validEntries(entries).filter(e=>e.source&&typeof e.source==="object");
  if(rows.length<6) return ["元動画情報のある記録が6本以上で反転有無の点差が見える。"];
  const mirrored=rows.filter(e=>e.source.mirror===true);
  const normal=rows.filter(e=>e.source.mirror!==true);
  if(mirrored.length<3||normal.length<3)
    return [`反転${mirrored.length}本／通常${normal.length}本。両方3本以上で比較できる。`];
  const avg=v=>v.reduce((a,e)=>a+e.overall,0)/v.length;
  const ma=avg(mirrored), na=avg(normal), d=ma-na;
  const lines=[`L/R反転: **${ma.toFixed(1)}点**（${mirrored.length}本）`,
               `通常: **${na.toFixed(1)}点**（${normal.length}本）`,
               `差（反転−通常）: **${d>=0?"+":""}${d.toFixed(1)}点**`];
  lines.push(Math.abs(d)<3?
    "反転有無で点差はほぼない。左右の読みは通常本と混ぜても大丈夫。":
    "点差がある。反転は気になった本で使うことが多いので、選択の偏りも含めて読んで。推移は通常本中心が安全。");
  return lines;
}
async function handleMirrorperf(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🪞 反転有無の点差", mirrorperfLines(mine).join("\n"), COLOR_BLUE, true);
}

// /voltrend: filming pace, last 28 days vs the 28 before that.
// /volume shows totals; pace change is the early warning that
// practice is slipping before scores move.
function voltrendLines(entries, now=Date.now()){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts));
  if(rows.length<5) return ["記録が5本以上で撮影ペースの推移が見える（まず `/analyze`）。"];
  const age=e=>(now-new Date(e.ts).getTime())/86400000;
  const recent=rows.filter(e=>age(e)>=0&&age(e)<=28).length;
  const prior=rows.filter(e=>age(e)>28&&age(e)<=56).length;
  const lines=[`直近28日: **${recent}本**（週${(recent/4).toFixed(1)}本ペース）`,
               `その前28日: **${prior}本**（週${(prior/4).toFixed(1)}本ペース）`];
  lines.push(prior===0&&recent>0?
    "撮影が始まったばかり。このペースを4週続けると推移が読めるようになる。":
    recent===0?
    "直近28日に記録がない。まず1本撮って現在地を測ろう（`/today`）。":
    recent>=prior*1.5?"ペースが上がってる。量が増えた時期は点数のばらつきも増えるので `/consisttrend` と合わせて見て。":
    recent<=prior*0.5?"ペースが半分以下に落ちてる。週1本でも続けると感覚が切れない（`/plan`）。":
    "撮影ペースは安定してる。");
  return lines;
}
async function handleVoltrend(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("📆 撮影ペースの推移", voltrendLines(mine).join("\n"), COLOR_BLUE, true);
}

// /consisttrend: score spread (IQR) early vs recent. A narrowing
// spread at the same average is real stabilisation; /volatility
// shows step-to-step jitter, this shows the band width trend.
function consisttrendLines(entries){
  const rows=validEntries(entries).filter(e=>jstDay(e.ts))
    .sort((a,b)=>new Date(a.ts)-new Date(b.ts));
  if(rows.length<12) return ["記録が12本以上でばらつきの推移が見える（まず `/analyze`）。"];
  const half=Math.floor(rows.length/2);
  const q=(v,p)=>{const xs=v.map(e=>e.overall).sort((a,b)=>a-b);
    return xs[Math.floor(p*(xs.length-1))];};
  const iqr=v=>q(v,0.75)-q(v,0.25);
  const early=iqr(rows.slice(0,half)), recent=iqr(rows.slice(half));
  const d=recent-early;
  const lines=[`ばらつき（四分位範囲）: ${early} → **${recent}点幅**（${d>=0?"+":""}${d}）`];
  lines.push(d<=-4?"ばらつきが狭くなってる。同じフォームを再現できるようになってる証拠。":
    d>=4?"ばらつきが広がってる。新しい意識を試してる時期か、撮影条件の差かを確認して（`/quality`）。":
    "ばらつきは横ばい。平均の推移（`/momentum`）と合わせて見ると全体像が分かる。");
  return lines;
}
async function handleConsisttrend(env, interaction){
  let entries=[]; try{entries=(await fetchHistory(env)).entries??[]}catch{}
  const mine=(Array.isArray(entries)?entries:[]).filter(e=>e&&e.user_id===userId(interaction));
  return embedReply("🎯 ばらつきの推移", consisttrendLines(mine).join("\n"), COLOR_BLUE, true);
}

// /checklist: pre-shoot checklist by genre (anywhere, ephemeral).
const SHOOT_CHECKLISTS = {
  skate: ["横〜斜め45度から全身（頭〜スケート靴）が入る距離", "カメラ固定・水平、ズームしすぎない", "10秒程度、同じ動作を3回以上"],
  handling: ["上半身+スティック+パックが全部入る", "正面〜斜め45度、顔が見える角度", "10秒程度、一定テンポで反復"],
  skate_handling: ["全身+スティックが入る距離で横から", "移動方向に余白（進行方向を広く）", "10〜15秒、止まらず滑り続ける"],
  shooting: ["真横から全身+ゴール方向に余白", "リリースの瞬間が切れない画角", "1本ずつ間隔を空けて3本以上（スロー撮影も可）"],
  passing: ["横から全身+パスの送り先方向に余白", "受け手がいる場合は両方入る距離", "10秒程度、3回以上"],
  auto: ["全身が大きく映る距離・横〜斜め45度", "カメラ固定、明るい場所、逆光回避", "10〜15秒、同じ動作を3回以上"],
};
function handleChecklist(env, interaction) {
  const { opts } = parseOptions(interaction);
  const genre = SHOOT_CHECKLISTS[opts.genre] ? opts.genre : "auto";
  const lines = SHOOT_CHECKLISTS[genre].map((c,i)=>`${i+1}. ${c}`);
  lines.push("", "撮れたら専用チャンネルで「🎥 動画を解析する」ボタン（必須は動画だけ）。");
  return embedReply(`📷 撮影チェック（${GENRE_LABELS[genre] ?? genre}）`, lines.join("\n"), COLOR_GREEN, true);
}

const VOICE_GUIDE = [
  "🎙️ **音声メモの残し方**（練習直後の気づきを30秒で）",
  "① 🔒自分専用チャンネルを開く（結果スレッド内でもOK）",
  "② スマホ: 入力欄の **+ → 音声メッセージ** を長押しして録音、離すと送信。PC: スマホで録って添付でもOK",
  "③ 冒頭で日付と種目を言う（例:「12月26日、クロスオーバー、左足の蹴りが弱い」）",
  "④ 解析結果への返信で送ると、動画と気づきがセットで残ります",
  "",
  "💡 話す内容の型: **良かった点1つ → 直したい点1つ → 次回やること1つ**",
  "⚠️ 現在は録音を残すガイドのみ（自動文字起こしは未対応）。文字でも残したい時は同じ内容をテキストで1行添えてください。",
].join("\n");
function handleVoice() {
  return embedReply("🎙️ 音声メモガイド", VOICE_GUIDE, COLOR_BLUE, true);
}

async function handlePro(env, interaction, ephemeralFlag = false) {
  const { opts } = parseOptions(interaction);
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const ref = env.GH_REF || "main";
  let templates = [];
  try {
    templates = (await fetchRepoJson(env, "shared/pro_library/manifest.json")).templates ?? [];
  } catch {
    return embedReply("プロライブラリ取得失敗", "プロ動画リストを読めませんでした。しばらくしてから試してください。", COLOR_AMBER, ephemeralFlag);
  }
  let rows = templates;
  if (opts.drill) rows = rows.filter(t => t.technique === opts.drill);
  if (opts.genre && opts.genre !== "auto") {
    // Custom templates carry an explicit genre; built-ins match by
    // technique membership in the genre's candidate set.
    const techs = GENRE_TECHNIQUES[opts.genre] ?? [];
    rows = rows.filter(t => t.genre ? t.genre === opts.genre
                                    : techs.includes(t.technique));
  }
  const lines = rows.map(t => {
    const url = t.video_url ||
      `https://raw.githubusercontent.com/${repo}/${ref}/shared/pro_library/${t.video_file}`;
    const score = t.overall_score != null ? ` ${t.overall_score}点` : "";
    const genre = t.genre ? ` [${GENRE_LABELS[t.genre] ?? t.genre}]` : "";
    return `**${t.title}**${score}${genre} — ${t.subtitle ?? ""}\n[お手本動画](${url}) / ${t.attribution ?? ""} (id: ${t.id})`;
  });
  const filterLabel = [opts.genre && opts.genre !== "auto"
      ? GENRE_LABELS[opts.genre] ?? opts.genre : null,
    opts.drill ? TECH_LABELS[opts.drill] ?? opts.drill : null]
    .filter(Boolean).join(" / ");
  return embedReply(`🎬 プロお手本ライブラリ${filterLabel ? `（${filterLabel}）` : ""}`,
    lines.join("\n\n") || "該当するプロ動画がありません。", COLOR_BLUE, ephemeralFlag);
}


// ---- /help, /mystats, /quiz (instant, ephemeral) ----

function handleHelp() {
  return jsonResponse({ type: RESPONSE_MESSAGE, data: {
    flags: EPHEMERAL,
    embeds: [{ title: "🏒 HockeyMotion 使い方（ボタンだけでOK）",
      color: COLOR_BLUE,
      description: [
        "**動画を解析する手順は3ステップだけ**",
        "① **🔒 自分専用チャンネルを作る**\n" +
        "下のボタンを押すだけ。結果は自分にしか見えません。",
        "② **その中で「🎥 動画を解析する」ボタンを押して動画を選ぶ**\n" +
        "**必須は動画だけ**で、他は全部任意です。" +
        "ジャンル・解析版（通常版／上位版 Colab GPU）・比べる相手・" +
        "利き手は「⚙️ 解析オプション」で先に選べます" +
        "（上位版は精密な代わりに数分〜10分ほどかかり、" +
        "スコアは通常版と直接比較できない場合があります）。",
        "③ **数分待つ**\n" +
        "骨格動画・100点スコア・プロとの比較動画・" +
        "「今週直す1点」がスレッドに届きます。",
        "⚠️ 🎯-form-inbox と 📌-はじめに は受付専用です。" +
        "解析は専用チャンネルの中で行います（結果で埋まらないため）。",
        "**他の機能もボタンから**\n" +
        "📊 記録を見る — 成績・自己ベスト・推移・弱点など全カテゴリ\n" +
        "🧠 IQ・クイズ — プロ解説・試合分析・戦術クイズ\n" +
        "🎬 プロお手本 — お手本動画リスト\n" +
        "📈-growth-log のセレクトからも記録を直接選べます。",
        "ボタンが使えない時は `/analyze`（動画添付）でも解析できます。",
      ].join("\n\n") }],
    components: [
      actionRow(button("panel:private", "🔒 プライベート解析を作る")),
      actionRow(
        button("panel:records", "📊 記録を見る", 2),
        button("panel:iq-menu", "🧠 IQ・クイズ", 2),
        button("help:pro", "🎬 プロお手本", 2))],
  }});
}

function sparkline(scores) {
  const blocks = "▁▂▃▄▅▆▇█";
  if (!scores.length) return "";
  const lo = minOf(scores), hi = maxOf(scores);
  return scores.map(v => blocks[hi === lo ? 3 :
    Math.round((v - lo) / (hi - lo) * 7)]).join("");
}

function mystatsComponents(optedOut) {
  return [actionRow(
    button("mystats:toggle-leaderboard",
      optedOut ? "🏆 ランキング掲載: OFF（ONにする）"
               : "🏆 ランキング掲載: ON（OFFにする）",
      optedOut ? 3 : 2),
    button("mystats:delete", "🗑️ 自分の記録を全削除", 4))];
}
function mystatsReply(description, color, optedOut) {
  return jsonResponse({ type: RESPONSE_MESSAGE, data: {
    flags: EPHEMERAL,
    embeds: [{ title: "📊 マイスタッツ", description, color }],
    components: mystatsComponents(optedOut),
  }});
}

async function handleMystats(env, interaction) {
  const uid = userId(interaction);
  let entries = [];
  try { entries = validEntries((await fetchHistory(env)).entries); } catch { /* none */ }
  const mine = entries.filter(e => e.user_id === uid)
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  const quizMine = (await fetchQuizScores(env))
    .filter(e => e.user_id === uid);
  const optedOut = leaderboardOptedOut(await fetchUserSettings(env), uid);
  const settingLine = `🏆 ランキング掲載: **${optedOut ? "OFF" : "ON"}**` +
    "（下のボタンで切替・記録の全削除もできます）";
  const quizLine = quizMine.length
    ? `🧠 クイズ: ${quizMine.length}問・正解` +
      `${quizMine.filter(e => e.correct).length}問（正答率 ` +
      `${Math.round(quizMine.filter(e => e.correct).length / quizMine.length * 100)}%）`
    : null;
  if (!mine.length) {
    return mystatsReply(
      "まだあなたの解析記録がありません。\n\n" +
      "🌱 **はじめての3ステップ**\n" +
      "① 📌-はじめに のボタンで🔒自分専用チャンネルを作る\n" +
      "② その中で「🎥 動画を解析する」ボタンを押して動画を選ぶ\n" +
      "③ 結果の「今週直す1点」を意識してもう1本撮る" +
      (quizLine ? `\n\n${quizLine}` : "") + `\n\n${settingLine}`,
      COLOR_AMBER, optedOut);
  }
  const lines = [`解析数: **${mine.length}本**`];
  for (const tech of Object.keys(TECH_LABELS)) {
    const rows = mine.filter(e => e.technique === tech);
    if (!rows.length) continue;
    const best = maxOf(rows.map(e => e.overall));
    const avg = Math.round(rows.reduce((a, e) => a + e.overall, 0) / rows.length);
    lines.push(`- ${TECH_LABELS[tech]}: ${rows.length}本 / ベスト **${best}点** / 平均${avg}点`);
  }
  const recent = mine.slice(-8);
  lines.push("", `直近${recent.length}本の推移: ${sparkline(recent.map(e => e.overall))} ` +
    recent.map(e => e.overall).join(" → "));
  const last = mine[mine.length - 1];
  lines.push(`最新: ${TECH_LABELS[last.technique] ?? last.technique} ${last.overall}点 (${String(last.ts).slice(0, 10)})`);
  if (quizLine) lines.push("", quizLine);
  lines.push("", settingLine);
  return mystatsReply(lines.join("\n"), COLOR_GREEN, optedOut);
}

const QUIZ_SCORES_PATH = "bot/data/quiz_scores.json";
async function fetchQuizScores(env) {
  try { return (await fetchRepoJson(env, QUIZ_SCORES_PATH)).entries ?? []; }
  catch { return []; }
}
// Record the answer via Actions (quiz.yml appends quiz_scores.json and
// commits it back under the discord-data-write concurrency group, so
// it never races history/manifest writes). Fire-and-forget: a failed
// dispatch only loses this one record, the answer reply still shows.
async function dispatchQuizScore(env, interaction, quizId, correct) {
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const resp = await fetchWithTimeout(
    `https://api.github.com/repos/${repo}/actions/workflows/quiz.yml/dispatches`,
    { method: "POST",
      headers: { authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "hockeymotion-discord-worker",
        "content-type": "application/json" },
      body: JSON.stringify({ ref: env.GH_REF || "main", inputs: {
        user_id: userId(interaction), quiz_id: quizId,
        correct: correct ? "true" : "false" } }) });
  if (!resp.ok) logEvent("quiz_score_dispatch_failed", { status: resp.status });
}
const USER_SETTINGS_PATH = "bot/data/user_settings.json";
async function fetchUserSettings(env) {
  try { return await fetchRepoJson(env, USER_SETTINGS_PATH); }
  catch { return { users: {} }; } // no settings yet: everyone listed
}
function leaderboardOptedOut(settings, uid) {
  return Boolean(settings?.users?.[String(uid)]?.leaderboard_opt_out);
}
// /mystats buttons run on Actions (user-data.yml + bot/user_data_job.py)
// which updates bot/data/* and commits it back; the job edits this
// deferred message when done (counts / new state).
async function dispatchUserData(env, interaction, action, optOut) {
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const inputs = {
    action,
    user_id: userId(interaction),
    leaderboard_opt_out: optOut == null ? "" : String(optOut),
    channel_id: interaction.channel_id ?? "",
    application_id: interaction.application_id ?? "",
    interaction_token: interaction.token ?? "",
  };
  const resp = await fetchWithTimeout(
    `https://api.github.com/repos/${repo}/actions/workflows/user-data.yml/dispatches`,
    { method: "POST",
      headers: { authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "hockeymotion-discord-worker",
        "content-type": "application/json" },
      body: JSON.stringify({ ref: env.GH_REF || "main", inputs }) });
  if (!resp.ok) {
    logEvent("user_data_dispatch_failed", { status: resp.status, action });
    return { content: `❌ 設定ジョブの起動に失敗しました（GitHub API ${resp.status}）。時間をおいて試してください。` };
  }
  return { content: action === "delete_my_data"
    ? "🗑️ あなたの記録を削除中です（数十秒かかります）…"
    : "🏆 ランキング掲載の設定を更新中です（数十秒かかります）…" };
}
async function fetchQuiz(env) {
  return (await fetchRepoJson(env, "bot/quiz.json")).questions ?? [];
}
async function handleQuiz(env, interaction) {
  let questions = [];
  try { questions = await fetchQuiz(env); } catch { /* below */ }
  if (!questions.length) {
    return embedReply("🧠 IQクイズ", "問題を読み込めませんでした。しばらくしてから試してください。",
      COLOR_AMBER, true);
  }
  // Weakness-linked: bias toward categories the user gets wrong,
  // and avoid immediately repeating the last answered question.
  let pool = questions, weakNote = "";
  try {
    const mine = (await fetchQuizScores(env))
      .filter(e => e.user_id === userId(interaction));
    if (mine.length >= 3) {
      const byCat = {};
      for (const e of mine) {
        const cat = questions.find(x => x.id === e.quiz_id)?.category;
        if (!cat) continue;
        byCat[cat] ??= { n: 0, ok: 0 };
        byCat[cat].n++; if (e.correct) byCat[cat].ok++;
      }
      const weak = Object.entries(byCat)
        .filter(([, v]) => v.n >= 2)
        .sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n)[0];
      if (weak && weak[1].ok / weak[1].n < 0.7 && Math.random() < 0.7) {
        pool = questions.filter(x => x.category === weak[0]);
        weakNote = `\n\n🎯 苦手カテゴリ「${weak[0]}」を重点出題中` +
          `（正答率 ${Math.round(weak[1].ok / weak[1].n * 100)}%）`;
      }
      const lastId = mine[mine.length - 1]?.quiz_id;
      if (pool.length > 1) pool = pool.filter(x => x.id !== lastId);
    }
  } catch { /* random fallback */ }
  const q = pool[Math.floor(Math.random() * pool.length)];
  logEvent("quiz_served", { user_id: userId(interaction), quiz_id: q.id });
  return jsonResponse({ type: RESPONSE_MESSAGE, data: {
    flags: EPHEMERAL,
    embeds: [{ title: `🧠 IQクイズ【${q.category}】`, color: COLOR_BLUE,
      description: `**${q.question}**\n\n` +
        q.choices.map((c, i) => `${"ABCD"[i]}. ${c}`).join("\n") + weakNote }],
    components: [actionRow(...q.choices.map((_, i) =>
      button(`quiz:ans:${q.id}:${i}`, "ABCD"[i], 2)))],
  }});
}
async function answerQuiz(env, interaction, ctx) {
  const [, , qid, idxRaw] = String(interaction.data.custom_id).split(":");
  const idx = Number(idxRaw);
  let q = null;
  try { q = (await fetchQuiz(env)).find(x => x.id === qid) ?? null; } catch { /* below */ }
  if (!q) return ephemeral("問題が見つかりませんでした。「🧠 次の問題」ボタンでどうぞ。");
  const correct = idx === q.answer;
  logEvent("quiz_answered", { user_id: userId(interaction), quiz_id: qid, correct });
  if (ctx?.waitUntil) ctx.waitUntil(dispatchQuizScore(env, interaction, qid, correct));
  return jsonResponse({ type: 7, data: {
    embeds: [{ title: correct ? "⭕ 正解！" : "❌ 不正解",
      color: correct ? COLOR_GREEN : COLOR_AMBER,
      description: `**${q.question}**\n\n` +
        `あなたの回答: ${"ABCD"[idx]}. ${q.choices[idx]}\n` +
        `正解: ${"ABCD"[q.answer]}. ${q.choices[q.answer]}\n\n💡 ${q.explanation}` }],
    components: [actionRow(button("help:quiz", "🧠 次の問題", 1))],
  }});
}

// 📊 growth graph: Actions renders the user's trend PNG (bot/graph_job.py)
// and posts it into the result thread.
async function dispatchGraph(env, interaction) {
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const inputs = {
    user_id: userId(interaction),
    channel_id: interaction.channel_id ?? "",
    application_id: interaction.application_id ?? "",
    interaction_token: interaction.token ?? "",
  };
  const resp = await fetchWithTimeout(
    `https://api.github.com/repos/${repo}/actions/workflows/graph.yml/dispatches`,
    { method: "POST",
      headers: { authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "hockeymotion-discord-worker",
        "content-type": "application/json" },
      body: JSON.stringify({ ref: env.GH_REF || "main", inputs }) });
  if (!resp.ok) {
    logEvent("graph_dispatch_failed", { status: resp.status });
    return { content: `❌ 成長グラフ生成の起動に失敗しました（GitHub API ${resp.status}）。` };
  }
  return { content: "📊 成長グラフを生成中です（数十秒でこのスレッドに投稿します）…" };
}

// ---- Button UI: verification, private channels, DM/share, admin ----

// Entry verification: the verify panel button grants the verified role
// (VERIFIED_ROLE_ID), which is what unlocks the rest of the server via
// channel permission overwrites. Idempotent: members who already have
// the role just get told so, without another API call.
async function verifyMember(env, interaction) {
  const roleId = String(env.VERIFIED_ROLE_ID || "").trim();
  if (!roleId) {
    return { content: "⚙️ 認証ロール（Worker変数 `VERIFIED_ROLE_ID`）が" +
      "未設定です。管理者に設定を依頼してください。" };
  }
  if (!interaction.guild_id) {
    return { content: "認証はサーバー内のボタンから行ってください。" };
  }
  const uid = userId(interaction);
  if ((interaction.member?.roles ?? []).includes(roleId)) {
    return { content: "✅ すでに認証済みです。全チャンネルを利用できます。" };
  }
  try {
    await discordApi(env, "PUT",
      `/guilds/${interaction.guild_id}/members/${uid}/roles/${roleId}`);
  } catch (e) {
    logEvent("verify_failed", { user_id: uid,
      error: String(e.message || e).slice(0, 200) });
    return { content: "❌ 認証に失敗しました。Botに「ロールの管理」権限が" +
      "あり、Botのロールが認証ロールより上にあるか、管理者に確認して" +
      "ください。" };
  }
  logEvent("verify_granted", { user_id: uid });
  return { content: "✅ 認証が完了しました！全チャンネルが見えるように" +
    "なりました。まずは📌-はじめに をどうぞ。" };
}

async function createPrivateChannel(env, interaction) {
  const uid = userId(interaction);
  // Anti-spam: max 3 private channels per user (admin exempt).
  if (!isAdmin(env, interaction)) {
    try {
      const chans = await discordApi(env, "GET",
        `/guilds/${interaction.guild_id}/channels`);
      const mine = (chans || []).filter(c =>
        String(c.topic || "").includes(`owner:${uid}`));
      if (mine.length >= 3) return { content:
        "🔒 プライベートチャンネルは1人3つまでです。" +
        "不要なものを削除ボタンで消してから作り直してください。" };
    } catch { /* fail open: creation itself will surface errors */ }
  }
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
    content: `<@${uid}> ここはあなただけの解析チャンネルです。\n\n` +
      "**動画を解析する手順**\n" +
      "① 下のセレクトでジャンルを選ぶ（任意。わからなければ" +
      "「自動判定」か、選ばなくてもOK）\n" +
      "② 「🎥 動画を解析する」ボタンを押して、自分の動画を選ぶ" +
      "（**必須は動画だけ**、他は全部任意）\n" +
      "③ 数分待つと、骨格動画・スコア・プロ比較・" +
      "「今週直す1点」がスレッドに届きます\n\n" +
      "解析版（通常／上位Colab GPU）・比べる相手・利き手は" +
      "「⚙️ 解析オプション」で選べます。記録は📈-growth-log の" +
      "セレクトか、📌-はじめに の「📊 記録を見る」から。\n" +
      "終わったら下のボタンでこのチャンネルを削除できます。",
    components: [genreSelect(),
      actionRow(
        button("panel:analyze", "🎥 動画を解析する", 3),
        button("panel:options", "⚙️ 解析オプション", 2),
        button("private:delete", "🗑️ このチャンネルを削除", 4))],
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
  const resp = await fetchWithTimeout(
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
    return { content: `❌ コピージョブの起動に失敗しました（GitHub API ${resp.status}）。時間をおいて試してください。` };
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

// Re-analyze from a history entry's stored source (mirror button and
// the result "比較対象を変更" select). Overrides win over the stored
// source; pro selection is preserved unless overridden.
async function dispatchReanalyze(env, interaction, entryId, overrides = {},
                                 messages = {}) {
  let entry = null;
  try {
    entry = ((await fetchHistory(env)).entries ?? [])
      .find(e => e.id === entryId) ?? null;
  } catch { /* handled below */ }
  const src = entry?.source;
  if (src?.video_url && !isDiscordCdnUrl(src.video_url)) {
    return { content: "元動画URLが許可されていません。再アップロードしてください。" };
  }
  if (!src?.video_url) {
    return { content: "元動画の情報がありません（旧結果、またはURL期限切れ）。" +
      "`/analyze` で動画を再アップロードしてください。" };
  }
  const proVideoUrl = overrides.pro_video_url ?? src.pro_video_url ?? "";
  if (proVideoUrl && !isDiscordCdnUrl(proVideoUrl)) {
    return { content: "比較対象動画のURLが許可されていません。再アップロードしてください。" };
  }
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const inputs = {
    command: "analyze",
    video_url: src.video_url,
    filename: src.filename ?? "video.mp4",
    youtube_url: "",
    drill: src.drill ?? "",
    pro_mode: overrides.pro_mode ?? src.pro_mode ?? "auto",
    pro_template: overrides.pro_template ?? src.pro_template ?? "",
    pro_video_url: proVideoUrl,
    pro_filename: overrides.pro_filename ?? src.pro_filename ?? "",
    start: src.start ?? "", end: src.end ?? "",
    focus: src.focus ?? "center",
    mirror: overrides.mirror === "toggle"
      ? (src.mirror ? "" : "true")  // mirror of mirror = original
      : (overrides.mirror ?? (src.mirror ? "true" : "")),
    hand: src.hand ?? "",
    tier: resolveTier(overrides.tier ?? src.tier),
    channel_id: interaction.channel_id ?? "",
    guild_id: interaction.guild_id ?? "",
    application_id: interaction.application_id ?? "",
    interaction_token: interaction.token ?? "",
    user_id: userId(interaction),
  };
  const resp = await fetchWithTimeout(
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
    logEvent("reanalyze_dispatch_failed", { status: resp.status });
    return { content: messages.fail ??
      `❌ 再解析の起動に失敗しました（GitHub API ${resp.status}）。時間をおいて試してください。` };
  }
  return { content: messages.ok ?? "🔁 再解析中です（数分かかります）…" };
}

async function dispatchMirror(env, interaction) {
  const entryId = String(interaction.data.custom_id).split(":")[2];
  return dispatchReanalyze(env, interaction, entryId, { mirror: "toggle" }, {
    ok: "🔁 L/R反転で再解析中です（利き手入替、数分かかります）…",
    fail: "❌ 反転再解析の起動に失敗しました。時間をおいて試してください。",
  });
}

// Result "比較対象を変更" select: value is "auto", "template:<id>" or
// "custom". custom cannot take an attachment here (modals have no file
// input), so it guides to /analyze with pro_mode=custom + pro_video.
const CUSTOM_PRO_GUIDE =
  "🎬 自前プロと比較するには、専用チャンネルの「⚙️ 解析オプション」で" +
  "比べる相手を「自分の動画と比べる」にしてから「🎥 動画を解析する」を押し、" +
  "自分の動画と比較対象の動画の両方を選んでください。";
async function dispatchProChange(env, interaction) {
  const entryId = String(interaction.data.custom_id).split(":")[2];
  const value = interaction.data?.values?.[0] ?? "auto";
  if (value === "custom") return { content: CUSTOM_PRO_GUIDE };
  const overrides = value.startsWith("template:")
    ? { pro_mode: "template", pro_template: value.slice("template:".length),
        pro_video_url: "", pro_filename: "" }
    : { pro_mode: "auto", pro_template: "",
        pro_video_url: "", pro_filename: "" };
  return dispatchReanalyze(env, interaction, entryId, overrides, {
    ok: "🎬 比較対象を変更して再解析中です（数分かかります）…",
    fail: "❌ 再比較の起動に失敗しました。時間をおいて試してください。",
  });
}


// 🔁 retry button on error embeds: bot/run_job.py (and notify_failure)
// record the failed source in bot/data/failed_jobs.json, committed back
// after the job; look it up by id and re-dispatch the same command.
// custom_id: result:retry:<failedId>[:<ownerId>]
const FAILED_JOBS_PATH = "bot/data/failed_jobs.json";
async function dispatchRetry(env, interaction) {
  const entryId = String(interaction.data.custom_id).split(":")[2];
  let entry = null;
  try {
    entry = ((await fetchRepoJson(env, FAILED_JOBS_PATH)).entries ?? [])
      .find(e => e.id === entryId) ?? null;
  } catch { /* handled below */ }
  if (!entry?.source) {
    return { content: "再試行用の記録が見つかりませんでした。" +
      "記録はジョブ終了後に保存されるので、少し待ってからもう一度" +
      "押すか、`/analyze` で動画を再アップロードしてください。" };
  }
  if (entry.user_id && entry.user_id !== userId(interaction) &&
      !isAdmin(env, interaction)) {
    return { content: "この結果の所有者か管理者だけが使えます。" };
  }
  const src = entry.source;
  if (src.video_url && !isDiscordCdnUrl(src.video_url)) {
    return { content: "元動画URLが許可されていません。再アップロードしてください。" };
  }
  if (src.youtube_url && !isYoutubeUrl(src.youtube_url)) {
    return { content: "元URLが許可されていません。再指定してください。" };
  }
  if (src.pro_video_url && !isDiscordCdnUrl(src.pro_video_url)) {
    return { content: "比較対象動画のURLが許可されていません。再アップロードしてください。" };
  }
  const repo = env.GH_REPO || "kentotanaka22209/HockeyMotion";
  const inputs = {
    command: entry.command || "analyze",
    video_url: src.video_url ?? "",
    filename: src.filename ?? "video.mp4",
    youtube_url: src.youtube_url ?? "",
    drill: src.drill ?? "",
    pro_mode: src.pro_mode ?? "auto",
    pro_template: src.pro_template ?? "",
    pro_video_url: src.pro_video_url ?? "",
    pro_filename: src.pro_filename ?? "",
    start: src.start ?? "", end: src.end ?? "",
    focus: src.focus ?? "",
    mirror: src.mirror ? "true" : "",
    hand: src.hand ?? "",
    tier: resolveTier(src.tier),
    channel_id: interaction.channel_id ?? "",
    guild_id: interaction.guild_id ?? "",
    application_id: interaction.application_id ?? "",
    interaction_token: interaction.token ?? "",
    user_id: userId(interaction),
  };
  const resp = await fetchWithTimeout(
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
    logEvent("retry_dispatch_failed", { status: resp.status });
    return { content: `❌ 再試行の起動に失敗しました（GitHub API ${resp.status}）。時間をおいて試してください。` };
  }
  return { content: "🔁 同じ動画で再試行中です（数分かかります）…" };
}

// ---- Admin panel ----

async function adminHealth(env) {
  const checks = [];
  const envOk = (name) => Boolean(String(env[name] ?? "").trim());
  for (const name of ["DISCORD_PUBLIC_KEY", "GH_TOKEN", "DISCORD_TOKEN",
                      "VERIFIED_ROLE_ID", "PRIVATE_CATEGORY_ID",
                      "SHARE_CHANNEL_ID"])
    checks.push(`${envOk(name) ? "✅" : "⚠️"} ${name}: ${envOk(name) ? "設定済み" : "未設定"}`);
  checks.push(`${maintenanceMessage(env) ? "🛠️" : "✅"} メンテナンス: ` +
    (maintenanceMessage(env) ? "ON" : "OFF"));
  checks.push(`📊 本日の解析dispatch: ${quotaCount}/${DAILY_QUOTA}（UTC日付基準）`);
  try {
    const h = await fetchHistory(env);
    checks.push(`✅ 履歴: ${(h.entries ?? []).length}件 読取OK`);
  } catch { checks.push("❌ 履歴: 読取失敗（GH_TOKEN/リポジトリ確認）"); }
  try {
    const m = await fetchRepoJson(env, "shared/pro_library/manifest.json");
    checks.push(`✅ プロライブラリ: ${(m.templates ?? []).length}件 読取OK`);
  } catch { checks.push("❌ プロライブラリ: 読取失敗"); }
  return { content: "🩺 **ヘルスチェック**\n" + checks.join("\n") };
}
function adminPanel(env) {
  const maintenance = maintenanceMessage(env);
  return jsonResponse({ type: RESPONSE_MESSAGE, data: {
    flags: EPHEMERAL,
    embeds: [{ title: "🛠️ 管理者パネル", color: COLOR_AMBER,
      description: "プロ動画ライブラリと統計を管理します。\n\n" +
        (maintenance
          ? `🛠️ **メンテナンスモード: ON**（新規解析を停止中、管理者は除外）\n` +
            `表示文: ${maintenance}\n` +
            "解除はWorker変数 `MAINTENANCE_MESSAGE` を空にする/削除して再デプロイ。"
          : "✅ メンテナンスモード: OFF（通常稼働中）。" +
            "止める時はWorker変数 `MAINTENANCE_MESSAGE` に案内文を設定。") }],
    components: [
      actionRow(
        button("admin:list", "🎬 プロ動画一覧"),
        button("admin:add", "➕ プロ動画追加", 3),
        button("admin:edit", "✏️ プロ動画編集")),
      actionRow(
        button("admin:delete", "🗑️ プロ動画削除", 4),
        button("admin:stats", "📊 統計"),
        button("admin:health", "🩺 ヘルスチェック", 2))],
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
  // Handles both legacy action-row text inputs and Label (type 18)
  // wrappers around text/select/file components.
  const out = {};
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (typeof node.custom_id === "string" &&
        !UNSAFE_KEYS.has(node.custom_id) &&
        (node.value !== undefined || node.values !== undefined))
      out[node.custom_id] = node.value ?? node.values ?? "";
    for (const c of node.components ?? []) walk(c);
    if (node.component) walk(node.component);
  };
  for (const row of interaction.data?.components ?? []) walk(row);
  return out;
}
// File Upload (type 19) values are attachment ids; the attachments
// themselves arrive in data.resolved.attachments (same as slash
// attachment options), so parseOptions resolves them unchanged.
function modalFileIds(interaction) {
  const out = {};
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.type === 19 && typeof node.custom_id === "string" &&
        !UNSAFE_KEYS.has(node.custom_id))
      out[node.custom_id] = Array.isArray(node.values) ? node.values : [];
    for (const c of node.components ?? []) walk(c);
    if (node.component) walk(node.component);
  };
  for (const row of interaction.data?.components ?? []) walk(row);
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
  const byTech = Object.create(null);
  for (const e of entries) (byTech[e.technique] ??= []).push(e.overall);
  const lines = [`総解析数: **${entries.length}件**`];
  for (const [tech, scores] of Object.entries(byTech)) {
    const avg = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
    lines.push(`- ${TECH_LABELS[tech] ?? tech}: ${scores.length}件 / 平均${avg}点 / 最高${maxOf(scores)}点`);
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
    channel_id: interaction.channel_id ?? "",
    application_id: interaction.application_id ?? "",
    interaction_token: interaction.token ?? "",
  };
  const resp = await fetchWithTimeout(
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
    return { content: `❌ 管理者ジョブの起動に失敗しました（GitHub API ${resp.status}）。時間をおいて試してください。` };
  }
  const label = { add: "追加", edit: "編集", delete: "削除" }[action];
  return { content: `🛠️ プロ動画の${label}を実行中です（数十秒かかります）…` };
}

// ---- Button/select/modal UI (former slash commands) ----
// custom_id scheme:
//   panel:records | panel:stats:<category> | stats:run:<category>
//   stats:modal:<command>            (arg input for a record view)
//   panel:iq-menu | panel:iq | panel:match | modal:iq | modal:match
//   panel:analyze | panel:options | panel:tier|promode|protemplate|
//     hand|focus (option selects) | modal:analyze
// Record handlers keep their (env, interaction) shape; runInstant
// synthesizes a command interaction so every old handler is reused
// unchanged, including channel routing and ephemeral replies.
const INSTANT_HANDLERS = { pb: handlePb, pro: handlePro, help: handleHelp,
  mystats: handleMystats, quiz: handleQuiz,
  leaderboard: handleLeaderboard, compare: handleCompare, find: handleFind,
  voice: handleVoice, goal: handleGoal, drill: handleDrill,
  streak: handleStreak, report: handleReport, checklist: handleChecklist,
  badge: handleBadge, today: handleToday, next: handleNext,
  consistency: handleConsistency, forecast: handleForecast, axis: handleAxis,
  plan: handlePlan, warmup: handleWarmup, season: handleSeason,
  milestone: handleMilestone, calendar: handleCalendar, export: handleExport,
  sessions: handleSessions, peak: handlePeak, volume: handleVolume,
  recovery: handleRecovery, distribution: handleDistribution,
  balance: handleBalance, weekday: handleWeekday, focus: handleFocus,
  hour: handleHour, momentum: handleMomentum, grade: handleGrade,
  records: handleRecords, improve: handleImprove, tags: handleTags,
  recent: handleRecent, synergy: handleSynergy, dormant: handleDormant,
  climb: handleClimb, gap: handleGap, outlier: handleOutlier,
  comeback: handleComeback, range: handleRange, plateau: handlePlateau,
  firstlast: handleFirstlast, variety: handleVariety,
  percentile: handlePercentile, efficiency: handleEfficiency,
  axisgap: handleAxisgap, bestday: handleBestday, volatility: handleVolatility,
  heatmap: handleHeatmap, depth: handleDepth, weekend: handleWeekend,
  ceiling: handleCeiling, peakwindow: handlePeakwindow, rhythm: handleRhythm,
  weaktrend: handleWeaktrend, drought: handleDrought,
  sessionbest: handleSessionbest, techgap: handleTechgap, quality: handleQuality,
  coverage: handleCoverage, metrics: handleMetrics, genremix: handleGenremix,
  promix: handlePromix, shooting: handleShooting, handmix: handleHandmix,
  tagrate: handleTagrate, prouse: handleProuse, detecttrend: handleDetecttrend,
  archive: handleArchive, strongtrend: handleStrongtrend,
  techtrend: handleTechtrend, conftrend: handleConftrend,
  topclips: handleTopclips, floortrend: handleFloortrend,
  lowclips: handleLowclips, genretrend: handleGenretrend,
  recentbest: handleRecentbest, tagperf: handleTagperf,
  handperf: handleHandperf, mirrorperf: handleMirrorperf,
  voltrend: handleVoltrend, consisttrend: handleConsisttrend };

function syntheticCommand(interaction, name, opts = {}, resolved) {
  return { ...interaction,
    data: { name,
      options: Object.entries(opts)
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .map(([n, v]) => ({ name: n, value: v })),
      ...(resolved ? { resolved } : {}) } };
}

async function runInstant(env, interaction, ctx, name, opts = {}) {
  const handler = INSTANT_HANDLERS[name];
  if (!handler) return ephemeral("未対応の項目です。");
  const synthetic = syntheticCommand(interaction, name, opts);
  const channelGate = await checkChannelGate(env, synthetic);
  if (channelGate) return channelGate;
  logEvent("instant_ui", { command: name, user_id: userId(interaction) });
  return deferredWork(ctx, interaction, async () => {
    const resp = await handler(env, synthetic);
    const payload = await resp.json();
    return payload.data ?? { content: "結果を取得できませんでした。" };
  });
}

function statsSelectRow(category) {
  const cat = STATS_CATEGORIES[category];
  return { type: 1, components: [{
    type: 3, custom_id: `stats:run:${category}`,
    placeholder: `${cat.label} から選ぶ`,
    options: cat.items.map(([value, label]) => ({ label, value })) }] };
}
function recordsMenu() {
  return jsonResponse({ type: RESPONSE_MESSAGE, data: {
    flags: EPHEMERAL, allowed_mentions: NO_MENTIONS,
    content: "📊 **記録を見る**\nカテゴリを選ぶと、見たい項目の" +
      "セレクトが出ます（表示は自分だけ）。" +
      "📈-growth-log のパネルからも直接選べます。",
    components: [actionRow(...Object.entries(STATS_CATEGORIES)
      .map(([key, cat]) => button(`panel:stats:${key}`, cat.label, 2)))],
  }});
}
function iqMenu() {
  return jsonResponse({ type: RESPONSE_MESSAGE, data: {
    flags: EPHEMERAL, allowed_mentions: NO_MENTIONS,
    content: "🧠 **IQ・クイズ**\n" +
      "プロ解説と試合分析は🧠-match-iq（または専用チャンネル）で" +
      "実行できます。クイズとお手本はどこでもOK。",
    components: [actionRow(
      button("panel:iq", "🧠 プロ解説（IQ）"),
      button("panel:match", "🏒 試合分析"),
      button("help:quiz", "❓ クイズ", 2),
      button("help:pro", "🎬 プロお手本", 2))],
  }});
}

// Modal with Label (type 18) wrappers: Discord's current modal layout,
// required for File Upload (type 19) and select components in modals.
function labeledModal(customId, title, fields) {
  return jsonResponse({ type: RESPONSE_MODAL, data: {
    custom_id: customId, title,
    components: fields.map(f => ({
      type: 18, label: f.label,
      ...(f.description ? { description: f.description } : {}),
      component: f.component })),
  }});
}
const textField = (id, placeholder, required = false) =>
  ({ type: 4, custom_id: id, style: 1, required,
     ...(placeholder ? { placeholder } : {}) });
const fileField = (id, required = true) =>
  ({ type: 19, custom_id: id, required,
     min_values: required ? 1 : 0, max_values: 1,
     file_types: ["video"] });

function analyzeModal() {
  return labeledModal("modal:analyze", "🎥 動画を解析する", [
    { label: "自分の動画（必須・15秒くらいまで）",
      component: fileField("video") },
    { label: "比較対象の動画（任意・自前プロと比較する時だけ）",
      component: fileField("pro_video", false) },
    { label: "タグ（任意・例: 試合前,膝）",
      component: textField("tags", "あとで記録検索に使えます") },
    { label: "開始秒（任意）", component: textField("start", "例: 2") },
    { label: "終了秒（任意）", component: textField("end", "例: 12") },
  ]);
}
function iqModal() {
  return labeledModal("modal:iq", "🧠 プロ解説（IQ）", [
    { label: "YouTube動画のURL（必須）",
      component: textField("youtube_url", "https://www.youtube.com/watch?v=…", true) },
    { label: "開始秒（任意）", component: textField("start", "例: 30") },
    { label: "終了秒（任意）", component: textField("end", "例: 90") },
  ]);
}
function matchModal() {
  return labeledModal("modal:match", "🏒 試合分析", [
    { label: "自分の試合クリップ（必須・60秒以内推奨）",
      component: fileField("video") },
  ]);
}

// Arg input for record views that used to take slash options. Blank =
// the old default (latest technique / auto / PB+5 etc).
const STATS_MODAL_FIELDS = {
  pb: [["drill", "種目（空欄=全種目）"]],
  leaderboard: [["drill", "種目（空欄=全種目）"]],
  compare: [["drill", "種目（空欄=最新の種目）"]],
  drill: [["drill", "種目（空欄=直近の記録から）"]],
  consistency: [["drill", "種目（空欄=最新の種目）"]],
  find: [["query", "タグ/種目名/日付(2026-12)等（空欄=最新）"],
         ["min_score", "この点数以上だけ（空欄=全部）"]],
  goal: [["target", "目標点（空欄=自己ベスト+5）"],
         ["drill", "種目（空欄=最新の種目）"]],
  forecast: [["target", "目標点（空欄=自己ベスト+5）"],
             ["drill", "種目（空欄=最新の種目）"]],
  checklist: [["genre", "ジャンル（空欄=共通）"]],
  warmup: [["genre", "ジャンル（空欄=共通）"]],
  pro: [["genre", "ジャンル（空欄=全部）"],
        ["drill", "種目（空欄=全部）"]],
};
const DRILL_HINT = "ストライド/クロス/ハンドリング/リスト/スラップ/パス";
const GENRE_HINT = "スケート/ハンドリング/スケート+ハンドリング/シュート/パス";
function statsArgModal(name) {
  const label = Object.values(STATS_CATEGORIES)
    .flatMap(c => c.items).find(([n]) => n === name)?.[1] ?? name;
  return labeledModal(`stats:modal:${name}`, label,
    STATS_MODAL_FIELDS[name].map(([id, fieldLabel]) => ({
      label: fieldLabel,
      component: textField(id,
        id === "drill" ? DRILL_HINT : id === "genre" ? GENRE_HINT : ""),
    })));
}
// Accept technique/genre values or their Japanese labels from modals.
function normalizeDrill(v) {
  const t = String(v ?? "").trim();
  if (!t) return "";
  if (TECH_LABELS[t]) return t;
  const byLabel = Object.entries(TECH_LABELS).find(([, l]) => l === t)?.[0];
  if (byLabel) return byLabel;
  const alias = { "ストライド": "forward_stride", "クロス": "crossover",
    "ハンドリング": "stickhandling", "リスト": "wrist_shot",
    "リストショット": "wrist_shot", "スラップ": "slap_shot",
    "スラップショット": "slap_shot", "パス": "sweep_pass" };
  return alias[t] ?? "__invalid__";
}
function normalizeGenre(v) {
  const t = String(v ?? "").trim();
  if (!t) return "";
  if (GENRE_LABELS[t]) return t;
  return Object.entries(GENRE_LABELS).find(([, l]) => l === t)?.[0]
    ?? "__invalid__";
}
function statsModalOpts(name, values) {
  const opts = {};
  for (const [id] of STATS_MODAL_FIELDS[name] ?? []) {
    const raw = String(values[id] ?? "").trim();
    if (!raw) continue;
    if (id === "drill") opts.drill = normalizeDrill(raw);
    else if (id === "genre") opts.genre = normalizeGenre(raw);
    else if (id === "target" || id === "min_score") {
      const n = Number(raw);
      if (!Number.isFinite(n)) return null;
      opts[id] = n;
    } else opts[id] = raw.slice(0, 80);
  }
  if (opts.drill === "__invalid__" || opts.genre === "__invalid__")
    return null;
  return opts;
}

// ⚙️ analyze options: five selects, remembered 15 min (prefCache).
function optionsMenu() {
  const sel = (id, placeholder, options) => ({ type: 1, components: [{
    type: 3, custom_id: id, placeholder,
    options: options.map(([value, label]) => ({ label, value })) }] });
  return jsonResponse({ type: RESPONSE_MESSAGE, data: {
    flags: EPHEMERAL, allowed_mentions: NO_MENTIONS,
    content: "⚙️ **解析オプション**（選んだ内容は15分間覚えます）\n" +
      "ジャンルは専用チャンネルのセレクト、" +
      "それ以外はここで選んでから「🎥 動画を解析する」を押してください。",
    components: [
      sel("panel:tier", "解析版（省略=通常版）", [
        ["standard", "通常版（速い・おすすめ）"],
        ["pro", "上位版 Colab GPU（精密・数分〜10分）"]]),
      sel("panel:promode", "比べる相手（省略=自動）", [
        ["auto", "自動で選ぶ（おすすめ）"],
        ["template", "お手本リストから選ぶ"],
        ["custom", "自分の動画と比べる"]]),
      sel("panel:protemplate", "お手本テンプレート（リスト選択時）", [
        ["pro_stride_side", "フォワードストライド"],
        ["pro_crossover_front", "クロスオーバー"],
        ["pro_handling_front", "スティックハンドリング"],
        ["pro_wrist_shot_side", "リストショット"],
        ["pro_slap_shot_front", "スラップショット"],
        ["pro_sweep_pass_front", "スイープパス"]]),
      sel("panel:hand", "利き手（省略=右利き）", [
        ["right", "右利き"], ["left", "左利き"]]),
      sel("panel:focus", "画面で自分がいる位置（複数人映る時）", [
        ["left", "左"], ["center", "中央"], ["right", "右"]]),
    ],
  }});
}
const PREF_SELECTS = {
  "panel:tier": ["tier", { standard: "通常版", pro: "上位版 Colab GPU" }],
  "panel:promode": ["pro_mode", { auto: "自動で選ぶ",
    template: "お手本リストから選ぶ", custom: "自分の動画と比べる" }],
  "panel:protemplate": ["pro_template", {}],
  "panel:hand": ["hand", { right: "右利き", left: "左利き" }],
  "panel:focus": ["focus", { left: "左", center: "中央", right: "右" }],
};

// Shared dispatch path for /analyze, /iq, /match and their modals:
// maintenance -> channel routing -> input gate -> quota -> dispatch.
async function dispatchCommand(env, interaction, ctx,
                               { ephemeralAck = false } = {}) {
  applyPreferences(interaction);
  const gate = checkMaintenance(env, interaction) ??
    await checkChannelGate(env, interaction) ??
    checkAnalyzeGate(env, interaction) ??
    checkDailyQuota(env, interaction);
  if (gate) return gate;
  const resolved = interaction.data.name === "analyze"
    ? resolveDrill(env, interaction) : { drill: "", source: "n/a" };
  if (resolved.source !== "auto" && resolved.source !== "n/a")
    logEvent("drill_resolved", { source: resolved.source,
      drill: resolved.drill, user_id: userId(interaction) });
  ctx.waitUntil((async () => {
    const ok = await dispatchWorkflow(env, interaction,
      { drill: resolved.drill });
    if (ok && ephemeralAck)
      await editOriginal(interaction, { content:
        "🎥 解析を開始しました。数分待つと結果がスレッドに届きます。" });
  })());
  return jsonResponse({ type: RESPONSE_DEFERRED,
    ...(ephemeralAck ? { data: { flags: EPHEMERAL } } : {}) });
}

function handleComponent(env, interaction, ctx) {
  ctxRef.current = ctx;
  const id = String(interaction.data?.custom_id ?? "");
  if (id === "panel:genre") {
    const genre = interaction.data?.values?.[0] ?? "auto";
    setGenrePreference(userId(interaction), genre);
    return (async () => {
      const kind = await lookupChannelKind(env, interaction.channel_id);
      const inPrivate = kind === "private" || kind === "thread";
      return ephemeral(
        `✅ ジャンル「${GENRE_LABELS[genre] ?? genre}」を覚えました（15分間）。\n` +
        (inPrivate
          ? "あとは「🎥 動画を解析する」ボタンを押して動画を選ぶだけです" +
            "（必須は動画だけ）。"
          : "解析は自分専用チャンネルの中で行います。" +
            "下のボタンで作って、その中で「🎥 動画を解析する」を" +
            "押してください（必須は動画だけ）。"),
        { components: [actionRow(inPrivate
          ? button("panel:analyze", "🎥 動画を解析する", 3)
          : button("panel:private", "🔒 プライベート解析チャンネルを作る"))] });
    })();
  }
  if (id === "help:category") {
    const cat = interaction.data?.values?.[0] ?? "analyze";
    const texts = {
      analyze: "🎯 **動画解析**\n①🔒専用チャンネルを作る ②その中で「🎥 動画を解析する」ボタンで動画を選ぶ（必須は動画だけ） ③数分待つ。\nジャンル・解析版・比べる相手は⚙️オプションで任意。15秒程度・全身が大きく映る動画が精度◎。",
      records: "📈 **記録**\n📌-はじめに の「📊 記録を見る」か、📈-growth-log のカテゴリ別セレクトから選ぶだけ（表示は自分だけ）。成績・自己ベスト・推移・弱点・習慣まで全カテゴリあります。",
      iq: "🧠 **IQ・試合**\n🧠-match-iq のボタンから、プロ解説（YouTube URL入力）・試合分析（動画選択）・戦術クイズ。",
      voice: VOICE_GUIDE,
      share: "🌐 **共有**\n解析結果は専用チャンネル内だけ。結果下のボタンでDM送信・全体共有（確認ステップあり、実体コピーなので専用チャンネルを消しても残ります）。",
    };
    return ephemeral(texts[cat] ?? texts.analyze);
  }
  if (id === "panel:records") return recordsMenu();
  if (id === "panel:iq-menu") return iqMenu();
  if (id.startsWith("panel:stats:")) {
    const category = id.slice("panel:stats:".length);
    if (!STATS_CATEGORIES[category]) return ephemeral("未対応のカテゴリです。");
    return jsonResponse({ type: RESPONSE_MESSAGE, data: {
      flags: EPHEMERAL, allowed_mentions: NO_MENTIONS,
      content: `${STATS_CATEGORIES[category].label} — 見たい項目を選んでください` +
        "（表示は自分だけ）。",
      components: [statsSelectRow(category)] } });
  }
  if (id.startsWith("stats:run:")) {
    const category = id.slice("stats:run:".length);
    const name = interaction.data?.values?.[0] ?? "";
    const valid = STATS_CATEGORIES[category]?.items
      .some(([n]) => n === name);
    if (!valid) return ephemeral("未対応の項目です。");
    if (STATS_ARG_COMMANDS.has(name)) return statsArgModal(name);
    return runInstant(env, interaction, ctx, name);
  }
  if (id === "panel:options") return optionsMenu();
  if (PREF_SELECTS[id]) {
    const [key, labels] = PREF_SELECTS[id];
    const value = interaction.data?.values?.[0] ?? "";
    setPreference(userId(interaction), key, value);
    return ephemeral(
      `✅ ${labels[value] ?? value} を覚えました（15分間）。` +
      "「🎥 動画を解析する」を押すと反映されます。",
      { components: [actionRow(
        button("panel:analyze", "🎥 動画を解析する", 3))] });
  }
  if (id === "panel:analyze") {
    return (async () => {
      const kind = await lookupChannelKind(env, interaction.channel_id);
      if (!isAdmin(env, interaction) &&
          kind !== "private" && kind !== "thread")
        return ephemeral(
          "🔒 解析は**自分専用チャンネル**の中で行います。" +
          "下のボタンで作って、その中で「🎥 動画を解析する」を押してください。",
          { components: [actionRow(
            button("panel:private", "🔒 プライベート解析チャンネルを作る"))] });
      return checkMaintenance(env, interaction) ?? analyzeModal();
    })();
  }
  if (id === "panel:iq" || id === "panel:match") {
    return (async () => {
      const kind = await lookupChannelKind(env, interaction.channel_id);
      if (!isAdmin(env, interaction) &&
          !["match_iq", "private", "thread"].includes(kind)) {
        const ids = channelIds(env);
        return ephemeral(
          `📍 この機能は <#${ids.match_iq}>（🧠-match-iq）か` +
          "🔒プライベート解析チャンネルで使えます。");
      }
      return checkMaintenance(env, interaction) ??
        (id === "panel:iq" ? iqModal() : matchModal());
    })();
  }
  if (id === "help:pro") return handlePro(env, interaction, true);
  if (id === "help:pb") return handlePb(env, interaction, true);
  if (id === "help:quiz") return handleQuiz(env, interaction);
  if (id.startsWith("quiz:ans:")) return checkActionCooldown(env, interaction, "quiz", 3_000) ?? answerQuiz(env, interaction, ctx);
  if (id.startsWith("result:graph:")) {
    const cd = checkActionCooldown(env, interaction, "graph", 30_000);
    if (cd) return cd;
    return (async () => await checkResultOwner(env, interaction) ??
      deferredWork(ctx, interaction,
        () => dispatchGraph(env, interaction)))();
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
    const cd = checkActionCooldown(env, interaction, "share", 30_000);
    if (cd) return cd;
    return deferredWork(ctx, interaction, () => dispatchCopy(
      env, interaction, "share",
      { channelId, messageId, entryRef: entryId }));
  }
  if (id === "mystats:toggle-leaderboard") {
    return deferredWork(ctx, interaction, async () => {
      const uid = userId(interaction);
      const next = !leaderboardOptedOut(await fetchUserSettings(env), uid);
      return dispatchUserData(env, interaction, "set_leaderboard", next);
    });
  }
  if (id === "mystats:delete") {
    return (async () => {
      const uid = userId(interaction);
      let mine = 0, quiz = 0;
      try {
        mine = ((await fetchHistory(env)).entries ?? [])
          .filter(e => e.user_id === uid).length;
      } catch { /* counts are best-effort */ }
      quiz = (await fetchQuizScores(env))
        .filter(e => e.user_id === uid).length;
      return jsonResponse({ type: RESPONSE_MESSAGE, data: {
        flags: EPHEMERAL,
        content: `🗑️ あなたの記録を全削除しますか？\n` +
          `対象: 解析記録 ${mine}件・クイズ記録 ${quiz}件・失敗記録・設定。\n` +
          "投稿済みのDiscordメッセージと週次バックアップ（最大8世代）は" +
          "残ります。この操作は取り消せません。",
        components: [actionRow(
          button("mystats:delete-ok", "🗑️ 削除する", 4),
          button("mystats:delete-cancel", "やめる", 2))],
      }});
    })();
  }
  if (id === "mystats:delete-cancel") {
    return jsonResponse({ type: 7, data: {
      content: "削除をやめました。", components: [] } });
  }
  if (id === "mystats:delete-ok") {
    return deferredWork(ctx, interaction,
      () => dispatchUserData(env, interaction, "delete_my_data", null));
  }
  if (id.startsWith("result:retry:")) {
    const owner = id.split(":")[3];
    if (owner && owner !== userId(interaction) && !isAdmin(env, interaction)) {
      return ephemeral("この結果の所有者か管理者だけが使えます。");
    }
    const maintenance = checkMaintenance(env, interaction);
    if (maintenance) return maintenance;
    const quota = checkDailyQuota(env, interaction);
    if (quota) return quota;
    const cooled = checkCooldown(env, interaction);
    if (cooled) return cooled;
    return deferredWork(ctx, interaction,
      () => dispatchRetry(env, interaction));
  }
  if (id.startsWith("result:mirror:")) {
    return (async () => await checkResultOwner(env, interaction) ??
      checkMaintenance(env, interaction) ??
      checkDailyQuota(env, interaction) ??
      checkCooldown(env, interaction) ??
      deferredWork(ctx, interaction,
        () => dispatchMirror(env, interaction)))();
  }
  if (id === "panel:verify") {
    return checkActionCooldown(env, interaction, "verify", 10_000) ??
      needToken(env) ?? deferredWork(ctx, interaction,
      () => verifyMember(env, interaction));
  }
  if (id === "panel:private") {
    return checkActionCooldown(env, interaction, "private", 30_000) ??
      needToken(env) ?? deferredWork(ctx, interaction,
      () => createPrivateChannel(env, interaction));
  }
  if (id === "private:delete") {
    return needToken(env) ?? deferredWork(ctx, interaction,
      () => deletePrivateChannel(env, interaction));
  }
  if (id.startsWith("result:pro-custom:") || id.startsWith("result:pro:")) {
    const owner = id.split(":")[3];
    if (owner && owner !== userId(interaction) && !isAdmin(env, interaction)) {
      return ephemeral("この結果の所有者か管理者だけが使えます。");
    }
    if (id.startsWith("result:pro-custom:") ||
        interaction.data?.values?.[0] === "custom") {
      return ephemeral(CUSTOM_PRO_GUIDE);
    }
    const maintenance = checkMaintenance(env, interaction);
    if (maintenance) return maintenance;
    const quota = checkDailyQuota(env, interaction);
    if (quota) return quota;
    const cooled = checkCooldown(env, interaction);
    if (cooled) return cooled;
    return deferredWork(ctx, interaction,
      () => dispatchProChange(env, interaction));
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
    if (id === "admin:health") return deferredWork(ctx, interaction, () => adminHealth(env));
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
  const values = modalValues(interaction);
  const files = modalFileIds(interaction);
  const num = (v) => {
    const t = String(v ?? "").trim();
    return t === "" ? undefined : Number(t);
  };
  if (id === "modal:analyze" || id === "modal:match") {
    const name = id === "modal:analyze" ? "analyze" : "match";
    if (!files.video?.[0])
      return ephemeral("❌ 動画が選ばれていません。" +
        "もう一度「🎥 動画を解析する」から選ぶか、" +
        "`/analyze` で動画を添付してください。");
    const opts = { video: files.video[0] };
    if (name === "analyze") {
      if (files.pro_video?.[0]) opts.pro_video = files.pro_video[0];
      if (String(values.tags ?? "").trim())
        opts.tags = String(values.tags).trim().slice(0, 120);
      opts.start = num(values.start);
      opts.end = num(values.end);
    }
    const synthetic = syntheticCommand(interaction, name, opts,
      interaction.data?.resolved);
    return dispatchCommand(env, synthetic, ctx, { ephemeralAck: true });
  }
  if (id === "modal:iq") {
    const synthetic = syntheticCommand(interaction, "iq", {
      youtube_url: String(values.youtube_url ?? "").trim(),
      start: num(values.start), end: num(values.end) });
    return dispatchCommand(env, synthetic, ctx, { ephemeralAck: true });
  }
  if (id.startsWith("stats:modal:")) {
    const name = id.slice("stats:modal:".length);
    if (!STATS_ARG_COMMANDS.has(name)) return ephemeral("未対応のフォームです。");
    const opts = statsModalOpts(name, values);
    if (opts === null)
      return ephemeral("❌ 入力を確認してください（種目・ジャンルは" +
        "選択肢の名前、点数は数字で。空欄は既定値になります）。");
    return runInstant(env, interaction, ctx, name, opts);
  }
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
      return new Response("見つかりません", { status: 404 });
    }
    const bodyText = await request.text();
    const valid = await verifySignature(request, bodyText, env.DISCORD_PUBLIC_KEY);
    if (!valid) {
      logEvent("invalid_signature", {});
      return new Response("署名が不正です", { status: 401 });
    }
    let interaction;
    try {
      interaction = JSON.parse(bodyText);
    } catch {
      return new Response("リクエスト形式が不正です", { status: 400 });
    }
    if (interaction.type === INTERACTION_PING) {
      return jsonResponse({ type: RESPONSE_PONG });
    }
    if (interaction.type === INTERACTION_COMMAND &&
        INSTANT_COMMANDS.has(interaction.data?.name)) {
      const channelGate = await checkChannelGate(env, interaction);
      if (channelGate) return channelGate;
      logEvent("instant_command", { command: interaction.data.name,
        user_id: userId(interaction) });
      const handler = INSTANT_HANDLERS[interaction.data.name];
      // GitHub-backed handlers can exceed Discord's 3s ack window:
      // defer ephemerally, then edit the original with the result.
      return deferredWork(ctx, interaction, async () => {
        const resp = await handler(env, interaction);
        const payload = await resp.json();
        return payload.data ?? { content: "結果を取得できませんでした。" };
      });
    }
    if (interaction.type === INTERACTION_COMPONENT) {
      return handleComponent(env, interaction, ctx);
    }
    if (interaction.type === INTERACTION_MODAL) {
      return handleModal(env, interaction, ctx);
    }
    if (interaction.type === INTERACTION_COMMAND &&
        interaction.data?.name === "admin") {
      if (!isAdmin(env, interaction))
        return ephemeral("管理者だけが使えます。");
      // Admin is exempt from channel routing (lockout safety); the
      // panel itself is ephemeral and admin-only.
      return adminPanel(env);
    }
    if (interaction.type === INTERACTION_COMMAND &&
        KNOWN_COMMANDS.has(interaction.data?.name)) {
      return dispatchCommand(env, interaction, ctx);
    }
    return jsonResponse({
      type: 4,
      data: { content: "未対応のコマンドです。`/help` で使い方を確認してください。", flags: 64 },
    });
  },
};

export const __test = { handleComponent, handleModal, checkResultOwner, checkTimeRange, handlePb,
  verifyMember,
  handleLeaderboard, handleCompare, handleFind, entryHaystack, handleVoice, VOICE_GUIDE, handleGoal, goalLines, handleDrill, AXIS_DRILLS, handleStreak, streakLines, handleReport, reportLines, handleBadge, badgeLines, handleToday, todayLines, handleNext, nextLines, handleConsistency, consistencyLines, handleForecast, forecastLines, handleAxis, axisLines, handlePlan, planLines, handleWarmup, WARMUPS, handleSeason, seasonLines, handleMilestone, milestoneLines, handleCalendar, calendarLines, handleExport, exportLines, handleSessions, sessionLines, handlePeak, peakLines, handleVolume, volumeLines, handleRecovery, recoveryLines, handleDistribution, distributionLines, handleBalance, balanceLines, handleWeekday, weekdayLines, handleFocus, focusLines, handleHour, hourLines, handleMomentum, momentumLines, handleGrade, gradeLines, handleRecords, recordLines, handleImprove, improveLines, handleTags, tagLines, handleRecent, recentLines, handleSynergy, synergyLines, handleDormant, dormantLines, handleClimb, climbLines, handleGap, gapLines, handleOutlier, outlierLines, handleComeback, comebackLines, handleRange, rangeLines, handlePlateau, plateauLines, handleFirstlast, firstlastLines, handleVariety, varietyLines, handlePercentile, percentileLines, handleEfficiency, efficiencyLines, handleAxisgap, axisgapLines, handleBestday, bestdayLines, handleVolatility, volatilityLines, handleHeatmap, heatmapLines, handleDepth, depthLines, handleWeekend, weekendLines, handleCeiling, ceilingLines, handlePeakwindow, peakwindowLines, handleRhythm, rhythmLines, handleWeaktrend, weaktrendLines, handleDrought, droughtLines, handleSessionbest, sessionbestLines, handleTechgap, techgapLines, handleQuality, qualityLines, handleCoverage, coverageLines, handleMetrics, metricsLines, handleGenremix, genremixLines, handlePromix, promixLines, handleShooting, shootingLines, handleHandmix, handmixLines, handleTagrate, tagrateLines, handleProuse, prouseLines, handleDetecttrend, detecttrendLines, handleArchive, archiveLines, handleStrongtrend, strongtrendLines, handleTechtrend, techtrendLines, handleConftrend, conftrendLines, handleTopclips, topclipsLines, handleFloortrend, floortrendLines, handleLowclips, lowclipsLines, handleGenretrend, genretrendLines, handleRecentbest, recentbestLines, handleTagperf, tagperfLines, handleHandperf, handperfLines, handleMirrorperf, mirrorperfLines, handleVoltrend, voltrendLines, handleConsisttrend, consisttrendLines, safeMessageUrl, mdText, maxOf, minOf, validEntries, handleChecklist, SHOOT_CHECKLISTS, embedReply, compareLines, handlePro, dispatchRetry, dispatchUserData,
  checkMaintenance, maintenanceMessage, adminPanel, adminHealth,
  leaderboardOptedOut, mystatsComponents,
  handleHelp, handleMystats, handleQuiz, answerQuiz, sparkline,
  dispatchCopy, dispatchMirror, shareConfirm, genreSelect, verifySignature,
  isDiscordCdnUrl, isYoutubeUrl, checkDailyQuota, checkAnalyzeGate,
  parseOptions, modalValues, resolveProSelection, resolveTier, resolveDrill, setGenrePreference,
  genreCache, checkChannelGate, channelKind, lookupChannelKind,
  dispatchReanalyze, dispatchProChange, CUSTOM_PRO_GUIDE,
  STATS_CATEGORIES, STATS_ARG_COMMANDS, INSTANT_HANDLERS, runInstant,
  recordsMenu, iqMenu, optionsMenu, analyzeModal, iqModal, matchModal,
  statsArgModal, statsModalOpts, normalizeDrill, normalizeGenre,
  modalFileIds, syntheticCommand, dispatchCommand, setPreference,
  getPreferences, applyPreferences, prefCache };
