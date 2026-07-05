// =============================================================================
// 入力統合: キーボード / マウス(ポインタロック) / ゲームパッド (Gamepad API)
// 毎フレーム poll() を呼ぶと state に統合された操作値が入る
// =============================================================================
import { settings } from './settings.js';

const DEAD = 0.16;
function dz(v) { return Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD); }

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = {};
    this.mouseDX = 0; this.mouseDY = 0;
    this.mouseFire = false;
    this.pointerLocked = false;
    this.padConnected = false;
    this.padName = '';
    this._padPrev = {};   // edge detection for buttons
    this._keyPrev = {};

    // 統合済み state (毎フレーム更新)
    this.state = {
      turn: 0,        // -1..1  (左+)
      pitch: 0,       // -1..1  (潜行+)
      throttle: 0,    // -1..1
      fire: false,    // 押しっぱなし
      pausePressed: false,   // エッジ
      confirmPressed: false, // エッジ (UI)
    };

    window.addEventListener('keydown', e => {
      this.keys[e.code] = true;
      if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'].includes(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', e => { this.keys[e.code] = false; });
    window.addEventListener('blur', () => { this.keys = {}; this.mouseFire = false; });

    document.addEventListener('pointerlockchange', () => {
      const was = this.pointerLocked;
      this.pointerLocked = document.pointerLockElement === canvas;
      if (!this.pointerLocked) {
        this.mouseDX = 0; this.mouseDY = 0; this.mouseFire = false;
        // ブラウザのEscはページにkeydownが届く前にロックを解除する。
        // ロック喪失をポーズ契機として通知する
        if (was && this.onUnlock) this.onUnlock();
      }
    });
    document.addEventListener('pointerlockerror', () => { /* 連打時のクールダウン失敗は無視 */ });
    canvas.addEventListener('mousemove', e => {
      if (this.pointerLocked) { this.mouseDX += e.movementX; this.mouseDY += e.movementY; }
    });
    canvas.addEventListener('mousedown', e => {
      if (this.pointerLocked && e.button === 0) this.mouseFire = true;
    });
    canvas.addEventListener('mouseup', e => { if (e.button === 0) this.mouseFire = false; });

    window.addEventListener('gamepadconnected', e => {
      this.padConnected = true;
      this.padName = e.gamepad.id;
      if (this.onPadChange) this.onPadChange(true, this.padName);
    });
    window.addEventListener('gamepaddisconnected', () => {
      this.padConnected = false;
      if (this.onPadChange) this.onPadChange(false, '');
    });
  }

  requestPointerLock() {
    if (this.pointerLocked) return;
    const p = this.canvas.requestPointerLock();
    if (p && p.catch) p.catch(() => {});   // Esc直後のクールダウン中は失敗する (仕様)
  }
  exitPointerLock() {
    if (this.pointerLocked) document.exitPointerLock();
  }

  _keyEdge(code) {
    const now = !!this.keys[code];
    const was = !!this._keyPrev[code];
    this._keyPrev[code] = now;
    return now && !was;
  }

  _pad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }
  _padEdge(pad, idx) {
    const now = !!(pad && pad.buttons[idx] && pad.buttons[idx].pressed);
    const was = !!this._padPrev[idx];
    this._padPrev[idx] = now;
    return now && !was;
  }

  poll(dt) {
    const s = this.state;
    const k = this.keys;

    // ---- keyboard ----
    let turn = (k['ArrowLeft'] || k['KeyA'] ? 1 : 0) - (k['ArrowRight'] || k['KeyD'] ? 1 : 0);
    let pitch = (k['ArrowUp'] ? 1 : 0) - (k['ArrowDown'] ? 1 : 0);   // ↑=潜行
    let throttle = (k['KeyW'] ? 1 : 0) - (k['KeyS'] ? 1 : 0);
    let fire = !!k['Space'];
    // ||の短絡評価だと2つ目の_keyEdgeが呼ばれず状態が壊れるため、両方評価してからOR
    const escEdge = this._keyEdge('Escape');
    const pEdge = this._keyEdge('KeyP');
    let pause = escEdge || pEdge;
    let confirm = this._keyEdge('Enter');

    // ---- mouse (pointer lock中のみ): 移動量を旋回/ピッチ入力に変換 ----
    if (this.pointerLocked) {
      const sens = settings.mouseSens * 0.0026;
      const ySign = settings.invertY ? -1 : 1;
      turn = clampAdd(turn, turnFromMouse(-this.mouseDX, sens));
      pitch = clampAdd(pitch, turnFromMouse(this.mouseDY * ySign, sens));
      fire = fire || this.mouseFire;
      this.mouseDX = 0; this.mouseDY = 0;
    }

    // ---- gamepad ----
    const pad = this._pad();
    if (pad) {
      this.padConnected = true;
      const sx = dz(pad.axes[0] || 0), sy = dz(pad.axes[1] || 0);
      const rt = pad.buttons[7] ? pad.buttons[7].value : 0;
      const lt = pad.buttons[6] ? pad.buttons[6].value : 0;
      // 閾値を上げてスティックの微小ドリフトがキーボード操作を乗っ取らないようにする
      if (Math.abs(sx) > 0.05) turn = -sx * settings.padSens;
      const ySign = settings.invertY ? -1 : 1;
      if (Math.abs(sy) > 0.05) pitch = -sy * ySign * settings.padSens;   // スティック上=潜行(機首下げ)
      if (rt > 0.06 || lt > 0.06) throttle = rt - lt;
      if ((pad.buttons[0] && pad.buttons[0].pressed) || (pad.buttons[2] && pad.buttons[2].pressed)) fire = true;
      if (this._padEdge(pad, 9)) pause = true;
      if (this._padEdge(pad, 0)) confirm = true;
      this._gamepadRef = pad;
    }

    s.turn = Math.max(-1, Math.min(1, turn));
    s.pitch = Math.max(-1, Math.min(1, pitch));
    s.throttle = Math.max(-1, Math.min(1, throttle));
    s.fire = fire;
    s.pausePressed = pause;
    s.confirmPressed = confirm;
    return s;
  }

  rumble(strong = 0.6, weak = 0.4, ms = 120) {
    if (!settings.rumble) return;
    const pad = this._gamepadRef;
    if (pad && pad.vibrationActuator && pad.vibrationActuator.playEffect) {
      pad.vibrationActuator.playEffect('dual-rumble', {
        duration: ms, strongMagnitude: Math.min(1, strong), weakMagnitude: Math.min(1, weak)
      }).catch(() => {});
    }
  }
}

function turnFromMouse(deltaPx, sens) {
  // マウス移動量(px)を -1..1 の操作値へ。おおよそ 250px でフル操舵
  return Math.max(-1, Math.min(1, deltaPx * sens * 1.6));
}
function clampAdd(a, b) { return Math.max(-1, Math.min(1, a + b)); }
