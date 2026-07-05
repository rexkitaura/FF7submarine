// =============================================================================
// World: ステージ設定 (config.js) からシーン環境を構築
//   地形(シャドウ+コースティクス注入) / 空ドーム / 水面 / 岩・尖塔 / ケルプ /
//   魚群 / 熱水噴出孔 / マリンスノー / 泡プール / ライティング / PMREM環境
// =============================================================================
import * as THREE from 'three';

export const WORLD_R = 1750;
export const SURFACE_Y = 0;
export const SUN_DIR = new THREE.Vector3(0.35, 1.0, 0.25).normalize();

// ---------------- noise ----------------
export function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y) {
  let f = 0, amp = 1, freq = 1, norm = 0;
  for (let i = 0; i < 4; i++) { f += vnoise(x * freq, y * freq) * amp; norm += amp; amp *= 0.5; freq *= 2.1; }
  return f / norm;
}

export function mergeGeoms(list) {
  let vc = 0;
  const parts = list.map(g => g.index ? g.toNonIndexed() : g);
  parts.forEach(g => vc += g.attributes.position.count);
  const pos = new Float32Array(vc * 3), nor = new Float32Array(vc * 3);
  let o = 0;
  parts.forEach(g => {
    pos.set(g.attributes.position.array, o);
    nor.set(g.attributes.normal.array, o);
    o += g.attributes.position.array.length;
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return out;
}

export function makeSprite(draw, size = 64) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  draw(cv.getContext('2d'), size);
  const tx = new THREE.CanvasTexture(cv);
  tx.colorSpace = THREE.SRGBColorSpace;
  return tx;
}
export const softTex = makeSprite((c, s) => {
  const g = c.createRadialGradient(s/2, s/2, 0, s/2, s/2, s/2);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.45, 'rgba(255,255,255,.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g; c.fillRect(0, 0, s, s);
});
export const bubbleTex = makeSprite((c, s) => {
  c.strokeStyle = 'rgba(220,245,255,.9)'; c.lineWidth = s * 0.07;
  c.beginPath(); c.arc(s/2, s/2, s*0.36, 0, 7); c.stroke();
  const g = c.createRadialGradient(s*0.38, s*0.36, 0, s*0.38, s*0.36, s*0.14);
  g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g; c.fillRect(0, 0, s, s);
});
export const ringTex = makeSprite((c, s) => {
  c.strokeStyle = 'rgba(255,255,255,1)'; c.lineWidth = s * 0.05;
  c.beginPath(); c.arc(s/2, s/2, s*0.42, 0, 7); c.stroke();
});

const CAUSTIC_GLSL = /* glsl */`
  float caustic(vec2 uv, float t){
    vec2 p = mod(uv * 6.2831853, 6.2831853) - 3.14159265;
    vec2 i = p; float c = 1.0; const float inten = 0.005;
    for (int n = 0; n < 4; n++) {
      float tt = t * (1.0 - (3.5 / float(n + 1)));
      i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
      c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / inten), p.y / (cos(i.y + tt) / inten)));
    }
    c /= 4.0; c = 1.17 - pow(c, 1.4);
    return pow(abs(c), 8.0);
  }`;

export class World {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.root = null;
    this.uniTime = { value: 0 };
    this.colliders = [];
    this.stage = null;
    this.preset = null;
    this._pmrem = new THREE.PMREMGenerator(renderer);
    this._envRT = null;
    this._fish = [];
    this._vents = [];
    this._kelpMat = null;
    this._terrainMats = [];
    this.hemi = null; this.sun = null;
    this.sunWorld = new THREE.Vector3();
    this._bubbleInit();
  }

  terrainH(x, z) {
    const e = this.stage.env;
    const r = Math.hypot(x, z);
    let h = e.floorBase + fbm(x * 0.0022 + e.terrainSeed, z * 0.0022 + e.terrainSeed * 0.43) * e.hillAmp;
    h += Math.max(0, fbm(x * 0.006 + e.terrainSeed * 2.9, z * 0.006 + e.terrainSeed * 1.5) - 0.62) * e.ridgeAmp * 2.6;
    const rim = Math.min(1, Math.max(0, (r - 1500) / 550));
    h += rim * rim * e.rimHeight;
    return h;
  }

  // =========================================================== build / dispose
  build(stage, preset) {
    this.dispose();
    this.stage = stage;
    this.preset = preset;
    const e = stage.env;
    const root = this.root = new THREE.Group();
    this.scene.add(root);
    this.colliders = [];

    const fogColor = new THREE.Color(e.fogColor);
    this.fogColor = fogColor;
    this.scene.fog = new THREE.FogExp2(fogColor, e.fogDensity);
    const fogU = () => ({ fogColor: { value: fogColor }, fogDensity: { value: e.fogDensity } });
    this._fogU = fogU;

    // ---------- lights ----------
    this.hemi = new THREE.HemisphereLight(e.hemiSky, e.hemiGround, e.hemiIntensity);
    root.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(e.sunColor, e.sunIntensity);
    sun.position.copy(SUN_DIR).multiplyScalar(600);
    if (preset.shadows) {
      sun.castShadow = true;
      sun.shadow.mapSize.setScalar(preset.shadowMap);
      const S = 380;
      sun.shadow.camera.left = -S; sun.shadow.camera.right = S;
      sun.shadow.camera.top = S; sun.shadow.camera.bottom = -S;
      sun.shadow.camera.near = 1; sun.shadow.camera.far = 1600;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 3;
    }
    root.add(sun);
    root.add(sun.target);

    // ---------- sky dome ----------
    {
      const mat = new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: {
          sunDir: { value: SUN_DIR }, fogColor: { value: fogColor },
          topCol: { value: new THREE.Vector3(...e.skyTop) },
          deepCol: { value: new THREE.Vector3(...e.skyDeep) },
        },
        vertexShader: /* glsl */`varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position.z = gl_Position.w; }`,
        fragmentShader: /* glsl */`
          varying vec3 vDir; uniform vec3 sunDir; uniform vec3 fogColor; uniform vec3 topCol; uniform vec3 deepCol;
          void main(){
            float up = clamp(vDir.y, 0.0, 1.0);
            float dn = clamp(-vDir.y, 0.0, 1.0);
            vec3 col = mix(fogColor, topCol, pow(up, 2.4));
            col = mix(col, deepCol, pow(dn, 1.3));
            float s = max(dot(vDir, sunDir), 0.0);
            col += vec3(0.5,0.75,0.85) * pow(s, 16.0) * 0.9 * (0.25 + 0.75 * up);
            col += vec3(0.15,0.3,0.4) * pow(s, 4.0) * 0.25;
            gl_FragColor = vec4(col, 1.0);
          }`
      });
      const sky = new THREE.Mesh(new THREE.SphereGeometry(4200, 24, 16), mat);
      root.add(sky);
      this._skyMat = mat;
    }

    // ---------- PMREM environment (金属反射用) ----------
    {
      const envScene = new THREE.Scene();
      const grad = new THREE.Mesh(
        new THREE.SphereGeometry(10, 16, 12),
        new THREE.MeshBasicMaterial({ side: THREE.BackSide, color: new THREE.Color(e.skyTop[0] * 0.3, e.skyTop[1] * 0.3, e.skyTop[2] * 0.3) })
      );
      envScene.add(grad);
      const glow = new THREE.Mesh(
        new THREE.SphereGeometry(2, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0x668899 })
      );
      glow.position.set(3, 6, 2);
      envScene.add(glow);
      const floor = new THREE.Mesh(
        new THREE.CircleGeometry(8, 16),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(e.skyDeep[0], e.skyDeep[1], e.skyDeep[2]) })
      );
      floor.rotation.x = -Math.PI / 2; floor.position.y = -4;
      envScene.add(floor);
      this._envRT = this._pmrem.fromScene(envScene, 0.035);
      this.scene.environment = this._envRT.texture;
      envScene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    }

    // ---------- terrain (MeshStandardMaterial + caustics/palette 注入) ----------
    {
      const SEG = preset.terrainSeg, SIZE = 4400;
      const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG);
      geo.rotateX(-Math.PI / 2);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) p.setY(i, this.terrainH(p.getX(i), p.getZ(i)));
      geo.computeVertexNormals();

      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0.0, envMapIntensity: 0.35 });
      const self = this;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = self.uniTime;
        shader.uniforms.uCaustic = { value: e.causticStrength };
        shader.uniforms.uSand = { value: new THREE.Vector3(...e.sandColor) };
        shader.uniforms.uRock = { value: new THREE.Vector3(...e.rockColor) };
        shader.uniforms.uFloorBase = { value: e.floorBase };
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vWp;\nvarying vec3 vNw;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = position;\nvNw = normal;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>
            varying vec3 vWp; varying vec3 vNw;
            uniform float uTime; uniform float uCaustic;
            uniform vec3 uSand; uniform vec3 uRock; uniform float uFloorBase;
            ${CAUSTIC_GLSL}`)
          .replace('#include <map_fragment>', `#include <map_fragment>
          {
            vec3 n = normalize(vNw);
            float slope = clamp(n.y, 0.0, 1.0);
            float detail = min(caustic(vWp.xz * 0.0008 + 31.7, 1.0), 1.5);
            vec3 base = mix(uRock, uSand, smoothstep(0.55, 0.88, slope));
            base *= (0.80 + 0.25 * detail) * 0.52;
            float hFac = clamp((vWp.y - uFloorBase + 60.0) / 300.0, 0.0, 1.0);
            base *= 0.62 + 0.5 * hFac;
            diffuseColor.rgb *= base;
          }`)
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          {
            vec3 n = normalize(vNw);
            float slope = clamp(n.y, 0.0, 1.0);
            float hFac = clamp((vWp.y - uFloorBase + 60.0) / 300.0, 0.0, 1.0);
            // 谷を反転した「光の網」(caustic() はほぼ全域が上限に張り付く形のため)
            float wv = max(1.0 - min(caustic(vWp.xz * 0.012, uTime * 0.55), 1.4) / 1.4, 0.0);
            float web = wv * wv * slope;
            totalEmissiveRadiance += vec3(0.30, 0.52, 0.62) * web * uCaustic * (0.35 + 0.75 * hFac) * 1.6;
          }`);
      };
      const terr = new THREE.Mesh(geo, mat);
      terr.receiveShadow = !!preset.shadows;
      root.add(terr);
      this._terrainMats.push(mat);
    }

    // ---------- water surface (from below) ----------
    {
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
        uniforms: { time: this.uniTime, sunDir: { value: SUN_DIR }, ...fogU() },
        vertexShader: /* glsl */`
          varying vec3 vW;
          void main(){
            vW = (modelMatrix * vec4(position,1.0)).xyz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
          }`,
        fragmentShader: /* glsl */`
          varying vec3 vW;
          uniform vec3 fogColor; uniform float fogDensity; uniform float time; uniform vec3 sunDir;
          ${CAUSTIC_GLSL}
          void main(){
            // caustic() は「ほぼ全域が上限・細い谷」型 → 谷を反転して光の網にする
            // 注: pow(0.0, 小数) は NaN を返すドライバがあるため底に微小値を足す
            float v1 = max(1.0 - min(caustic(vW.xz * 0.004 + vec2(time*0.008, 0.0), time * 0.4), 1.6) / 1.6, 0.0);
            float v2 = max(1.0 - min(caustic(vW.xz * 0.0013 + vec2(0.0, time*0.005), time * 0.25), 1.6) / 1.6, 0.0);
            float web1 = pow(v1 + 1e-5, 1.6);
            float web2 = pow(v2 + 1e-5, 1.6);
            vec3 col = vec3(0.03, 0.11, 0.19);
            col += vec3(0.45, 0.75, 0.88) * (web1 * 0.55 + web2 * 0.35);
            col += vec3(0.9, 1.0, 1.0) * web1 * web1 * web1 * 1.4;   // 網の芯だけHDRピーク (bloomが拾う)
            // 1枚クアッドのため頂点補間のフォグ深度は使えない → フラグメントで距離計算
            float fogDepth = length(vW - cameraPosition);
            float fogFactor = 1.0 - exp(-fogDensity * fogDensity * fogDepth * fogDepth);
            col = mix(col, fogColor, fogFactor);
            gl_FragColor = vec4(col, 0.9);
          }`
      });
      const surf = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000), mat);
      surf.rotation.x = Math.PI / 2;
      surf.position.y = SURFACE_Y;
      surf.renderOrder = 5;
      root.add(surf);
    }

    // ---------- rocks & spires (instanced) ----------
    {
      const rockGeo = new THREE.IcosahedronGeometry(1, 1);
      const rp = rockGeo.attributes.position;
      for (let i = 0; i < rp.count; i++) {
        const s = 1 + (hash2(rp.getX(i) * 5.1, rp.getY(i) * 7.7) - 0.5) * 0.55;
        rp.setXYZ(i, rp.getX(i) * s, rp.getY(i) * s * 0.8, rp.getZ(i) * s);
      }
      rockGeo.computeVertexNormals();
      const rockMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0.05, flatShading: true, envMapIntensity: 0.4 });
      const NR = stage.env.rocks;
      const rocks = new THREE.InstancedMesh(rockGeo, rockMat, NR);
      rocks.castShadow = rocks.receiveShadow = !!preset.shadows;
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), eu = new THREE.Euler(), c = new THREE.Color();
      for (let i = 0; i < NR; i++) {
        const ang = hash2(i, 1) * Math.PI * 2;
        const r = 120 + Math.sqrt(hash2(i, 2)) * (WORLD_R - 60);
        const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
        const y = this.terrainH(x, z);
        const s = 14 + hash2(i, 3) * 55;
        eu.set(hash2(i,4) * 0.6, hash2(i,5) * 6.28, hash2(i,6) * 0.6);
        m4.compose(new THREE.Vector3(x, y + s * 0.15, z), q.setFromEuler(eu), new THREE.Vector3(s, s * (0.7 + hash2(i,7) * 0.9), s));
        rocks.setMatrixAt(i, m4);
        c.setHSL(0.55 + hash2(i, 8) * 0.06, 0.18, 0.3 + hash2(i, 9) * 0.18);
        rocks.setColorAt(i, c);
        if (s > 22) this.colliders.push({ x, z, y: y + s * 0.3, r: s * 0.95 });
      }
      root.add(rocks);

      const spireGeo = new THREE.ConeGeometry(1, 4, 6);
      spireGeo.translate(0, 2, 0);
      const spireMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, flatShading: true });
      const NS = stage.env.spires;
      const spires = new THREE.InstancedMesh(spireGeo, spireMat, NS);
      spires.castShadow = !!preset.shadows;
      for (let i = 0; i < NS; i++) {
        const ang = hash2(i, 21) * Math.PI * 2;
        const r = 150 + Math.sqrt(hash2(i, 22)) * (WORLD_R - 100);
        const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
        const y = this.terrainH(x, z);
        const s = 4 + hash2(i, 23) * 14;
        eu.set(hash2(i,24) * 0.35, hash2(i,25) * 6.28, hash2(i,26) * 0.35);
        m4.compose(new THREE.Vector3(x, y, z), q.setFromEuler(eu), new THREE.Vector3(s * 0.6, s, s * 0.6));
        spires.setMatrixAt(i, m4);
        c.setHSL(hash2(i, 27) < 0.4 ? 0.02 : 0.78, 0.45, 0.35 + hash2(i, 28) * 0.2);
        spires.setColorAt(i, c);
        if (s > 10) this.colliders.push({ x, z, y: y + s * 1.6, r: s * 1.1 });
      }
      root.add(spires);
    }

    // ---------- kelp (instanced, 頂点シェーダで揺れ) ----------
    {
      const count = Math.round(stage.env.kelp * preset.kelpScale);
      if (count > 0) {
        const geo = new THREE.PlaneGeometry(3.2, 26, 1, 8);
        geo.translate(0, 13, 0);
        const inst = new THREE.InstancedBufferGeometry();
        inst.index = geo.index;
        inst.attributes.position = geo.attributes.position;
        inst.attributes.uv = geo.attributes.uv;
        const offs = new Float32Array(count * 3), phase = new Float32Array(count), scl = new Float32Array(count), hue = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          const ang = hash2(i, 71) * Math.PI * 2;
          const r = 130 + Math.sqrt(hash2(i, 72)) * (WORLD_R - 150);
          const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
          offs[i*3] = x; offs[i*3+1] = this.terrainH(x, z) - 1; offs[i*3+2] = z;
          phase[i] = hash2(i, 73) * 6.28;
          scl[i] = 0.5 + hash2(i, 74) * 1.3;
          hue[i] = hash2(i, 75);
        }
        inst.setAttribute('iOffset', new THREE.InstancedBufferAttribute(offs, 3));
        inst.setAttribute('iPhase', new THREE.InstancedBufferAttribute(phase, 1));
        inst.setAttribute('iScale', new THREE.InstancedBufferAttribute(scl, 1));
        inst.setAttribute('iHue', new THREE.InstancedBufferAttribute(hue, 1));
        inst.instanceCount = count;
        const mat = this._kelpMat = new THREE.ShaderMaterial({
          side: THREE.DoubleSide, fog: false,
          uniforms: { time: this.uniTime, sunDir: { value: SUN_DIR }, ...fogU() },
          vertexShader: /* glsl */`
            attribute vec3 iOffset; attribute float iPhase; attribute float iScale; attribute float iHue;
            uniform float time;
            varying float vShade; varying float vHue; varying float vFogDepth; varying float vY;
            void main(){
              vec3 p = position * iScale;
              float bendT = pow(uv.y, 1.7);
              float sway = sin(time * 0.7 + iPhase) * 4.5 + sin(time * 1.3 + iPhase * 2.0) * 1.5;
              p.x += sway * bendT * iScale;
              p.z += cos(time * 0.55 + iPhase) * 3.0 * bendT * iScale;
              vec3 wp = p + iOffset;
              vec4 mv = viewMatrix * vec4(wp, 1.0);
              vFogDepth = -mv.z;
              vShade = 0.5 + 0.5 * uv.y;
              vHue = iHue; vY = uv.y;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: /* glsl */`
            varying float vShade; varying float vHue; varying float vFogDepth; varying float vY;
            uniform vec3 fogColor; uniform float fogDensity;
            void main(){
              vec3 a = vec3(0.05, 0.22, 0.10);
              vec3 b = vec3(0.10, 0.35, 0.16);
              vec3 col = mix(a, b, vHue) * (0.35 + 0.85 * vShade);
              float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
              col = mix(col, fogColor, fogFactor);
              gl_FragColor = vec4(col, 1.0);
            }`
        });
        const kelp = new THREE.Mesh(inst, mat);
        kelp.frustumCulled = false;
        root.add(kelp);
      }
    }

    // ---------- fish schools ----------
    this._fish = [];
    if (preset.fish && stage.env.fishSchools > 0) {
      const fishGeo = mergeGeoms([
        new THREE.SphereGeometry(1, 6, 5).scale(0.32, 0.42, 1.4),
        new THREE.ConeGeometry(0.5, 1.2, 4).rotateX(-Math.PI / 2).translate(0, 0, 1.7),
      ]);
      fishGeo.computeVertexNormals();
      for (let s = 0; s < stage.env.fishSchools; s++) {
        const N = 60 + Math.floor(hash2(s, 91) * 60);
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color().setHSL(0.52 + hash2(s, 92) * 0.12, 0.5, 0.6),
          metalness: 0.7, roughness: 0.35,
        });
        const mesh = new THREE.InstancedMesh(fishGeo, mat, N);
        mesh.frustumCulled = false;
        const ang = hash2(s, 93) * Math.PI * 2;
        const anchor = new THREE.Vector3(Math.cos(ang) * (300 + hash2(s, 94) * 900), 0, Math.sin(ang) * (300 + hash2(s, 94) * 900));
        anchor.y = Math.max(this.terrainH(anchor.x, anchor.z) + 90, stage.env.floorBase + 120);
        const members = [];
        for (let i = 0; i < N; i++) {
          members.push({
            r: 12 + hash2(i, s * 7 + 1) * 46,
            h: (hash2(i, s * 7 + 2) - 0.5) * 34,
            sp: 0.5 + hash2(i, s * 7 + 3) * 0.7,
            ph: hash2(i, s * 7 + 4) * 6.28,
            sc: 1.6 + hash2(i, s * 7 + 5) * 1.8,
          });
        }
        this._fish.push({ mesh, anchor, members, drift: hash2(s, 95) * 6.28 });
        root.add(mesh);
      }
    }

    // ---------- vents (熱水噴出孔) ----------
    this._vents = [];
    if (stage.env.vents > 0) {
      const chimGeo = new THREE.CylinderGeometry(2.5, 9, 46, 7);
      const chimMat = new THREE.MeshStandardMaterial({ color: 0x2a2226, roughness: 0.9, flatShading: true });
      const glowMat = new THREE.SpriteMaterial({ map: softTex, color: 0xff7a30, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      const SMOKE_N = 42;
      for (let i = 0; i < stage.env.vents; i++) {
        const ang = hash2(i, 55) * Math.PI * 2;
        const r = 200 + Math.sqrt(hash2(i, 56)) * (WORLD_R - 400);
        const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
        const y = this.terrainH(x, z);
        const chim = new THREE.Mesh(chimGeo, chimMat);
        chim.position.set(x, y + 20, z);
        chim.castShadow = !!preset.shadows;
        root.add(chim);
        this.colliders.push({ x, z, y: y + 20, r: 14 });
        const glow = new THREE.Sprite(glowMat.clone());
        glow.scale.setScalar(26);
        glow.position.set(x, y + 46, z);
        root.add(glow);
        // smoke points
        const pos = new Float32Array(SMOKE_N * 3), age = new Float32Array(SMOKE_N);
        for (let j = 0; j < SMOKE_N; j++) age[j] = hash2(j, i) * 1.0;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y + 100, z), 220);
        const smokeMat = new THREE.PointsMaterial({
          map: softTex, size: 26, transparent: true, opacity: 0.16,
          color: 0xcc8855, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
        });
        const pts = new THREE.Points(geo, smokeMat);
        root.add(pts);
        this._vents.push({ pts, glow, x, yTop: y + 44, z, age, phase: hash2(i, 57) * 6.28 });
      }
    }

    // ---------- marine snow ----------
    {
      const N = Math.round(1600 * preset.particleScale), RANGE = 480;
      const pos = new Float32Array(N * 3), seed = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        pos[i*3] = Math.random() * RANGE; pos[i*3+1] = Math.random() * RANGE; pos[i*3+2] = Math.random() * RANGE;
        seed[i] = Math.random();
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, fog: false,
        uniforms: { time: this.uniTime, camPos: { value: new THREE.Vector3() }, map: { value: softTex } },
        vertexShader: /* glsl */`
          attribute float seed; uniform float time; uniform vec3 camPos; varying float vA;
          void main(){
            float R = 480.0;
            vec3 p = position;
            p.y -= time * (2.0 + seed * 4.0);
            p.x += sin(time * 0.4 + seed * 20.0) * 6.0;
            p = mod(p - camPos, R) - R * 0.5 + camPos;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            float d = -mv.z;
            vA = (0.14 + seed * 0.2) * smoothstep(420.0, 200.0, d);
            gl_PointSize = (1.5 + seed * 2.6) * 320.0 / max(d, 1.0);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */`
          uniform sampler2D map; varying float vA;
          void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vec3(0.75,0.9,1.0), t.a * vA); }`
      });
      this._snowMat = mat;
      const snow = new THREE.Points(geo, mat);
      root.add(snow);
    }

    // bubbles point cloud はプール制で常設
    root.add(this._bubblePts);
  }

  dispose() {
    if (!this.root) return;
    if (this.sun) this.sun.dispose();   // シャドウマップRTの解放 (traverseでは拾えない)
    this.root.remove(this._bubblePts);
    this.scene.remove(this.root);
    this.root.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach(m => {
          for (const k in m) { if (m[k] && m[k].isTexture && m[k] !== softTex && m[k] !== bubbleTex && m[k] !== ringTex) m[k].dispose(); }
          m.dispose();
        });
      }
    });
    if (this._envRT) { this._envRT.dispose(); this._envRT = null; }
    this.scene.environment = null;
    this.root = null;
    this._terrainMats = [];
    this._fish = [];
    this._vents = [];
  }

  // =========================================================== bubbles (pool)
  _bubbleInit() {
    const N = this.BUBBLE_N = 900;
    this._bub = {
      i: 0, life: new Float32Array(N), max: new Float32Array(N),
      vel: new Float32Array(N * 3), pos: new Float32Array(N * 3), size: new Float32Array(N),
    };
    const geo = new THREE.BufferGeometry();
    this._bubPos = new THREE.BufferAttribute(new Float32Array(N * 3), 3);
    this._bubSize = new THREE.BufferAttribute(new Float32Array(N), 1);
    geo.setAttribute('position', this._bubPos);
    geo.setAttribute('bsize', this._bubSize);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false,
      uniforms: { map: { value: bubbleTex } },
      vertexShader: /* glsl */`
        attribute float bsize; varying float vA;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float d = -mv.z;
          vA = step(0.01, bsize) * 0.75 * smoothstep(500.0, 250.0, d);
          gl_PointSize = bsize * 460.0 / max(d, 1.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D map; varying float vA;
        void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vec3(0.8,0.95,1.0), t.a * vA); }`
    });
    this._bubblePts = new THREE.Points(geo, mat);
  }

  spawnBubble(x, y, z, size, vx = 0, vy = 0, vz = 0) {
    const b = this._bub;
    const i = b.i = (b.i + 1) % this.BUBBLE_N;
    b.life[i] = b.max[i] = 1.2 + Math.random() * 2.2;
    b.pos[i*3] = x; b.pos[i*3+1] = y; b.pos[i*3+2] = z;
    b.vel[i*3] = vx + (Math.random()-0.5)*3; b.vel[i*3+1] = vy + 8 + Math.random()*8; b.vel[i*3+2] = vz + (Math.random()-0.5)*3;
    b.size[i] = size;
  }

  _updateBubbles(dt) {
    const b = this._bub;
    for (let i = 0; i < this.BUBBLE_N; i++) {
      if (b.life[i] <= 0) { this._bubSize.array[i] = 0; continue; }
      b.life[i] -= dt;
      b.pos[i*3]   += b.vel[i*3] * dt;
      b.pos[i*3+1] += b.vel[i*3+1] * dt;
      b.pos[i*3+2] += b.vel[i*3+2] * dt;
      b.vel[i*3+1] += 6 * dt;
      this._bubPos.array[i*3] = b.pos[i*3];
      this._bubPos.array[i*3+1] = b.pos[i*3+1];
      this._bubPos.array[i*3+2] = b.pos[i*3+2];
      this._bubSize.array[i] = b.size[i] * Math.min(1, b.life[i] / b.max[i] + 0.4);
    }
    this._bubPos.needsUpdate = true;
    this._bubSize.needsUpdate = true;
  }

  // =========================================================== per-frame
  update(dt, time, camera, playerPos) {
    this.uniTime.value = time;
    if (!this.root) return;
    if (this._snowMat) this._snowMat.uniforms.camPos.value.copy(camera.position);
    this._updateBubbles(dt);

    // shadow frustum follows player
    if (this.sun) {
      this.sun.position.copy(playerPos).addScaledVector(SUN_DIR, 600);
      this.sun.target.position.copy(playerPos);
    }
    this.sunWorld.copy(camera.position).addScaledVector(SUN_DIR, 3000);

    // fish
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3(), vel = new THREE.Vector3(), look = new THREE.Matrix4(), scl = new THREE.Vector3();
    for (const sc of this._fish) {
      sc.drift += dt * 0.05;
      const cx = sc.anchor.x + Math.cos(sc.drift) * 60;
      const cz = sc.anchor.z + Math.sin(sc.drift * 0.8) * 60;
      const cy = sc.anchor.y + Math.sin(sc.drift * 1.7) * 14;
      for (let i = 0; i < sc.members.length; i++) {
        const f = sc.members[i];
        const a = time * f.sp + f.ph;
        pos.set(cx + Math.cos(a) * f.r, cy + f.h + Math.sin(a * 1.4 + f.ph) * 4, cz + Math.sin(a) * f.r);
        vel.set(-Math.sin(a) * f.r * f.sp, Math.cos(a * 1.4 + f.ph) * 4 * 1.4 * f.sp, Math.cos(a) * f.r * f.sp);
        look.lookAt(pos, vel.add(pos), up);
        q.setFromRotationMatrix(look);
        m4.compose(pos, q, scl.setScalar(f.sc));
        sc.mesh.setMatrixAt(i, m4);
      }
      sc.mesh.instanceMatrix.needsUpdate = true;
    }

    // vents
    for (const v of this._vents) {
      const arr = v.pts.geometry.attributes.position.array;
      const N = v.age.length;
      for (let j = 0; j < N; j++) {
        v.age[j] += dt * 0.22;
        if (v.age[j] > 1) v.age[j] -= 1;
        const t = v.age[j];
        arr[j*3]   = v.x + Math.sin(t * 9 + j * 2.3 + v.phase) * 6 * t;
        arr[j*3+1] = v.yTop + t * 130;
        arr[j*3+2] = v.z + Math.cos(t * 7 + j * 1.7 + v.phase) * 6 * t;
      }
      v.pts.geometry.attributes.position.needsUpdate = true;
      v.glow.material.opacity = 0.55 + Math.sin(time * 5 + v.phase) * 0.25;
    }
  }
}
