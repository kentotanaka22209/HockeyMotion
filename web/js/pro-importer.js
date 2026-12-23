/**
 * 1-Tap In-App Pro Video Registration: extracts pose + stick/puck + hymotion-v2 JSON
 * directly on-device and stores both the video Blob and template JSON in IndexedDB.
 */
import { extractVideoFramesAndPose } from "./pose-engine.js";
import { runFullPipeline } from "../workers/analyzer-worker.js";
import { saveCustomProTemplate } from "./storage-sync.js";

export async function importProVideoFile(file, options = {}, onProgress = () => {}) {
  const { title, techniqueOverride = "auto", surfacePreset = "auto", rules = null } = options;
  const extracted = await extractVideoFramesAndPose(file, onProgress);

  onProgress("プロお手本データを構築中...", 0.85);
  const id = `custom_pro_${Date.now()}`;
  const res = runFullPipeline(
    {
      framesBuffers: extracted.framesBuffers,
      width: extracted.width,
      height: extracted.height,
      poseFramesPx: extracted.poseFramesPx,
      fps: extracted.fps,
      surfacePreset,
      proTemplates: {},
      selectedTemplateKey: techniqueOverride === "auto" ? "auto" : techniqueOverride,
      autoTrim: true,
      clipId: id,
      title: title || file.name.replace(/\.[^.]+$/, ""),
      rules,
    },
    (stage, p) => onProgress(stage, p)
  );

  const templateDoc = {
    ...res.result,
    meta: {
      ...res.result.meta,
      clip_id: id,
      title: title || file.name.replace(/\.[^.]+$/, ""),
      technique: techniqueOverride === "auto" ? res.autoAttr.technique : techniqueOverride,
      is_custom_pro: true,
    },
    comparison: null,
  };

  await saveCustomProTemplate(templateDoc, file);
  onProgress("プロお手本に登録しました！", 1.0);
  if (extracted.ownsUrl) URL.revokeObjectURL(extracted.videoUrl);
  return templateDoc;
}
