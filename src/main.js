// =============================================================================
// bootstrap: レンダラ / 画面遷移 / オプションUI / メニューのパッド操作 /
//            メインループ (動的解像度 + PostFX)
// =============================================================================
import * as THREE from 'three';
import { STAGES, QUALITY, QUALITY_ORDER } from './config.js';
import {
  settings, loadSettings, saveSettings, resetSettings, qualityPreset,
  loadRecords, getRecord, saveRecord, isElectron,
} from './settings.js';
import { Input } from './input.js';
import { audio } from './audio.js';
import { PostFX } from './postfx.js';
import { World } from './world.js';
import { Game } from './game.js';

const $ = id => document.getElementById(id);

// ---------------------------------------------------------------- renderer
const canvas = $('canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.NoToneMapping;            // トーンマップは PostFX 内で
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.5, 5000);

loadSettings();
loadRecords();

const input = new Input(canvas);
const post = new PostFX(renderer);
const world = new World(scene, renderer);
const game = new Game({ scene, camera, world, input, audio });

// ---------------------------------------------------------------- resolution
let resScale = 1.0;
const _v2 = new THREE.Vector2();
function applySize() {
  const preset = qualityPreset();
  const dpr = Math.min(window.devicePixelRatio || 1, preset.maxDpr);
  renderer.setPixelRatio(dpr * resScale);
  renderer.setSize(innerWidth, innerHeight);
  renderer.getDrawingBufferSize(_v2);
  post.setSize(_v2.x, _v2.y);
  camera.aspect = innerWidth / innerHeight;
  camera.fov = settings.fov;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', applySize);

function applyPostConfig() {
  const p = qualityPreset();
  post.config({
    bloomLevels: p.bloomLevels,
    godRays: p.godRays,
    godRaySamples: p.godRaySamples,
    grain: p.grain,
    aberration: p.aberration,
  });
}

// ---------------------------------------------------------------- screens
const SCREENS = ['titleScreen', 'stageScreen', 'optionsScreen', 'howtoScreen', 'pauseScreen', 'resultScreen'];
let appState = 'title';   // title | stage | options | howto | play | pause | result
let optionsFrom = 'title';
let currentStage = STAGES[0];
let lastResult = null;
let resultTimer = 0;       // game.onEnd の遅延遷移。リトライ/タイトルで必ずキャンセルする

function showScreen(id) {
  for (const s of SCREENS) $(s).classList.toggle('hidden', s !== id);
  focusIdx = 0;
  refreshFocus();
}
function screenIdFor(state) {
  return { title: 'titleScreen', stage: 'stageScreen', options: 'optionsScreen', howto: 'howtoScreen', pause: 'pauseScreen', result: 'resultScreen' }[state] || null;
}

// ---------------------------------------------------------------- focus (pad/keyboard menu nav)
let focusIdx = 0;
function focusables() {
  const sid = screenIdFor(appState);
  if (!sid) return [];
  return [...$(sid).querySelectorAll('.fbtn, .optRow')].filter(el => el.offsetParent !== null);
}
function refreshFocus() {
  const els = focusables();
  els.forEach((el, i) => el.classList.toggle('focused', i === focusIdx));
}
function moveFocus(d) {
  const els = focusables();
  if (!els.length) return;
  focusIdx = (focusIdx + d + els.length) % els.length;
  refreshFocus();
  audio.uiMove();
}
function activateFocus() {
  const els = focusables();
  const el = els[focusIdx];
  if (!el) return;
  if (el.classList.contains('optRow')) adjustOptRow(el, +1);
  else el.click();
}
function adjustFocus(dir) {
  const els = focusables();
  const el = els[focusIdx];
  if (el && el.classList.contains('optRow')) adjustOptRow(el, dir);
}

document.addEventListener('keydown', e => {
  if (appState === 'play') return;
  if (e.repeat) return;   // プレイ中から押しっぱなしのキーがメニューを誤操作しないように
  if (e.code === 'ArrowUp') { moveFocus(-1); e.preventDefault(); }
  else if (e.code === 'ArrowDown') { moveFocus(1); e.preventDefault(); }
  else if (e.code === 'ArrowLeft') { adjustFocus(-1); e.preventDefault(); }
  else if (e.code === 'ArrowRight') { adjustFocus(+1); e.preventDefault(); }
  else if (e.code === 'Enter' || e.code === 'Space') { activateFocus(); e.preventDefault(); }
});

// pad menu nav (edge + repeat)
const padNav = { prev: {}, repeatT: 0 };
function padMenuPoll(dt) {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  let pad = null;
  for (const p of pads) if (p && p.connected) { pad = p; break; }
  if (!pad) return;
  const btn = i => !!(pad.buttons[i] && pad.buttons[i].pressed);
  const ax = i => pad.axes[i] || 0;
  const dir = {
    up: btn(12) || ax(1) < -0.55,
    down: btn(13) || ax(1) > 0.55,
    left: btn(14) || ax(0) < -0.55,
    right: btn(15) || ax(0) > 0.55,
    ok: btn(0),
    back: btn(1),
  };
  // プレイ中も prev は更新し続ける (凍結すると発射ボタンを握ったままポーズした瞬間に
  // メニュー先頭が誤爆する)
  if (appState === 'play') { Object.assign(padNav.prev, dir); return; }
  padNav.repeatT -= dt;
  const edge = k => dir[k] && (!padNav.prev[k] || (padNav.repeatT <= 0 && (k === 'up' || k === 'down' || k === 'left' || k === 'right')));
  if (edge('up')) { moveFocus(-1); padNav.repeatT = 0.22; }
  else if (edge('down')) { moveFocus(1); padNav.repeatT = 0.22; }
  else if (edge('left')) { adjustFocus(-1); padNav.repeatT = 0.22; }
  else if (edge('right')) { adjustFocus(+1); padNav.repeatT = 0.22; }
  if (dir.ok && !padNav.prev.ok) activateFocus();
  if (dir.back && !padNav.prev.back) goBack();
  Object.assign(padNav.prev, dir);
}

function goBack() {
  audio.uiCancel();
  if (appState === 'stage' || appState === 'howto') gotoTitle(false);
  else if (appState === 'options') closeOptions();
  else if (appState === 'pause') resumeGame();
}

// ---------------------------------------------------------------- options UI
const OPT_SCHEMA = [
  { key: 'quality', label: '画質プリセット', type: 'enum', values: QUALITY_ORDER, labels: QUALITY_ORDER.map(q => QUALITY[q].label), note: true },
  { key: 'dynamicRes', label: '動的解像度 (60FPS維持)', type: 'bool' },
  { key: 'fov', label: '視野角 (FOV)', type: 'range', min: 50, max: 90, step: 2 },
  { key: 'invertY', label: '上下反転', type: 'bool' },
  { key: 'mouseSens', label: 'マウス感度', type: 'range', min: 0.2, max: 3.0, step: 0.1 },
  { key: 'padSens', label: 'パッド感度', type: 'range', min: 0.2, max: 3.0, step: 0.1 },
  { key: 'rumble', label: 'パッド振動', type: 'bool' },
  { key: 'volMaster', label: 'マスター音量', type: 'range', min: 0, max: 1, step: 0.05 },
  { key: 'volBgm', label: 'BGM音量', type: 'range', min: 0, max: 1, step: 0.05 },
  { key: 'volSfx', label: '効果音量', type: 'range', min: 0, max: 1, step: 0.05 },
  { key: 'showFps', label: 'FPS表示', type: 'bool' },
  { key: '_fullscreen', label: 'フルスクリーン', type: 'action', value: () => fullscreenState ? 'ON' : 'OFF' },
];
let fullscreenState = false;

function optValueLabel(sc) {
  if (sc.type === 'action') return sc.value();
  const v = settings[sc.key];
  if (sc.type === 'bool') return v ? 'ON' : 'OFF';
  if (sc.type === 'enum') return sc.labels[sc.values.indexOf(v)] || v;
  if (sc.key === 'fov') return String(v);
  return (Math.round(v * 100) / 100).toFixed(sc.step < 0.5 ? 2 : 0).replace(/\.00$/, '').replace(/0$/, m => sc.step >= 0.05 ? '' : m) || String(v);
}

function buildOptions() {
  const box = $('optRows');
  box.innerHTML = '';
  for (const sc of OPT_SCHEMA) {
    const row = document.createElement('div');
    row.className = 'optRow';
    row.dataset.key = sc.key;
    row.innerHTML = `
      <span class="ol">${sc.label}</span>
      <span class="ov">
        <button class="arrowBtn" data-d="-1">‹</button>
        <span class="val"></span>
        <button class="arrowBtn" data-d="1">›</button>
      </span>`;
    row.querySelectorAll('.arrowBtn').forEach(b => {
      b.addEventListener('click', e => { e.stopPropagation(); adjustOptRow(row, +b.dataset.d); });
    });
    row.addEventListener('click', () => adjustOptRow(row, +1));
    box.appendChild(row);
  }
  const note = document.createElement('div');
  note.style.cssText = 'font-size:11.5px;color:#9fb8d8;margin-top:10px;letter-spacing:1px;text-align:center';
  note.textContent = '※ 画質プリセットの一部 (地形密度・影・パーティクル量) は次の出撃から反映';
  box.appendChild(note);
  refreshOptionValues();
}

function refreshOptionValues() {
  for (const row of $('optRows').querySelectorAll('.optRow')) {
    const sc = OPT_SCHEMA.find(s => s.key === row.dataset.key);
    row.querySelector('.val').textContent = optValueLabel(sc);
  }
}

async function adjustOptRow(row, dir) {
  const sc = OPT_SCHEMA.find(s => s.key === row.dataset.key);
  if (!sc) return;
  audio.uiMove();
  if (sc.type === 'bool') settings[sc.key] = !settings[sc.key];
  else if (sc.type === 'enum') {
    const i = sc.values.indexOf(settings[sc.key]);
    settings[sc.key] = sc.values[(i + dir + sc.values.length) % sc.values.length];
  } else if (sc.type === 'range') {
    const v = settings[sc.key] + dir * sc.step;
    settings[sc.key] = Math.round(Math.max(sc.min, Math.min(sc.max, v)) * 100) / 100;
  } else if (sc.key === '_fullscreen') {
    await toggleFullscreen();
  }
  saveSettings();
  // live-apply
  if (sc.key === 'quality') { applyPostConfig(); applySize(); }
  if (sc.key === 'fov') applySize();
  if (sc.key.startsWith('vol')) { audio.ensure(); audio.applyVolumes(); }
  if (sc.key === 'dynamicRes' && !settings.dynamicRes) { resScale = 1; applySize(); }
  refreshOptionValues();
}

async function toggleFullscreen() {
  if (isElectron) {
    fullscreenState = await window.electronAPI.toggleFullscreen();
  } else {
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    else await document.documentElement.requestFullscreen().catch(() => {});
    fullscreenState = !!document.fullscreenElement;   // 拒否された場合も実状態に追従
  }
}
document.addEventListener('fullscreenchange', () => {
  if (!isElectron) { fullscreenState = !!document.fullscreenElement; refreshOptionValues(); }
});

// ---------------------------------------------------------------- stage select
function fmtTime(sec) {
  const mm = Math.floor(sec / 60), ss = Math.floor(sec % 60);
  return `${mm}:${String(ss).padStart(2, '0')}`;
}
function buildStageCards() {
  const box = $('stageCards');
  box.innerHTML = '';
  STAGES.forEach(st => {
    const rec = getRecord(st.id);
    const card = document.createElement('div');
    card.className = 'stageCard ff7box fbtn';
    card.innerHTML = `
      <div class="sc-diff">${st.difficulty}&nbsp;<span class="sc-stars">${'★'.repeat(st.stars)}${'☆'.repeat(3 - st.stars)}</span></div>
      <div class="sc-name">${st.name}</div>
      <div class="sc-desc">${st.desc}</div>
      <div class="sc-rec">${rec
        ? `BEST: <span class="rank-${rec.bestRank}">${rec.bestRank}</span> / ${fmtTime(rec.bestTime)} (${rec.clears}回クリア)`
        : '記録なし'}</div>`;
    card.addEventListener('click', () => sortie(st));
    box.appendChild(card);
  });
}

// ---------------------------------------------------------------- flow
function gotoTitle(rebuildWorld = false) {
  clearTimeout(resultTimer);
  game.clearStage();
  audio.stopBgm();
  audio.engine(0);
  input.exitPointerLock();
  $('hud').classList.remove('on');
  appState = 'title';
  showScreen('titleScreen');
  if (rebuildWorld || !world.root) world.build(STAGES[0], qualityPreset());
}

function openStageSelect() {
  buildStageCards();
  appState = 'stage';
  showScreen('stageScreen');
}

function openOptions(from) {
  optionsFrom = from;
  appState = 'options';
  showScreen('optionsScreen');
  refreshOptionValues();
}
function closeOptions() {
  if (optionsFrom === 'pause') { appState = 'pause'; showScreen('pauseScreen'); }
  else { appState = 'title'; showScreen('titleScreen'); }
}

const BGM_BY_STAGE = { reef: [65, 0.15], canyon: [49, 0.45], abyss: [37, 0.8] };

function sortie(stage) {
  clearTimeout(resultTimer);
  audio.ensure();
  audio.uiOk();
  currentStage = stage;
  $('loading').classList.remove('hidden');
  showScreen(null);
  // 1フレーム置いてから重い構築 (ローディング表示を出すため)
  setTimeout(() => {
    const preset = qualityPreset();
    world.build(stage, preset);
    applyPostConfig();
    resScale = 1.0;
    applySize();
    game.startStage(stage, preset);
    appState = 'play';
    $('hud').classList.add('on');
    $('loading').classList.add('hidden');
    const [root, dark] = BGM_BY_STAGE[stage.id] || [55, 0.4];
    audio.startBgm(root, dark);
    // stage toast
    const toast = $('stageToast');
    $('stageToastName').textContent = stage.name;
    toast.style.opacity = 1;
    setTimeout(() => toast.style.opacity = 0, 3200);
  }, 60);
}

function pauseGame() {
  if (appState !== 'play') return;
  appState = 'pause';
  input.exitPointerLock();
  audio.engine(0);
  showScreen('pauseScreen');
}
function resumeGame() {
  if (appState !== 'pause') return;
  appState = 'play';
  showScreen(null);
}

game.onEnd = (win, stats) => {
  lastResult = { win, stats, stage: currentStage };
  input.exitPointerLock();
  let isNew = false;
  if (win) isNew = saveRecord(currentStage.id, stats.timeUsed, stats.rank);
  resultTimer = setTimeout(() => {
    appState = 'result';
    $('resultMain').textContent = win ? '作戦完了!' : '作戦失敗…';
    $('resultMain').className = 'result-main ' + (win ? 'win' : 'lose');
    const rl = $('rankLetter');
    if (win) {
      rl.style.display = '';
      rl.textContent = stats.rank;
      rl.className = 'rank-' + stats.rank;
      rl.style.color = { S: '#ffe27a', A: '#8dffb8', B: '#8fd8ff', C: '#cfcfcf' }[stats.rank];
    } else rl.style.display = 'none';
    $('resultDetail').innerHTML = win
      ? `所要時間: ${fmtTime(stats.timeUsed)}<br>残り耐久度: ${stats.hpLeft}<br>撃沈した護衛艦: ${stats.escortsDown}/${stats.escortsTotal}`
      : (stats.playerAlive ? '時間切れだ。赤い潜水艦は逃げ去った…' : '自艦が撃沈された…');
    $('newRecord').textContent = isNew ? '★ NEW RECORD ★' : '';
    const nextIdx = STAGES.indexOf(currentStage) + 1;
    $('btnResNext').style.display = (win && nextIdx < STAGES.length) ? '' : 'none';
    showScreen('resultScreen');
  }, win ? 1800 : 1400);
};

// ---------------------------------------------------------------- wire buttons
$('btnSortie').addEventListener('click', () => { audio.ensure(); audio.uiOk(); openStageSelect(); });
$('btnOptions').addEventListener('click', () => { audio.ensure(); audio.uiOk(); openOptions('title'); });
$('btnHowto').addEventListener('click', () => { audio.ensure(); audio.uiOk(); appState = 'howto'; showScreen('howtoScreen'); });
$('btnStageBack').addEventListener('click', () => gotoTitle(false));
$('btnOptBack').addEventListener('click', () => { audio.uiCancel(); closeOptions(); });
$('btnOptReset').addEventListener('click', () => {
  resetSettings(); audio.applyVolumes(); applyPostConfig(); applySize(); refreshOptionValues(); audio.uiOk();
});
$('btnHowtoBack').addEventListener('click', () => gotoTitle(false));
$('btnResume').addEventListener('click', () => { audio.uiOk(); resumeGame(); });
$('btnRetry').addEventListener('click', () => { audio.uiOk(); sortie(currentStage); });
$('btnPauseOptions').addEventListener('click', () => { audio.uiOk(); openOptions('pause'); });
$('btnPauseTitle').addEventListener('click', () => { audio.uiOk(); gotoTitle(false); });
$('btnResRetry').addEventListener('click', () => { audio.uiOk(); sortie(currentStage); });
$('btnResNext').addEventListener('click', () => {
  const next = STAGES[STAGES.indexOf(currentStage) + 1];
  if (next) sortie(next);
});
$('btnResStages').addEventListener('click', () => {
  audio.uiOk();
  clearTimeout(resultTimer);
  game.clearStage();
  audio.stopBgm();
  audio.engine(0);
  $('hud').classList.remove('on');
  openStageSelect();
});
$('btnResTitle').addEventListener('click', () => gotoTitle(false));

if (isElectron) {
  const q = $('btnQuit');
  q.style.display = '';
  q.addEventListener('click', () => window.electronAPI.quit());
}

canvas.addEventListener('click', () => {
  if (appState === 'play' && game.phase === 'play') input.requestPointerLock();
});
// ブラウザのEscはポインタロック解除に消費されkeydownが届かない → 解除をポーズとして扱う
input.onUnlock = () => { if (appState === 'play' && game.phase === 'play') pauseGame(); };

input.onPadChange = (on, name) => {
  $('padStatus').textContent = on ? `🎮 ${name.slice(0, 44)} 接続中` : '';
};

// ---------------------------------------------------------------- dynamic resolution + fps
let frameAvg = 16.7, resCd = 0, fpsFrames = 0, fpsTime = 0;
function updateDynRes(rawDt) {
  frameAvg = frameAvg * 0.94 + rawDt * 1000 * 0.06;
  resCd -= rawDt;
  const floor = qualityPreset().resFloor;
  if (settings.dynamicRes && resCd <= 0) {
    if (frameAvg > 17.2 && resScale > floor) { resScale = Math.max(floor, resScale - 0.08); applySize(); resCd = 1.0; }
    else if (frameAvg < 14.0 && resScale < 1.0) { resScale = Math.min(1.0, resScale + 0.05); applySize(); resCd = 1.6; }
  }
  fpsFrames++; fpsTime += rawDt;
  if (fpsTime >= 0.5) {
    const fps = Math.round(fpsFrames / fpsTime);
    fpsFrames = 0; fpsTime = 0;
    $('fps').textContent = settings.showFps ? `${fps} FPS ／ 解像度 ${Math.round(resScale * 100)}%` : '';
  }
}

// ---------------------------------------------------------------- main loop
let last = performance.now();
let uTimeVal = 0;
let titleA = 0;
const _playerRef = new THREE.Vector3();

function frame(now) {
  requestAnimationFrame(frame);
  const rawDt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const ctl = input.poll(rawDt);
  padMenuPoll(rawDt);

  const paused = appState === 'pause';
  const dt = paused ? 0 : rawDt;
  uTimeVal += dt;

  if (appState === 'play') {
    if (ctl.pausePressed) pauseGame();
    else game.update(dt, uTimeVal, ctl);
    _playerRef.copy(game.player.pos);
  } else if (appState === 'result') {
    game.update(dt, uTimeVal, ctl);
    _playerRef.copy(game.player.pos);
  } else if (appState === 'pause') {
    if (ctl.pausePressed) resumeGame();
    _playerRef.copy(game.player.pos);
  } else {
    // title系: ゆっくり旋回するカメラ
    titleA += dt * 0.05;
    camera.position.set(Math.cos(titleA) * 700, -140 + Math.sin(titleA * 0.7) * 40, Math.sin(titleA) * 700);
    camera.lookAt(0, -220, 0);
    _playerRef.copy(camera.position);
  }

  world.update(dt, uTimeVal, camera, _playerRef);

  const env = (appState === 'play' || appState === 'pause' || appState === 'result') && game.stage
    ? game.stage.env : (world.stage ? world.stage.env : STAGES[0].env);
  if (post.enabled) {
    post.render(scene, camera, {
      time: uTimeVal,
      sunWorld: world.sunWorld,
      godStrength: env.godRayStrength,
      exposure: env.exposure,
      bloomStrength: 0.9,
    });
  } else {
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
  }

  updateDynRes(rawDt);
}

// ---------------------------------------------------------------- boot
buildOptions();
world.build(STAGES[0], qualityPreset());
applyPostConfig();
applySize();
showScreen('titleScreen');
$('loading').classList.add('hidden');
requestAnimationFrame(frame);

// デバッグ/テスト用フック
window.DBG = {
  scene, camera, renderer, THREE, world, game, post, settings,
  input, STAGES,
  sortie, get appState() { return appState; },
};
