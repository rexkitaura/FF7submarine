// =============================================================================
// Game: プレイヤー / 敵AI / 魚雷 / 機雷 / 爆発 / HUD / ソナー / チェイスカメラ
// ステージ設定 (config.js) 駆動。update() は play 中のみ呼ばれる。
// =============================================================================
import * as THREE from 'three';
import { WORLD_R, SURFACE_Y, softTex, ringTex, mergeGeoms, hash2 } from './world.js';
import { calcRank } from './config.js';

const PLAYER_MIN_Y = -34;

const _fwd = new THREE.Vector3(), _tmp = new THREE.Vector3(), _tmp2 = new THREE.Vector3(), _proj = new THREE.Vector3();

// ---------------------------------------------------------------- submarine
function buildSub(scale, hullColor, { flag = false, player = false } = {}) {
  const g = new THREE.Group();
  const hullMat = new THREE.MeshStandardMaterial({ color: hullColor, metalness: 0.6, roughness: 0.38 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x22262c, metalness: 0.65, roughness: 0.45 });

  const hull = new THREE.Mesh(new THREE.CapsuleGeometry(3, 14, 8, 18), hullMat);
  hull.rotation.x = Math.PI / 2;
  g.add(hull);

  // 甲板の段差 (グリーブル)
  const deck = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.8, 12), hullMat);
  deck.position.set(0, 2.6, 0);
  g.add(deck);

  const sail = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 2.1, 3.4, 12), hullMat);
  sail.scale.z = 2.2; sail.position.set(0, 3.9, -1.5);
  g.add(sail);

  const peri = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 2.4, 6), darkMat);
  peri.position.set(0, 6.2, -1.9); g.add(peri);
  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.8, 4), darkMat);
  antenna.position.set(0.5, 5.9, -0.6); g.add(antenna);

  // 舷窓 (発光)
  const winMat = new THREE.MeshStandardMaterial({
    color: 0x223344, emissive: player ? 0x66ddff : (flag ? 0xff5533 : 0xffcc66),
    emissiveIntensity: flag || player ? 2.2 : 1.2, metalness: 0.2, roughness: 0.4,
  });
  for (let i = 0; i < 4; i++) {
    const w = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.34, 0.7), winMat);
    w.position.set(1.72 * (i % 2 === 0 ? 1 : -1) * 0.99, 4.0, -3.2 + Math.floor(i / 2) * 1.6 + (i % 2) * 0.0);
    w.position.x = (i % 2 === 0 ? 1 : -1) * 1.72;
    w.position.z = -3.4 + Math.floor(i / 2) * 1.9;
    g.add(w);
  }

  const finGeo = new THREE.BoxGeometry(9, 0.5, 2.6);
  const finH = new THREE.Mesh(finGeo, hullMat); finH.position.set(0, 0, 8.2); g.add(finH);
  const finV = new THREE.Mesh(finGeo, hullMat); finV.rotation.z = Math.PI / 2; finV.position.set(0, 0, 8.2); g.add(finV);
  const bowFin = new THREE.Mesh(new THREE.BoxGeometry(7.5, 0.4, 1.8), hullMat);
  bowFin.position.set(0, 0.4, -4.5); g.add(bowFin);

  const prop = new THREE.Group();
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 8), darkMat);
  hub.rotation.x = Math.PI / 2; prop.add(hub);
  for (let i = 0; i < 3; i++) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.25, 2.6, 1.0), darkMat);
    b.position.y = 1.2; b.rotation.z = 0.5; b.rotation.x = 0.6;
    const holder = new THREE.Group(); holder.add(b);
    holder.rotation.z = (i / 3) * Math.PI * 2;
    prop.add(holder);
  }
  prop.position.set(0, 0, 10.6);
  g.add(prop);
  g.userData.prop = prop;

  if (flag) {
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, metalness: 0.5, roughness: 0.5 });
    const stripe = new THREE.Mesh(new THREE.CylinderGeometry(3.06, 3.06, 1.4, 16), stripeMat);
    stripe.rotation.x = Math.PI / 2; stripe.position.z = -3;
    g.add(stripe);
    const glowMat = new THREE.MeshStandardMaterial({ color: 0xff3020, emissive: 0xff2200, emissiveIntensity: 2.4 });
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 8), glowMat);
    lamp.position.set(0, 6.0, -1.2); g.add(lamp);
  }

  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  g.scale.setScalar(scale);
  g.userData.radius = 9 * scale;
  return g;
}

// ---------------------------------------------------------------- Game
export class Game {
  constructor({ scene, camera, world, input, audio }) {
    this.scene = scene;
    this.camera = camera;
    this.world = world;
    this.input = input;
    this.audio = audio;
    this.phase = 'idle';         // idle | play | win | lose
    this.onEnd = null;           // (win, stats) => {}
    this.onMsg = null;

    this._grp = new THREE.Group();  // ゲームエンティティ (ステージ毎に作り直し)
    scene.add(this._grp);

    // ---- torpedo assets ----
    this.torpGeo = new THREE.CapsuleGeometry(0.55, 3.2, 4, 8);
    this.torpGeo.rotateX(Math.PI / 2);
    this.torpMatP = new THREE.MeshStandardMaterial({ color: 0xc8d4e0, metalness: 0.7, roughness: 0.3 });
    this.torpMatE = new THREE.MeshStandardMaterial({ color: 0xd8a020, metalness: 0.7, roughness: 0.3 });
    this.torpGlowMat = new THREE.SpriteMaterial({ map: softTex, color: 0x9fe0ff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.torpedoes = [];

    // ---- explosion pool ----
    this.expGeo = new THREE.SphereGeometry(1, 20, 14);
    const expFrag = /* glsl */`
      varying vec3 vN; uniform float prog;
      void main(){
        float fres = pow(1.0 - abs(vN.z), 1.5);
        vec3 col = mix(vec3(1.0,0.95,0.75), vec3(1.0,0.45,0.12), prog);
        float a = (1.0 - prog) * (0.35 + fres * 0.85);
        gl_FragColor = vec4(col * (3.2 - prog * 2.2), a);
      }`;
    this.explosions = [];
    const ringMat = new THREE.SpriteMaterial({ map: ringTex, color: 0xbfe8ff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        uniforms: { prog: { value: 0 } },
        vertexShader: /* glsl */`varying vec3 vN; void main(){ vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: expFrag,
      });
      const mesh = new THREE.Mesh(this.expGeo, mat);
      const ring = new THREE.Sprite(ringMat.clone());
      const core = new THREE.Sprite(new THREE.SpriteMaterial({ map: softTex, color: 0xffcc88, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      mesh.visible = ring.visible = core.visible = false;
      this._grp.add(mesh, ring, core);
      this.explosions.push({ mesh, ring, core, t: 1e9, dur: 1, size: 1 });
    }
    this.expLights = [
      new THREE.PointLight(0xffa040, 0, 700, 1.6),
      new THREE.PointLight(0xffa040, 0, 700, 1.6),
    ];
    this._expLightIdx = 0;
    this.expLights.forEach(l => this._grp.add(l));

    // ---- mine assets ----
    const spike = new THREE.ConeGeometry(0.28, 1.1, 5);
    const parts = [new THREE.IcosahedronGeometry(1, 1)];
    const dirs = [[0,1,0],[0,-1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0.7,0.7,0],[-0.7,0.7,0],[0,0.7,0.7],[0,0.7,-0.7],[0.7,-0.7,0],[-0.7,-0.7,0]];
    const up = new THREE.Vector3(0, 1, 0);
    dirs.forEach(d => {
      const s = spike.clone();
      const v = new THREE.Vector3(...d).normalize();
      s.translate(0, 1.2, 0);
      s.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, v));
      parts.push(s);
    });
    this.mineGeo = mergeGeoms(parts);
    this.mineMat = new THREE.MeshStandardMaterial({ color: 0x2c3138, metalness: 0.75, roughness: 0.45, flatShading: true });
    this.mineLampMat = new THREE.SpriteMaterial({ map: softTex, color: 0xff2a1a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.mines = [];

    // ---- player ----
    this.player = {
      obj: null, pos: new THREE.Vector3(), yaw: Math.PI, pitch: 0, roll: 0,
      speed: 0, hp: 100, maxHp: 100, torpCd: 0, alive: true, inv: 0,
    };
    this.headlight = null;
    this.enemies = [];
    this.lockedTarget = null;
    this.shake = 0;
    this.timeLeft = 0;
    this.elapsed = 0;
    this.camPos = new THREE.Vector3();
    this.stage = null;

    // HUD refs
    const $ = id => document.getElementById(id);
    this.el = {
      hpFill: $('hpFill'), hpVal: $('hpVal'), depth: $('depth'), speed: $('speed'),
      torp: $('torp'), timer: $('timer'), enemyCount: $('enemyCount'), flagStatus: $('flagStatus'),
      msg: $('msg'), cross: $('cross'), lock: $('lock'), lockTag: null, dmg: $('dmg'),
      sonar: $('sonar'),
    };
    this.el.lockTag = this.el.lock.querySelector('.tag');
    this.sonarCtx = this.el.sonar.getContext('2d');
    this._msgTimer = 0;
    this._sonarT = 0;
    this._sweepA = 0;
  }

  // =========================================================== stage lifecycle
  startStage(stage, preset) {
    this.clearStage();
    this.stage = stage;
    const p = this.player;
    p.obj = buildSub(1, 0x93a2b2, { player: true });
    this._grp.add(p.obj);
    p.pos.set(0, -120, 1300);
    p.yaw = Math.PI; p.pitch = 0; p.roll = 0;
    p.speed = 0; p.hp = p.maxHp = stage.playerHp; p.alive = true; p.torpCd = 0; p.inv = 0;

    // ヘッドライト (暗いステージほど強く)
    const hl = stage.env.headlight ?? 0;
    if (hl > 0) {
      this.headlight = new THREE.SpotLight(0xbfe4ff, hl, 600, 0.55, 0.65, 1.3);
      this.headlight.position.set(0, 1.5, -8);
      this.headlight.target.position.set(0, 0, -120);
      p.obj.add(this.headlight, this.headlight.target);
    }

    this.timeLeft = stage.timeLimit;
    this.elapsed = 0;
    this.phase = 'play';
    this.lockedTarget = null;
    this.shake = 0;

    this._spawnEnemies(stage);
    this._spawnMines(stage);

    // カメラ初期化
    this._playerForward(_fwd);
    this.camPos.copy(p.pos).addScaledVector(_fwd, -36).add(_tmp2.set(0, 12, 0));
    this.camera.position.copy(this.camPos);

    this.showMsg('赤い潜水艦を追跡せよ!', 4);
  }

  clearStage() {
    // 動的エンティティのみ削除 (プール系は再利用)。GPUリソースは明示 dispose しないとリークする
    for (const t of this.torpedoes) { this._grp.remove(t.mesh); this._disposeTree(t.mesh); }
    this.torpedoes.length = 0;
    for (const e of this.enemies) { this._grp.remove(e.obj); this._disposeTree(e.obj); }
    this.enemies.length = 0;
    for (const m of this.mines) { this._grp.remove(m.mesh); this._disposeTree(m.mesh); }
    this.mines.length = 0;
    for (const ex of this.explosions) ex.mesh.visible = ex.ring.visible = ex.core.visible = false;
    this.expLights.forEach(l => l.intensity = 0);
    if (this.player.obj) {
      this._grp.remove(this.player.obj);
      this._disposeTree(this.player.obj);
      this.player.obj = null;
    }
    this.headlight = null;
    this.phase = 'idle';
  }

  // 共有プール資産 (torpGeo等) を除いて geometry/material を解放
  _disposeTree(root) {
    if (!this._sharedGeo) {
      this._sharedGeo = new Set([this.torpGeo, this.mineGeo, this.expGeo]);
      this._sharedMat = new Set([this.torpMatP, this.torpMatE, this.mineMat]);
    }
    root.traverse(o => {
      if (o.geometry && !this._sharedGeo.has(o.geometry)) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach(m => { if (!this._sharedMat.has(m)) m.dispose(); });
      }
    });
  }

  _spawnEnemies(stage) {
    const defs = [];
    for (let i = 0; i < stage.escorts; i++) {
      const a = (i / stage.escorts) * Math.PI * 2 + 0.7;
      let x = Math.cos(a) * (650 + hash2(i, 5) * 350);
      let z = Math.sin(a) * (650 + hash2(i, 6) * 350);
      // プレイヤー出撃地点 (0, 1300) の近くには配置しない
      if (Math.hypot(x, z - 1300) < 950) z = -Math.abs(z);
      defs.push({ x, z, r: 220 + hash2(i, 7) * 120 });
    }
    defs.forEach((d, i) => {
      const obj = buildSub(1.05, 0xb8ad30);
      this._grp.add(obj);
      this.enemies.push({
        obj, flag: false, hp: stage.escortHp, alive: true,
        anchor: new THREE.Vector3(d.x, 0, d.z), patrolR: d.r, patrolA: hash2(i, 61) * 6.28,
        pos: new THREE.Vector3(d.x + d.r, -140 - hash2(i, 62) * 80, d.z),
        yaw: 0, curSpeed: 40, fireCd: 3 + i * 1.5, state: 'patrol',
      });
    });
    const obj = buildSub(1.9, 0xc41f1f, { flag: true });
    this._grp.add(obj);
    const wp = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      wp.push(new THREE.Vector3(Math.cos(a) * 1050, -170 - hash2(i, 63) * 100, Math.sin(a) * 1050));
    }
    this.enemies.push({
      obj, flag: true, hp: stage.flagHp, maxHp: stage.flagHp, alive: true,
      wp, wpi: 0, pos: wp[0].clone(), yaw: 0, curSpeed: stage.flagSpeed, fireCd: 6, state: 'run',
    });
  }

  _spawnMines(stage) {
    for (let i = 0; i < stage.mines; i++) {
      const ang = hash2(i, 41) * Math.PI * 2;
      const r = 250 + Math.sqrt(hash2(i, 42)) * (WORLD_R - 300);
      const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
      const y = Math.max(this.world.terrainH(x, z) + 60, stage.env.floorBase + 80) + hash2(i, 43) * 160;
      const mesh = new THREE.Mesh(this.mineGeo, this.mineMat);
      mesh.scale.setScalar(5.5);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      const lamp = new THREE.Sprite(this.mineLampMat.clone());
      lamp.scale.setScalar(9);
      mesh.add(lamp);
      this._grp.add(mesh);
      this.mines.push({ mesh, lamp, x, y, z, phase: hash2(i, 44) * 6.28, alive: true });
    }
  }

  // =========================================================== helpers
  _playerForward(out) {
    const p = this.player;
    out.set(Math.sin(p.yaw) * Math.cos(p.pitch), Math.sin(p.pitch), Math.cos(p.yaw) * Math.cos(p.pitch));
    return out;
  }

  showMsg(t, dur = 3) {
    this.el.msg.textContent = t;
    this.el.msg.style.opacity = 1;
    this._msgTimer = dur;
    if (this.onMsg) this.onMsg(t);
  }

  fireTorpedo(from, dir, friendly, target) {
    const mesh = new THREE.Mesh(this.torpGeo, friendly ? this.torpMatP : this.torpMatE);
    mesh.position.copy(from);
    mesh.lookAt(from.clone().add(dir));
    const glow = new THREE.Sprite(this.torpGlowMat.clone());
    glow.scale.setScalar(7); glow.position.z = 2.2;
    mesh.add(glow);
    this._grp.add(mesh);
    const speed = friendly ? 230 : this.stage.enemyTorpSpeed;
    this.torpedoes.push({ mesh, vel: dir.clone().multiplyScalar(speed), life: 7, friendly, target, bubbleT: 0 });
  }

  explode(pos, size = 1) {
    const e = this.explosions.find(e => !e.mesh.visible) || this.explosions[0];
    e.t = 0; e.dur = 0.9 + size * 0.15; e.size = size;
    e.mesh.visible = e.ring.visible = e.core.visible = true;
    e.mesh.position.copy(pos); e.ring.position.copy(pos); e.core.position.copy(pos);
    for (let i = 0; i < 16 + size * 8; i++) {
      this.world.spawnBubble(
        pos.x + (Math.random()-0.5)*8*size, pos.y + (Math.random()-0.5)*8*size, pos.z + (Math.random()-0.5)*8*size,
        1.2 + Math.random() * 2.2, (Math.random()-0.5)*30, Math.random()*22, (Math.random()-0.5)*30);
    }
    const light = this.expLights[this._expLightIdx ^= 1];
    light.position.copy(pos);
    light.intensity = 6000 * size;
    const d = this.camera.position.distanceTo(pos);
    this.shake = Math.max(this.shake, Math.min(1.6, 26 * size / Math.max(d, 20)));
    this.audio.explosion(Math.min(1, 320 / Math.max(d, 40)));
    if (d < 350) this.input.rumble(Math.min(1, size * 0.5), 0.4, 180);
  }

  damagePlayer(amount) {
    const p = this.player;
    if (!p.alive || p.inv > 0 || this.phase !== 'play') return;
    p.hp = Math.max(0, p.hp - amount);
    p.inv = 0.8;
    const dmg = this.el.dmg;
    dmg.style.transition = 'none';
    dmg.style.opacity = 1;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      dmg.style.transition = 'opacity .6s';
      dmg.style.opacity = 0;
    }));
    this.shake = Math.max(this.shake, 1.0);
    this.audio.hit();
    this.input.rumble(0.9, 0.6, 240);
    if (p.hp <= 25) this.audio.alarm();
    if (p.hp <= 0) {
      p.alive = false;
      this.explode(p.pos, 2.2);
      p.obj.visible = false;
      this._end(false);
    }
  }

  _end(win) {
    if (this.phase !== 'play') return;
    this.phase = win ? 'win' : 'lose';
    this.audio.engine(0);
    if (win) this.audio.fanfare();
    const escortsDown = this.enemies.filter(e => !e.flag && !e.alive).length;
    const timeUsed = this.stage.timeLimit - this.timeLeft;
    const usedRatio = timeUsed / this.stage.timeLimit;
    const stats = {
      win,
      timeUsed,
      hpLeft: Math.max(0, Math.round(this.player.hp)),
      escortsDown,
      escortsTotal: this.stage.escorts,
      rank: win ? calcRank(usedRatio, this.player.hp) : null,
      playerAlive: this.player.alive,
    };
    if (this.onEnd) this.onEnd(win, stats);
  }

  // =========================================================== update
  update(dt, time, ctl) {
    if (this.phase === 'play') {
      this.elapsed += dt;
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        if (this.player.alive) this._end(false);
      }
      this._updatePlayer(dt, ctl);
      this._updateEnemies(dt);
      this._updateTorpedoes(dt);
      this._updateMines(dt, time);
      this.audio.engine(Math.abs(this.player.speed) / 95);
      const flagAlive = this.enemies.some(e => e.flag && e.alive);
      if (!flagAlive) this._end(true);
    } else {
      // win/lose 直後もエンティティは動かし続ける (演出)
      this._updateEnemies(dt);
      this._updateTorpedoes(dt);
      this._updateMines(dt, time);
    }
    this._updateExplosions(dt);
    this._updateCamera(dt, time);
    this._updateHUD(dt);
    this._updateSonar(dt);
  }

  _updatePlayer(dt, ctl) {
    const p = this.player;
    if (!p.alive) return;
    const w = this.world;

    p.yaw += ctl.turn * 1.15 * dt * (0.55 + 0.45 * Math.min(1, p.speed / 60 + 0.5));
    p.pitch += ctl.pitch * -0.8 * dt;   // ctl.pitch: 潜行+ → 機首下げ(pitch-)
    p.pitch = Math.max(-0.85, Math.min(0.85, p.pitch));
    if (Math.abs(ctl.pitch) < 0.05) p.pitch *= Math.pow(0.35, dt);

    const targetRoll = -ctl.turn * 0.38;
    p.roll += (targetRoll - p.roll) * Math.min(1, 5 * dt);

    p.speed += ctl.throttle * 55 * dt;
    p.speed = Math.max(-20, Math.min(95, p.speed));
    p.speed *= Math.pow(0.94, dt);

    this._playerForward(_fwd);
    p.pos.addScaledVector(_fwd, p.speed * dt);

    const r = Math.hypot(p.pos.x, p.pos.z);
    if (r > WORLD_R) {
      p.pos.x *= WORLD_R / r; p.pos.z *= WORLD_R / r;
      this.showMsg('作戦海域を離脱できない!', 2);
      p.speed *= 0.5;
    }
    if (p.pos.y > PLAYER_MIN_Y) { p.pos.y = PLAYER_MIN_Y; p.pitch = Math.min(p.pitch, 0); }
    const th = w.terrainH(p.pos.x, p.pos.z);
    if (p.pos.y < th + 8) {
      p.pos.y = th + 8;
      p.pitch = Math.max(p.pitch, 0.1);
      if (p.speed > 30) { this.damagePlayer(8); this.showMsg('海底に接触!', 1.5); }
      p.speed *= 0.6;
    }
    for (const rc of w.colliders) {
      const dx = p.pos.x - rc.x, dy = p.pos.y - rc.y, dz = p.pos.z - rc.z;
      const d2 = dx*dx + dy*dy + dz*dz, rr = rc.r + 6;
      if (d2 < rr * rr) {
        const d = Math.sqrt(d2) || 1;
        p.pos.x = rc.x + dx / d * rr; p.pos.y = rc.y + dy / d * rr; p.pos.z = rc.z + dz / d * rr;
        if (p.speed > 30) { this.damagePlayer(6); this.showMsg('岩礁に接触!', 1.5); }
        p.speed *= 0.55;
      }
    }

    p.inv = Math.max(0, p.inv - dt);
    p.torpCd = Math.max(0, p.torpCd - dt);

    p.obj.position.copy(p.pos);
    p.obj.rotation.set(0, 0, 0);
    p.obj.rotateY(p.yaw + Math.PI);
    p.obj.rotateX(p.pitch);
    p.obj.rotateZ(p.roll);
    p.obj.userData.prop.rotation.z += (2 + Math.abs(p.speed) * 0.25) * dt * 6;

    if (Math.abs(p.speed) > 12 && Math.random() < dt * 22) {
      _tmp.copy(_fwd).multiplyScalar(-11).add(p.pos);
      w.spawnBubble(_tmp.x, _tmp.y, _tmp.z, 0.7 + Math.random() * 0.9, -_fwd.x * 12, 0, -_fwd.z * 12);
    }

    if (ctl.fire && p.torpCd <= 0) {
      p.torpCd = 0.85;
      _tmp.copy(_fwd);
      if (this.lockedTarget && this.lockedTarget.alive) {
        _tmp2.copy(this.lockedTarget.pos).sub(p.pos).normalize();
        if (_tmp2.dot(_fwd) > 0.6) _tmp.copy(_tmp2);
      }
      _tmp2.copy(_fwd).multiplyScalar(12).add(p.pos);
      this.fireTorpedo(_tmp2, _tmp, true, (this.lockedTarget && this.lockedTarget.alive) ? this.lockedTarget : null);
      this.audio.torpedo();
      this.input.rumble(0.25, 0.5, 90);
    }

    // lock-on
    let best = null, bestScore = 1e9;
    this._playerForward(_fwd);
    for (const e of this.enemies) {
      if (!e.alive) continue;
      _tmp.copy(e.pos).sub(p.pos);
      const d = _tmp.length();
      if (d > 850) continue;
      _tmp.normalize();
      const dot = _tmp.dot(_fwd);
      if (dot < 0.93) continue;
      const score = d * (2 - dot);
      if (score < bestScore) { bestScore = score; best = e; }
    }
    if (best !== this.lockedTarget) { this.lockedTarget = best; if (best) this.audio.lock(); }
  }

  _updateEnemies(dt) {
    const st = this.stage, p = this.player;
    let escortsAlive = 0, flagAlive = false;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      if (e.flag) flagAlive = true; else escortsAlive++;

      let targetPos;
      if (e.flag) {
        targetPos = e.wp[e.wpi];
        if (e.pos.distanceTo(targetPos) < 90) e.wpi = (e.wpi + 1) % e.wp.length;
        const pd = e.pos.distanceTo(p.pos);
        e.curSpeed = pd < 450 ? st.flagFleeSpeed : st.flagSpeed;
      } else {
        const pd = e.pos.distanceTo(p.pos);
        if (e.state === 'patrol' && pd < st.escortAggro && p.alive && this.phase === 'play') e.state = 'attack';
        if (e.state === 'attack' && (pd > st.escortAggro * 1.5 || !p.alive)) e.state = 'patrol';
        if (e.state === 'attack') {
          targetPos = _tmp2.copy(p.pos);
          e.curSpeed = 52;
        } else {
          e.patrolA += dt * 0.15;
          targetPos = _tmp2.set(e.anchor.x + Math.cos(e.patrolA) * e.patrolR, -150, e.anchor.z + Math.sin(e.patrolA) * e.patrolR);
          e.curSpeed = 38;
        }
      }

      _tmp.copy(targetPos).sub(e.pos);
      const wantYaw = Math.atan2(_tmp.x, _tmp.z);
      let dy = wantYaw - e.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      e.yaw += Math.max(-0.7 * dt, Math.min(0.7 * dt, dy));

      const minY = this.world.terrainH(e.pos.x, e.pos.z) + 45;
      let wantY = e.flag ? targetPos.y : (e.state === 'attack' ? p.pos.y : targetPos.y);
      wantY = Math.max(wantY, minY);
      wantY = Math.min(wantY, -40);
      e.pos.y += (wantY - e.pos.y) * Math.min(1, 0.7 * dt);

      e.pos.x += Math.sin(e.yaw) * e.curSpeed * dt;
      e.pos.z += Math.cos(e.yaw) * e.curSpeed * dt;

      const rr = Math.hypot(e.pos.x, e.pos.z);
      if (rr > WORLD_R - 50) { e.pos.x *= (WORLD_R - 50) / rr; e.pos.z *= (WORLD_R - 50) / rr; }

      e.obj.position.copy(e.pos);
      e.obj.rotation.set(0, 0, 0);
      e.obj.rotateY(e.yaw + Math.PI);
      e.obj.userData.prop.rotation.z += 8 * dt;

      e.fireCd -= dt;
      if (!e.flag && e.state === 'attack' && e.fireCd <= 0 && p.alive && this.phase === 'play') {
        const pd = e.pos.distanceTo(p.pos);
        if (pd < st.escortFireRange) {
          _tmp.copy(p.pos).sub(e.pos).normalize();
          const facing = Math.sin(e.yaw) * _tmp.x + Math.cos(e.yaw) * _tmp.z;
          if (facing > 0.75) {
            e.fireCd = 4.5 + Math.random() * 2.5;
            _tmp2.copy(_tmp).multiplyScalar(16).add(e.pos);
            this.fireTorpedo(_tmp2, _tmp, false, null);
            if (pd < 500) this.audio.alarm();
          }
        }
      }
      if (this.phase === 'play' && p.alive && e.pos.distanceTo(p.pos) < e.obj.userData.radius + 8) {
        this.damagePlayer(12);
        _tmp.copy(p.pos).sub(e.pos).normalize();
        p.pos.addScaledVector(_tmp, 14);
        this.showMsg('敵艦と接触!', 1.5);
      }
    }
    this.el.enemyCount.textContent = escortsAlive + (flagAlive ? 1 : 0);
    this.el.flagStatus.textContent = flagAlive ? '目標: 赤い潜水艦' : '目標撃沈!';
  }

  _updateTorpedoes(dt) {
    const p = this.player;
    for (let i = this.torpedoes.length - 1; i >= 0; i--) {
      const t = this.torpedoes[i];
      t.life -= dt;
      if (t.target && t.target.alive) {
        // リード追尾: 目標の未来位置を狙う (単純追尾だと旋回半径>起爆半径で周回し続ける)
        const tgt = t.target;
        const sp = t.vel.length();
        const dist = t.mesh.position.distanceTo(tgt.pos);
        const lead = Math.min(dist / sp, 1.5);
        _tmp.set(
          tgt.pos.x + Math.sin(tgt.yaw) * (tgt.curSpeed || 0) * lead,
          tgt.pos.y,
          tgt.pos.z + Math.cos(tgt.yaw) * (tgt.curSpeed || 0) * lead,
        ).sub(t.mesh.position).normalize();
        t.vel.lerp(_tmp.multiplyScalar(sp), Math.min(1, 5.0 * dt)).setLength(sp);
      } else if (!t.friendly && p.alive) {
        _tmp.copy(p.pos).sub(t.mesh.position).normalize();
        const sp = t.vel.length();
        t.vel.lerp(_tmp.multiplyScalar(sp), Math.min(1, 0.85 * dt)).setLength(sp);
      }
      t.mesh.position.addScaledVector(t.vel, dt);
      t.mesh.lookAt(_tmp.copy(t.mesh.position).add(t.vel));

      t.bubbleT -= dt;
      if (t.bubbleT <= 0) {
        t.bubbleT = 0.035;
        this.world.spawnBubble(t.mesh.position.x, t.mesh.position.y, t.mesh.position.z, 0.55 + Math.random() * 0.6);
      }

      let hit = false;
      const tp = t.mesh.position;
      if (t.friendly) {
        for (const e of this.enemies) {
          if (!e.alive) continue;
          if (tp.distanceTo(e.pos) < e.obj.userData.radius + 7) {
            e.hp--;
            hit = true;
            if (e.hp <= 0) {
              e.alive = false;
              e.obj.visible = false;
              this.explode(e.pos, e.flag ? 2.6 : 1.4);
              this.showMsg(e.flag ? '赤い潜水艦を撃沈!!' : '敵艦撃沈!', e.flag ? 4 : 2);
            } else {
              this.explode(tp, 0.8);
              if (e.flag) this.showMsg(`命中! 敵旗艦 残り耐久 ${e.hp}`, 1.5);
            }
            break;
          }
        }
        if (!hit) for (const m of this.mines) {
          if (m.alive && tp.distanceTo(m.mesh.position) < 14) {
            m.alive = false; m.mesh.visible = false;
            this.explode(m.mesh.position, 1.1);
            hit = true; break;
          }
        }
      } else if (p.alive && tp.distanceTo(p.pos) < 10) {
        this.damagePlayer(this.stage.enemyTorpDamage);
        this.explode(tp, 0.9);
        hit = true;
      }
      if (!hit && tp.y < this.world.terrainH(tp.x, tp.z) + 2) { this.explode(tp, 0.9); hit = true; }
      if (!hit && tp.y > SURFACE_Y - 2) hit = true;

      if (hit || t.life <= 0) {
        this._grp.remove(t.mesh);
        this._disposeTree(t.mesh);
        this.torpedoes.splice(i, 1);
      }
    }
  }

  _updateMines(dt, time) {
    const p = this.player;
    for (const m of this.mines) {
      if (!m.alive) continue;
      m.mesh.position.y = m.y + Math.sin(time * 0.5 + m.phase) * 5;
      m.mesh.rotation.y += dt * 0.2;
      m.lamp.material.opacity = Math.sin(time * 4 + m.phase) > 0.4 ? 1 : 0.15;
      if (this.phase === 'play' && p.alive && m.mesh.position.distanceTo(p.pos) < 16) {
        m.alive = false; m.mesh.visible = false;
        this.explode(m.mesh.position, 1.3);
        this.damagePlayer(24);
        this.showMsg('機雷に接触!!', 2);
      }
    }
  }

  _updateExplosions(dt) {
    for (const l of this.expLights) l.intensity = Math.max(0, l.intensity - l.intensity * 6 * dt);
    for (const e of this.explosions) {
      if (!e.mesh.visible) continue;
      e.t += dt;
      const pr = e.t / e.dur;
      if (pr >= 1) { e.mesh.visible = e.ring.visible = e.core.visible = false; continue; }
      e.mesh.material.uniforms.prog.value = pr;
      e.mesh.scale.setScalar((4 + pr * 26) * e.size);
      e.ring.scale.setScalar((6 + pr * 90) * e.size);
      e.ring.material.opacity = (1 - pr) * 0.8;
      e.core.scale.setScalar((10 + pr * 30) * e.size);
      e.core.material.opacity = Math.max(0, 1 - pr * 1.8);
    }
  }

  _updateCamera(dt, time) {
    this._playerForward(_fwd);
    const p = this.player;
    _tmp.copy(p.pos).addScaledVector(_fwd, -36).add(_tmp2.set(0, 12, 0));
    const k = 1 - Math.pow(0.0015, dt);
    this.camPos.lerp(_tmp, k);
    this.camera.position.copy(this.camPos);
    if (this.shake > 0.01) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake * 4;
      this.camera.position.y += (Math.random() - 0.5) * this.shake * 4;
      this.camera.position.z += (Math.random() - 0.5) * this.shake * 4;
      this.shake *= Math.pow(0.02, dt);
    }
    _tmp.copy(p.pos).addScaledVector(_fwd, 40);
    _tmp.y += Math.sin(time * 0.5) * 1.2;
    this.camera.lookAt(_tmp);
    const th = this.world.terrainH(this.camera.position.x, this.camera.position.z) + 4;
    if (this.camera.position.y < th) this.camera.position.y = th;
    if (this.camera.position.y > -10) this.camera.position.y = -10;
  }

  _toScreen(v3, out) {
    _proj.copy(v3).project(this.camera);
    out.x = (_proj.x * 0.5 + 0.5) * innerWidth;
    out.y = (-_proj.y * 0.5 + 0.5) * innerHeight;
    return _proj.z < 1;
  }

  _updateHUD(dt) {
    const p = this.player, el = this.el;
    el.hpFill.style.width = (p.hp / p.maxHp * 100) + '%';
    el.hpFill.className = p.hp > p.maxHp * 0.5 ? '' : (p.hp > p.maxHp * 0.25 ? 'warn' : 'danger');
    el.hpVal.textContent = Math.ceil(p.hp);
    el.depth.textContent = Math.max(0, -p.pos.y | 0) + ' m';
    el.speed.textContent = Math.abs(p.speed * 0.55 | 0) + ' kt';
    el.torp.textContent = p.torpCd <= 0 ? 'READY' : '装填中…';
    el.torp.style.color = p.torpCd <= 0 ? '#8dffb8' : '#ffc46a';

    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    el.timer.textContent = `${mm}:${String(ss).padStart(2, '0')}`;
    el.timer.className = this.timeLeft < 60 ? 'danger' : '';

    this._playerForward(_fwd);
    _tmp.copy(p.pos).addScaledVector(_fwd, 320);
    const scr = this._scr || (this._scr = { x: 0, y: 0 });
    if (this._toScreen(_tmp, scr)) {
      el.cross.style.display = '';
      el.cross.style.left = scr.x + 'px'; el.cross.style.top = scr.y + 'px';
    } else el.cross.style.display = 'none';

    const lt = this.lockedTarget;
    if (lt && lt.alive && this._toScreen(lt.pos, scr)) {
      el.lock.style.display = 'block';
      el.lock.style.left = scr.x + 'px'; el.lock.style.top = scr.y + 'px';
      const d = lt.pos.distanceTo(p.pos) | 0;
      el.lockTag.textContent = (lt.flag ? '目標 ' : 'LOCK ') + d + 'm';
    } else el.lock.style.display = 'none';

    if (this._msgTimer > 0) {
      this._msgTimer -= dt;
      if (this._msgTimer <= 0) el.msg.style.opacity = 0;
    }
  }

  _updateSonar(dt) {
    this._sonarT -= dt;
    if (this._sonarT <= 0 && this.phase === 'play') { this._sonarT = 2.6; this.audio.ping(); }
    this._sweepA += dt * 1.9;
    const c = this.sonarCtx, S = 170, R = S / 2;
    const p = this.player;
    c.clearRect(0, 0, S, S);
    const g = c.createRadialGradient(R, R, 0, R, R, R);
    g.addColorStop(0, '#04351f'); g.addColorStop(1, '#010f08');
    c.fillStyle = g;
    c.beginPath(); c.arc(R, R, R - 2, 0, 7); c.fill();
    c.strokeStyle = 'rgba(80,255,150,.25)'; c.lineWidth = 1;
    for (let i = 1; i <= 3; i++) { c.beginPath(); c.arc(R, R, (R - 2) * i / 3, 0, 7); c.stroke(); }
    c.beginPath(); c.moveTo(R, 2); c.lineTo(R, S - 2); c.moveTo(2, R); c.lineTo(S - 2, R); c.stroke();

    if (c.createConicGradient) {
      const grad = c.createConicGradient(this._sweepA, R, R);
      grad.addColorStop(0, 'rgba(90,255,160,.5)'); grad.addColorStop(0.12, 'rgba(90,255,160,0)'); grad.addColorStop(1, 'rgba(90,255,160,0)');
      c.fillStyle = grad;
      c.beginPath(); c.arc(R, R, R - 2, 0, 7); c.fill();
    }

    const RANGE = 1500;
    const rotA = p.yaw - Math.PI;
    const cosY = Math.cos(rotA), sinY = Math.sin(rotA);
    const plot = (wx, wz, color, size, blink) => {
      const dx = wx - p.pos.x, dz = wz - p.pos.z;
      const px = dx * cosY - dz * sinY, pz = dx * sinY + dz * cosY;
      if (Math.hypot(px, pz) > RANGE) return;
      const sx = R + (px / RANGE) * (R - 8), sy = R + (pz / RANGE) * (R - 8);
      c.fillStyle = color;
      c.beginPath(); c.arc(sx, sy, size, 0, 7); c.fill();
      if (blink) { c.strokeStyle = color; c.beginPath(); c.arc(sx, sy, size + 3 + Math.sin(this._sweepA * 3) * 2, 0, 7); c.stroke(); }
    };
    for (const m of this.mines) if (m.alive) plot(m.x, m.z, 'rgba(255,220,80,.8)', 2, false);
    for (const e of this.enemies) {
      if (!e.alive) continue;
      plot(e.pos.x, e.pos.z, e.flag ? '#ff3522' : '#ffa030', e.flag ? 5 : 3, e.flag);
    }
    c.fillStyle = '#7dffb0';
    c.save(); c.translate(R, R);
    c.beginPath(); c.moveTo(0, -6); c.lineTo(4, 5); c.lineTo(-4, 5); c.closePath(); c.fill();
    c.restore();
  }
}
