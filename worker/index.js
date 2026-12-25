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

const INTERACTION_PING = 1;
const INTERACTION_COMMAND = 2;
const RESPONSE_PONG = 1;
const RESPONSE_DEFERRED = 5;
const KNOWN_COMMANDS = new Set(["analyze", "iq", "match"]);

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
    video = { url: a.url, filename: a.filename ?? "video.mp4" };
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
        KNOWN_COMMANDS.has(interaction.data?.name)) {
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
