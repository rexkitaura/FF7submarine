// =============================================================================
// 自作HDRポストプロセス:
//   scene(HDR/HalfFloat, depth) → bright pass → multi-mip gaussian bloom
//   → screen-space god rays (depth occlusion radial march)
//   → composite (ACES tonemap / exposure / color grade / vignette / grain /
//                 chromatic aberration / underwater wobble / manual sRGB)
//   → FXAA → screen
// =============================================================================
import * as THREE from 'three';

const _vs = new THREE.Vector3();

const VERT = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

class FSQuad {
  constructor() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1,-1,0, 3,-1,0, -1,3,0]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0,0, 2,0, 0,2]), 2));
    this.mesh = new THREE.Mesh(geo, null);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.scene = new THREE.Scene();
    this.scene.add(this.mesh);
  }
  render(renderer, material) {
    this.mesh.material = material;
    renderer.render(this.scene, this.cam);
  }
}

function makeRT(w, h, hdr = true) {
  return new THREE.WebGLRenderTarget(Math.max(1, w | 0), Math.max(1, h | 0), {
    type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

export class PostFX {
  constructor(renderer) {
    this.renderer = renderer;
    this.quad = new FSQuad();
    this.enabled = true;

    // options (config() で上書き)
    this.bloomLevels = 5;
    this.bloomStrength = 0.85;
    this.godRaysEnabled = true;
    this.godRaySamples = 48;
    this.godRayStrength = 1.0;
    this.grain = true;
    this.aberration = true;
    this.exposure = 1.25;

    this.w = 4; this.h = 4;

    // ---- scene RT (HDR + depth) ----
    this.sceneRT = makeRT(4, 4, true);
    this.sceneRT.depthBuffer = true;
    this.sceneRT.depthTexture = new THREE.DepthTexture(4, 4);
    this.sceneRT.depthTexture.type = THREE.UnsignedIntType;

    this.ldrRT = makeRT(4, 4, false);
    this.godRT = makeRT(4, 4, false);
    this.bloomRTs = [];   // [{a, b}] per level
    this._allocBloom();

    // ---- materials ----
    this.brightMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, threshold: { value: 1.0 }, knee: { value: 0.6 } },
      vertexShader: VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tSrc; uniform float threshold; uniform float knee;
        varying vec2 vUv;
        void main() {
          // 入力を先にクランプ: Inf が l に入ると Inf/Inf = NaN が出力に混入する
          vec3 c = clamp(texture2D(tSrc, vUv).rgb, vec3(0.0), vec3(64.0));
          float l = max(c.r, max(c.g, c.b));
          float soft = clamp((l - threshold + knee) / (2.0 * knee), 0.0, 1.0);
          soft = soft * soft * (3.0 - 2.0 * soft);
          float w = max(soft, step(threshold, l));
          vec3 o = c * w * max(0.0, l - threshold) / max(l, 1e-4);
          gl_FragColor = vec4(clamp(o, vec3(0.0), vec3(48.0)), 1.0);   // half-float Inf/NaN 汚染防止
        }`
    });

    this.blurMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, dir: { value: new THREE.Vector2(1, 0) }, texel: { value: new THREE.Vector2() } },
      vertexShader: VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tSrc; uniform vec2 dir; uniform vec2 texel;
        varying vec2 vUv;
        void main() {
          vec2 d = dir * texel;
          vec3 c = texture2D(tSrc, vUv).rgb * 0.227027;
          c += (texture2D(tSrc, vUv + d * 1.3846).rgb + texture2D(tSrc, vUv - d * 1.3846).rgb) * 0.316216;
          c += (texture2D(tSrc, vUv + d * 3.2308).rgb + texture2D(tSrc, vUv - d * 3.2308).rgb) * 0.070270;
          gl_FragColor = vec4(c, 1.0);
        }`
    });

    this.godMat = new THREE.ShaderMaterial({
      defines: { SAMPLES: 48 },
      uniforms: {
        tDepth: { value: null }, sunScreen: { value: new THREE.Vector2(0.5, 0.9) },
        density: { value: 0.9 }, decay: { value: 0.965 }, weight: { value: 0.05 },
      },
      vertexShader: VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tDepth; uniform vec2 sunScreen;
        uniform float density; uniform float decay; uniform float weight;
        varying vec2 vUv;
        void main() {
          vec2 uv = vUv;
          vec2 delta = (sunScreen - uv) * density / float(SAMPLES);
          float illum = 1.0;
          float acc = 0.0;
          for (int i = 0; i < SAMPLES; i++) {
            uv += delta;
            float d = texture2D(tDepth, clamp(uv, 0.001, 0.999)).x;
            float open = step(0.99995, d);   // 何も描かれていない = 光が通る
            acc += open * illum * weight;
            illum *= decay;
          }
          // 太陽から離れた画素は減衰 (これが無いと画面全体が乳白色に持ち上がる)
          float fall = exp(-length(vUv - sunScreen) * 1.9);
          gl_FragColor = vec4(vec3(acc * fall), 1.0);
        }`
    });

    this.compositeMat = new THREE.ShaderMaterial({
      defines: { BLOOM_LEVELS: 5 },
      uniforms: {
        tScene: { value: null },
        tGod: { value: null },
        tBloom0: { value: null }, tBloom1: { value: null }, tBloom2: { value: null },
        tBloom3: { value: null }, tBloom4: { value: null }, tBloom5: { value: null },
        bloomStrength: { value: 0.85 },
        godStrength: { value: 1.0 },
        godTint: { value: new THREE.Color(0.55, 0.8, 0.95) },
        exposure: { value: 1.25 },
        time: { value: 0 },
        grainAmt: { value: 0.022 },
        aberrAmt: { value: 1.0 },
        wobbleAmt: { value: 1.0 },
        vignetteAmt: { value: 0.42 },
      },
      vertexShader: VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tScene; uniform sampler2D tGod;
        #if BLOOM_LEVELS > 0
        uniform sampler2D tBloom0;
        #endif
        #if BLOOM_LEVELS > 1
        uniform sampler2D tBloom1;
        #endif
        #if BLOOM_LEVELS > 2
        uniform sampler2D tBloom2;
        #endif
        #if BLOOM_LEVELS > 3
        uniform sampler2D tBloom3;
        #endif
        #if BLOOM_LEVELS > 4
        uniform sampler2D tBloom4;
        #endif
        #if BLOOM_LEVELS > 5
        uniform sampler2D tBloom5;
        #endif
        uniform float bloomStrength; uniform float godStrength; uniform vec3 godTint;
        uniform float exposure; uniform float time;
        uniform float grainAmt; uniform float aberrAmt; uniform float wobbleAmt; uniform float vignetteAmt;
        varying vec2 vUv;

        vec3 aces(vec3 x) {
          return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
        }
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

        void main() {
          vec2 uv = vUv;
          // 水中の微かな屈折ゆらぎ
          uv += vec2(sin(uv.y * 22.0 + time * 1.4), cos(uv.x * 19.0 + time * 1.1)) * 0.0011 * wobbleAmt;

          // 色収差 (端にいくほど)
          vec2 off = (uv - 0.5);
          float r2 = dot(off, off);
          vec2 ab = off * r2 * 0.012 * aberrAmt;
          vec3 col;
          col.r = texture2D(tScene, uv + ab).r;
          col.g = texture2D(tScene, uv).g;
          col.b = texture2D(tScene, uv - ab).b;

          // bloom (mip合成, アンロール — WebGLはサンプラー配列の動的添字不可)
          vec3 bloom = vec3(0.0);
          #if BLOOM_LEVELS > 0
          bloom += texture2D(tBloom0, uv).rgb * 1.0;
          #endif
          #if BLOOM_LEVELS > 1
          bloom += texture2D(tBloom1, uv).rgb * 0.82;
          #endif
          #if BLOOM_LEVELS > 2
          bloom += texture2D(tBloom2, uv).rgb * 0.6724;
          #endif
          #if BLOOM_LEVELS > 3
          bloom += texture2D(tBloom3, uv).rgb * 0.5514;
          #endif
          #if BLOOM_LEVELS > 4
          bloom += texture2D(tBloom4, uv).rgb * 0.4522;
          #endif
          #if BLOOM_LEVELS > 5
          bloom += texture2D(tBloom5, uv).rgb * 0.3708;
          #endif
          col += bloom * bloomStrength;

          // god rays
          float g = texture2D(tGod, uv).r;
          col += godTint * g * godStrength;

          // tonemap + grade
          col *= exposure;
          col = aces(col);
          // 深海の色被り: シャドウを青緑へ
          col = mix(col, col * vec3(0.82, 1.0, 1.08), 0.35);

          // vignette
          float vig = 1.0 - vignetteAmt * smoothstep(0.35, 1.05, length(off) * 1.4142);
          col *= vig;

          // grain
          col += (hash(vUv * (time + 13.7)) - 0.5) * grainAmt;

          // manual sRGB
          col = pow(max(col, 0.0), vec3(1.0 / 2.2));
          gl_FragColor = vec4(col, 1.0);
        }`
    });

    this.fxaaMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, texel: { value: new THREE.Vector2() } },
      vertexShader: VERT,
      fragmentShader: /* glsl */`
        uniform sampler2D tSrc; uniform vec2 texel;
        varying vec2 vUv;
        void main() {
          vec3 rgbNW = texture2D(tSrc, vUv + vec2(-1.0, -1.0) * texel).rgb;
          vec3 rgbNE = texture2D(tSrc, vUv + vec2( 1.0, -1.0) * texel).rgb;
          vec3 rgbSW = texture2D(tSrc, vUv + vec2(-1.0,  1.0) * texel).rgb;
          vec3 rgbSE = texture2D(tSrc, vUv + vec2( 1.0,  1.0) * texel).rgb;
          vec3 rgbM  = texture2D(tSrc, vUv).rgb;
          vec3 luma = vec3(0.299, 0.587, 0.114);
          float lumaNW = dot(rgbNW, luma), lumaNE = dot(rgbNE, luma);
          float lumaSW = dot(rgbSW, luma), lumaSE = dot(rgbSE, luma);
          float lumaM = dot(rgbM, luma);
          float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
          float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
          vec2 dir = vec2(-((lumaNW + lumaNE) - (lumaSW + lumaSE)), ((lumaNW + lumaSW) - (lumaNE + lumaSE)));
          float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 0.0078125);
          float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
          dir = clamp(dir * rcpDirMin, -8.0, 8.0) * texel;
          vec3 rgbA = 0.5 * (texture2D(tSrc, vUv + dir * (1.0/3.0 - 0.5)).rgb + texture2D(tSrc, vUv + dir * (2.0/3.0 - 0.5)).rgb);
          vec3 rgbB = rgbA * 0.5 + 0.25 * (texture2D(tSrc, vUv + dir * -0.5).rgb + texture2D(tSrc, vUv + dir * 0.5).rgb);
          float lumaB = dot(rgbB, luma);
          gl_FragColor = vec4((lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB, 1.0);
        }`
    });
  }

  _allocBloom() {
    for (const l of this.bloomRTs) { l.a.dispose(); l.b.dispose(); }
    this.bloomRTs = [];
    let w = this.w >> 1, h = this.h >> 1;
    for (let i = 0; i < this.bloomLevels; i++) {
      this.bloomRTs.push({ a: makeRT(w, h, true), b: makeRT(w, h, true) });
      w = Math.max(4, w >> 1); h = Math.max(4, h >> 1);
    }
  }

  config({ bloomLevels, godRays, godRaySamples, grain, aberration }) {
    let realloc = false;
    if (bloomLevels !== undefined && bloomLevels !== this.bloomLevels) { this.bloomLevels = bloomLevels; realloc = true; }
    if (godRays !== undefined) this.godRaysEnabled = godRays;
    if (godRaySamples !== undefined && godRaySamples !== this.godMat.defines.SAMPLES) {
      this.godMat.defines.SAMPLES = godRaySamples;
      this.godMat.needsUpdate = true;
    }
    if (grain !== undefined) this.compositeMat.uniforms.grainAmt.value = grain ? 0.022 : 0.0;
    if (aberration !== undefined) this.compositeMat.uniforms.aberrAmt.value = aberration ? 1.0 : 0.0;
    if (this.compositeMat.defines.BLOOM_LEVELS !== this.bloomLevels) {
      this.compositeMat.defines.BLOOM_LEVELS = this.bloomLevels;
      this.compositeMat.needsUpdate = true;
    }
    if (realloc) this._allocBloom();
  }

  setSize(w, h) {
    w = Math.max(4, w | 0); h = Math.max(4, h | 0);
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    this.sceneRT.setSize(w, h);
    this.ldrRT.setSize(w, h);
    this.godRT.setSize(w >> 1, h >> 1);
    this._allocBloom();
  }

  // sunWorld: THREE.Vector3 (光源のワールド位置 = 太陽方向 * 大きな距離)
  render(scene, camera, { time = 0, sunWorld = null, godStrength = 1.0, exposure = 1.25, bloomStrength = 0.85 } = {}) {
    const r = this.renderer;

    // 1) scene → HDR RT
    r.setRenderTarget(this.sceneRT);
    r.render(scene, camera);

    // 2) bloom chain
    this.brightMat.uniforms.tSrc.value = this.sceneRT.texture;
    r.setRenderTarget(this.bloomRTs[0].a);
    this.quad.render(r, this.brightMat);
    let src = this.bloomRTs[0].a;
    const bloomTex = [];
    for (let i = 0; i < this.bloomLevels; i++) {
      const lvl = this.bloomRTs[i];
      const tw = lvl.a.width, th = lvl.a.height;
      if (i > 0) { // downsample previous level into this level's a
        this.blurMat.uniforms.tSrc.value = src.texture;
        this.blurMat.uniforms.dir.value.set(0.5, 0.5);
        this.blurMat.uniforms.texel.value.set(1 / tw, 1 / th);
        r.setRenderTarget(lvl.a);
        this.quad.render(r, this.blurMat);
      }
      // H blur a→b
      this.blurMat.uniforms.tSrc.value = lvl.a.texture;
      this.blurMat.uniforms.dir.value.set(1, 0);
      this.blurMat.uniforms.texel.value.set(1 / tw, 1 / th);
      r.setRenderTarget(lvl.b);
      this.quad.render(r, this.blurMat);
      // V blur b→a
      this.blurMat.uniforms.tSrc.value = lvl.b.texture;
      this.blurMat.uniforms.dir.value.set(0, 1);
      r.setRenderTarget(lvl.a);
      this.quad.render(r, this.blurMat);
      src = lvl.a;
      bloomTex.push(lvl.a.texture);
    }

    // 3) god rays (half res, depth-based)
    let godOn = false;
    if (this.godRaysEnabled && sunWorld && godStrength > 0.01) {
      _vs.copy(sunWorld).applyMatrix4(camera.matrixWorldInverse);
      const inFront = _vs.z < -1;   // カメラは -Z を向く
      const p = _vs.copy(sunWorld).project(camera);
      if (inFront) {
        const sx = p.x * 0.5 + 0.5, sy = p.y * 0.5 + 0.5;
        // 画面から離れすぎたらフェード
        const edge = Math.max(Math.abs(p.x), Math.abs(p.y));
        const fade = Math.max(0, 1.6 - edge) / 1.6;
        if (fade > 0.02) {
          this.godMat.uniforms.tDepth.value = this.sceneRT.depthTexture;
          this.godMat.uniforms.sunScreen.value.set(sx, sy);
          this.godMat.uniforms.weight.value = 0.035 * fade;
          r.setRenderTarget(this.godRT);
          this.quad.render(r, this.godMat);
          godOn = true;
        }
      }
    }
    if (!godOn) {
      r.setRenderTarget(this.godRT);
      r.setClearColor(0x000000, 1);
      r.clear(true, false, false);
    }

    // 4) composite → LDR
    const cu = this.compositeMat.uniforms;
    cu.tScene.value = this.sceneRT.texture;
    cu.tGod.value = this.godRT.texture;
    for (let i = 0; i < 6; i++) {
      const u = cu['tBloom' + i];
      if (u) u.value = bloomTex[i] || null;
    }
    cu.bloomStrength.value = bloomStrength;
    cu.godStrength.value = godStrength;
    cu.exposure.value = exposure;
    cu.time.value = time;
    r.setRenderTarget(this.ldrRT);
    this.quad.render(r, this.compositeMat);

    // 5) FXAA → screen
    let finalTex = this.ldrRT.texture;
    if (this.debugView === 'scene') finalTex = this.sceneRT.texture;
    else if (this.debugView === 'god') finalTex = this.godRT.texture;
    else if (this.debugView === 'bloom0') finalTex = this.bloomRTs[0].a.texture;
    else if (this.debugView === 'bloom2') finalTex = this.bloomRTs[2].a.texture;
    this.fxaaMat.uniforms.tSrc.value = finalTex;
    this.fxaaMat.uniforms.texel.value.set(1 / this.w, 1 / this.h);
    r.setRenderTarget(null);
    this.quad.render(r, this.fxaaMat);
  }
}
