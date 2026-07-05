// =============================================================================
// 設定・記録の永続化 (localStorage)
// =============================================================================
import { QUALITY, QUALITY_ORDER } from './config.js';

const SETTINGS_KEY = 'submarine_settings_v1';
const RECORDS_KEY  = 'submarine_records_v1';

export const DEFAULTS = {
  quality: 'high',          // low | medium | high | ultra
  dynamicRes: true,         // 60fps を守るために内部解像度を自動調整
  fov: 62,
  invertY: false,
  mouseSens: 1.0,
  padSens: 1.0,
  rumble: true,
  volMaster: 0.8,
  volSfx: 1.0,
  volBgm: 0.6,
  showFps: true,
};

export const settings = { ...DEFAULTS };

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) Object.assign(settings, JSON.parse(raw));
  } catch (_) { /* first run / corrupt */ }
  if (!QUALITY[settings.quality]) settings.quality = 'high';
  return settings;
}

export function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) {}
}

export function resetSettings() {
  Object.assign(settings, DEFAULTS);
  saveSettings();
}

export function qualityPreset() { return QUALITY[settings.quality]; }

export function cycleQuality(dir = 1) {
  const i = QUALITY_ORDER.indexOf(settings.quality);
  settings.quality = QUALITY_ORDER[(i + dir + QUALITY_ORDER.length) % QUALITY_ORDER.length];
  return settings.quality;
}

// ---- records: { [stageId]: { bestTime, bestRank, clears } } ----
let records = {};
export function loadRecords() {
  try {
    const raw = localStorage.getItem(RECORDS_KEY);
    if (raw) records = JSON.parse(raw) || {};
  } catch (_) { records = {}; }
  return records;
}
export function getRecord(stageId) { return records[stageId] || null; }
export function saveRecord(stageId, timeUsed, rank) {
  const r = records[stageId] || { bestTime: Infinity, bestRank: null, clears: 0 };
  r.clears++;
  let isNew = false;
  if (timeUsed < r.bestTime) { r.bestTime = timeUsed; isNew = true; }
  const order = ['C', 'B', 'A', 'S'];
  if (r.bestRank === null || order.indexOf(rank) > order.indexOf(r.bestRank)) { r.bestRank = rank; isNew = true; }
  records[stageId] = r;
  try { localStorage.setItem(RECORDS_KEY, JSON.stringify(records)); } catch (_) {}
  return isNew;
}

export const isElectron = !!(typeof window !== 'undefined' && window.electronAPI && window.electronAPI.isElectron);
