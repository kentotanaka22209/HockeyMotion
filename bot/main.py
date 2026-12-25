"""HockeyMotion Discord Bot.

Slash commands:
  /analyze video [drill] [start] [end] [focus] -> thread with 4 deliverables
  /iq youtube_url [start] [end]                -> Gemini tactical commentary
  /match video                                 -> Gemini match-clip analysis

Token comes from DISCORD_TOKEN env only. GEMINI_API_KEY is optional.
"""
from __future__ import annotations

import asyncio
import json
import os
import tempfile
from pathlib import Path
from typing import Optional

import discord
from discord import app_commands

import gemini
import pipeline
import render
from store import Store

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("BOT_DATA_DIR", ROOT / "bot" / "data"))
store = Store(DATA_DIR / "history.sqlite3")
analyze_lock = asyncio.Lock()  # serial processing, protects CPU/RAM


class HockeyBot(discord.Client):
    def __init__(self):
        intents = discord.Intents.default()
        intents.message_content = True
        super().__init__(intents=intents)
        self.tree = app_commands.CommandTree(self)

    async def setup_hook(self):
        guild_id = os.environ.get("DISCORD_GUILD_ID")
        if guild_id:  # instant command sync for the home server
            guild = discord.Object(id=int(guild_id))
            self.tree.copy_global_to(guild=guild)
            await self.tree.sync(guild=guild)
        else:
            await self.tree.sync()


bot = HockeyBot()
DRILL_CHOICES = [app_commands.Choice(name="自動分類", value="auto")] + [
    app_commands.Choice(name=pipeline.RULES["techniques"][t]["label"], value=t)
    for t in pipeline.TECHNIQUES]
FOCUS_CHOICES = [app_commands.Choice(name=n, value=v)
                 for n, v in (("左", "left"), ("中央", "center"), ("右", "right"))]


async def _thread_for(interaction: discord.Interaction, name: str):
    msg = await interaction.original_response()
    try:
        return await msg.create_thread(name=name[:100])
    except discord.HTTPException:
        return interaction.channel


@bot.tree.command(name="analyze", description="動画を解析して骨格・スコア・プロ比較を返す")
@app_commands.describe(video="解析する動画", drill="種目（省略で自動分類）",
                       start="開始秒", end="終了秒", focus="自分が映る位置")
@app_commands.choices(drill=DRILL_CHOICES, focus=FOCUS_CHOICES)
async def analyze_cmd(interaction: discord.Interaction, video: discord.Attachment,
                      drill: Optional[str] = None, start: Optional[float] = None,
                      end: Optional[float] = None, focus: Optional[str] = None):
    await interaction.response.defer(thinking=True)
    if not (video.content_type or "").startswith("video"):
        await interaction.followup.send("動画ファイルを添付してください。")
        return
    thread = await _thread_for(interaction, f"解析 {video.filename}")
    await thread.send("⏳ 受付完了。骨格抽出中…（直列処理のため順番待ちの場合あり）")
    async with analyze_lock:
        with tempfile.TemporaryDirectory() as td:
            work = Path(td)
            src = work / Path(video.filename).name
            await video.save(src)
            try:
                result = await asyncio.to_thread(
                    pipeline.analyze_video, src, work / "out",
                    None if drill in (None, "auto") else drill,
                    start or 0.0, end, focus or "center", video.filename)
                best = store.best(result["technique"])
                overlay = await asyncio.to_thread(
                    render.overlay_video, result, work / "overlay.mp4")
                compare = await asyncio.to_thread(
                    render.compare_video, result, work / "compare.mp4")
                card = render.score_card(result, work / "score.png", best)
                cues = render.coaching_cues(result, best)
                doc_json = work / "analysis.hymotion.json"
                doc_json.write_text(json.dumps(result["doc"], ensure_ascii=False),
                                    encoding="utf-8")
                row_id = store.add(result["doc"])
                sent = await thread.send(
                    cues, files=[discord.File(card), discord.File(overlay),
                                 discord.File(compare), discord.File(doc_json)])
                store.set_message_url(row_id, sent.jump_url)
            except Exception as exc:  # surface the reason, keep bot alive
                await thread.send(f"解析に失敗しました: {exc}")


@bot.tree.command(name="iq", description="プロの試合動画（YouTube URL）を戦術解説")
@app_commands.describe(youtube_url="YouTube動画URL", start="開始秒", end="終了秒")
async def iq_cmd(interaction: discord.Interaction, youtube_url: str,
                 start: Optional[float] = None, end: Optional[float] = None):
    await interaction.response.defer(thinking=True)
    thread = await _thread_for(interaction, "IQ解説")
    try:
        text = await asyncio.to_thread(gemini.iq_youtube, youtube_url, start, end)
    except Exception as exc:
        text = None
        await thread.send(f"Gemini呼び出しに失敗しました: {exc}")
        return
    if text is None:
        await thread.send("GEMINI_API_KEY が未設定です。bot/README.md の手順で設定してください。")
        return
    for i in range(0, len(text), 1900):
        await thread.send(text[i:i + 1900])


@bot.tree.command(name="match", description="自分の試合切り抜きを戦術・判断分析")
@app_commands.describe(video="試合クリップ（60秒以内推奨）")
async def match_cmd(interaction: discord.Interaction, video: discord.Attachment):
    await interaction.response.defer(thinking=True)
    thread = await _thread_for(interaction, f"試合分析 {video.filename}")
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / Path(video.filename).name
        await video.save(src)
        try:
            text = await asyncio.to_thread(gemini.match_video, src)
        except Exception as exc:
            await thread.send(f"Gemini呼び出しに失敗しました: {exc}")
            return
    if text is None:
        await thread.send("GEMINI_API_KEY が未設定です。bot/README.md の手順で設定してください。")
        return
    for i in range(0, len(text), 1900):
        await thread.send(text[i:i + 1900])


def main():
    token = os.environ.get("DISCORD_TOKEN")
    if not token:
        raise SystemExit("DISCORD_TOKEN env is required (see bot/README.md)")
    bot.run(token)


if __name__ == "__main__":
    main()
