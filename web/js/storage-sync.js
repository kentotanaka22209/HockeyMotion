/**
 * IndexedDB persistence for practice history & custom Pro video library,
 * .hymotion.json file export/import, and optional GitHub Contents API cloud sync.
 */
const DB_NAME = "hockey_motion_v2";
const DB_VERSION = 1;
const STORE_HISTORY = "history";
const STORE_CUSTOM_PRO = "custom_pro";

function openDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_HISTORY)) {
        db.createObjectStore(STORE_HISTORY, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_CUSTOM_PRO)) {
        db.createObjectStore(STORE_CUSTOM_PRO, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function savePracticeSession(doc) {
  const db = await openDB();
  const id = doc.meta?.clip_id || `session_${Date.now()}`;
  const entry = {
    id,
    created_at: doc.meta?.created_at || new Date().toISOString(),
    title: doc.meta?.title || doc.meta?.technique,
    technique: doc.meta?.technique,
    overall: doc.scores?.overall ?? 0,
    summary: doc.summary,
    doc,
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_HISTORY, "readwrite");
    tx.objectStore(STORE_HISTORY).put(entry);
    tx.oncomplete = () => resolve(entry);
    tx.onerror = () => reject(tx.error);
  });
}

export async function listPracticeSessions() {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_HISTORY, "readonly");
      const req = tx.objectStore(STORE_HISTORY).getAll();
      req.onsuccess = () => {
        const items = req.result || [];
        items.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function deletePracticeSession(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_HISTORY, "readwrite");
    tx.objectStore(STORE_HISTORY).delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveCustomProTemplate(templateDoc, videoBlob) {
  const db = await openDB();
  const id = templateDoc.meta.clip_id;
  const entry = {
    id,
    created_at: templateDoc.meta.created_at,
    title: templateDoc.meta.title,
    technique: templateDoc.meta.technique,
    doc: templateDoc,
    videoBlob,
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_PRO, "readwrite");
    tx.objectStore(STORE_CUSTOM_PRO).put(entry);
    tx.oncomplete = () => resolve(entry);
    tx.onerror = () => reject(tx.error);
  });
}

export async function listCustomProTemplates() {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CUSTOM_PRO, "readonly");
      const req = tx.objectStore(STORE_CUSTOM_PRO).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function deleteCustomProTemplate(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_PRO, "readwrite");
    tx.objectStore(STORE_CUSTOM_PRO).delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

export function downloadJsonFile(doc, filename) {
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || `${doc.meta?.clip_id || "clip"}.hymotion.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// GitHub Contents API optional cloud sync (user token stored strictly in localStorage)
const SYNC_KEY = "hm_github_sync_cfg";

export function loadGitHubSyncConfig() {
  try {
    return JSON.parse(localStorage.getItem(SYNC_KEY) || "null") || { repo: "kentotanaka22209/HockeyMotion", path: "user_sync/history.json", token: "" };
  } catch {
    return { repo: "kentotanaka22209/HockeyMotion", path: "user_sync/history.json", token: "" };
  }
}

export function saveGitHubSyncConfig(cfg) {
  localStorage.setItem(SYNC_KEY, JSON.stringify(cfg));
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export async function pushHistoryToGitHub(sessions, cfg) {
  if (!cfg.token || !cfg.repo) throw new Error("GitHubリポジトリとPersonal Access Tokenを入力してください。");
  const apiUrl = `https://api.github.com/repos/${cfg.repo}/contents/${cfg.path}`;
  let sha = undefined;
  const check = await fetch(apiUrl, { headers: { Authorization: `Bearer ${cfg.token}` } });
  if (check.ok) {
    const info = await check.json();
    sha = info.sha;
  }
  const compact = sessions.map((s) => ({
    id: s.id, created_at: s.created_at, title: s.title, technique: s.technique,
    overall: s.overall, summary: s.summary, doc: s.doc,
  }));
  const res = await fetch(apiUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: `Sync HockeyMotion history (${compact.length} sessions)`,
      content: utf8ToBase64(JSON.stringify({ format_version: "hymotion-sync-v2", sessions: compact })),
      ...(sha ? { sha } : {}),
    }),
  });
  if (!res.ok) throw new Error(`GitHub同期エラー: HTTP ${res.status}`);
  return compact.length;
}

export async function pullHistoryFromGitHub(cfg) {
  if (!cfg.token || !cfg.repo) throw new Error("GitHubリポジトリとPersonal Access Tokenを入力してください。");
  const apiUrl = `https://api.github.com/repos/${cfg.repo}/contents/${cfg.path}`;
  const res = await fetch(apiUrl, { headers: { Authorization: `Bearer ${cfg.token}` } });
  if (!res.ok) throw new Error(`GitHub取得エラー: HTTP ${res.status}`);
  const info = await res.json();
  const payload = JSON.parse(base64ToUtf8(info.content));
  let count = 0;
  for (const s of payload.sessions || []) {
    if (s.doc) {
      await savePracticeSession(s.doc);
      count++;
    }
  }
  return count;
}
