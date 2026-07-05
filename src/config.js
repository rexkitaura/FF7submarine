// =============================================================================
// ステージ定義 & 画質プリセット
// ステージ追加はこの配列に1エントリ足すだけ (world.js/game.js がデータ駆動で構築)
// =============================================================================

export const STAGES = [
  {
    id: 'reef',
    name: '珊瑚礁の海',
    difficulty: '初級',
    stars: 1,
    desc: '明るい浅瀬の珊瑚礁。護衛は少なく、視界も良好。基本操作を掴め。',
    timeLimit: 600,
    playerHp: 100,
    // --- environment ---
    env: {
      fogColor: 0x0a3a5e, fogDensity: 0.00120,
      skyTop: [0.10, 0.34, 0.52], skyDeep: [0.010, 0.06, 0.12],
      sunColor: 0xd8f0ff, sunIntensity: 1.0,
      hemiSky: 0xaadcff, hemiGround: 0x0e2a44, hemiIntensity: 0.4,
      exposure: 1.30,
      floorBase: -300, hillAmp: 110, ridgeAmp: 160, rimHeight: 560,
      terrainSeed: 7.3,
      sandColor: [0.58, 0.52, 0.38], rockColor: [0.24, 0.30, 0.34],
      causticStrength: 0.55,
      rocks: 130, spires: 150, kelp: 260, fishSchools: 4,
      vents: 0,
      godRayStrength: 1.0,
      headlight: 0,
    },
    // --- enemies / hazards ---
    escorts: 3, escortHp: 2, escortAggro: 600, escortFireRange: 550,
    flagHp: 6, flagSpeed: 52, flagFleeSpeed: 68,
    mines: 10,
    enemyTorpSpeed: 135, enemyTorpDamage: 11,
  },
  {
    id: 'canyon',
    name: '深海峡谷',
    difficulty: '中級',
    stars: 2,
    desc: '切り立つ峡谷が視界と航路を阻む。護衛艦の哨戒網を掻い潜れ。',
    timeLimit: 480,
    playerHp: 100,
    env: {
      fogColor: 0x062940, fogDensity: 0.00165,
      skyTop: [0.07, 0.24, 0.40], skyDeep: [0.006, 0.04, 0.09],
      sunColor: 0xc0e4ff, sunIntensity: 0.8,
      hemiSky: 0x86bce0, hemiGround: 0x081f34, hemiIntensity: 0.32,
      exposure: 1.24,
      floorBase: -360, hillAmp: 150, ridgeAmp: 340, rimHeight: 640,
      terrainSeed: 41.7,
      sandColor: [0.42, 0.40, 0.33], rockColor: [0.18, 0.22, 0.28],
      causticStrength: 0.38,
      rocks: 170, spires: 130, kelp: 120, fishSchools: 2,
      vents: 0,
      godRayStrength: 0.8,
      headlight: 2600,
    },
    escorts: 5, escortHp: 2, escortAggro: 700, escortFireRange: 600,
    flagHp: 8, flagSpeed: 58, flagFleeSpeed: 78,
    mines: 22,
    enemyTorpSpeed: 150, enemyTorpDamage: 13,
  },
  {
    id: 'abyss',
    name: '深淵の熱水域',
    difficulty: '上級',
    stars: 3,
    desc: '光の届かぬ熱水噴出域。闇と機雷原の中、最速の敵旗艦を仕留めろ。',
    timeLimit: 420,
    playerHp: 100,
    env: {
      fogColor: 0x03141f, fogDensity: 0.00230,
      skyTop: [0.03, 0.10, 0.18], skyDeep: [0.002, 0.015, 0.035],
      sunColor: 0x86b8dc, sunIntensity: 0.5,
      hemiSky: 0x4a7ea6, hemiGround: 0x040f1c, hemiIntensity: 0.22,
      exposure: 1.35,
      floorBase: -400, hillAmp: 130, ridgeAmp: 260, rimHeight: 700,
      terrainSeed: 113.9,
      sandColor: [0.30, 0.28, 0.26], rockColor: [0.14, 0.15, 0.18],
      causticStrength: 0.15,
      rocks: 180, spires: 90, kelp: 40, fishSchools: 1,
      vents: 9,
      godRayStrength: 0.35,
      headlight: 9000,
    },
    escorts: 7, escortHp: 3, escortAggro: 800, escortFireRange: 650,
    flagHp: 10, flagSpeed: 64, flagFleeSpeed: 88,
    mines: 34,
    enemyTorpSpeed: 165, enemyTorpDamage: 16,
  },
];

// =============================================================================
// 画質プリセット (自動 = 高 + 動的解像度の積極利用)
// =============================================================================
export const QUALITY = {
  low: {
    label: '低',
    maxDpr: 1.0, resFloor: 0.5,
    shadows: false, shadowMap: 1024,
    bloomLevels: 3, bloomRes: 0.4,
    godRays: false, godRaySamples: 24,
    terrainSeg: 140,
    particleScale: 0.5, fish: false, kelpScale: 0.4,
    grain: false, aberration: false,
  },
  medium: {
    label: '中',
    maxDpr: 1.0, resFloor: 0.6,
    shadows: true, shadowMap: 1024,
    bloomLevels: 4, bloomRes: 0.5,
    godRays: true, godRaySamples: 32,
    terrainSeg: 200,
    particleScale: 1.0, fish: true, kelpScale: 0.7,
    grain: true, aberration: false,
  },
  high: {
    label: '高',
    maxDpr: 1.5, resFloor: 0.65,
    shadows: true, shadowMap: 2048,
    bloomLevels: 5, bloomRes: 0.5,
    godRays: true, godRaySamples: 48,
    terrainSeg: 260,
    particleScale: 1.5, fish: true, kelpScale: 1.0,
    grain: true, aberration: true,
  },
  ultra: {
    label: 'ウルトラ',
    maxDpr: 2.0, resFloor: 0.7,
    shadows: true, shadowMap: 4096,
    bloomLevels: 6, bloomRes: 0.6,
    godRays: true, godRaySamples: 64,
    terrainSeg: 340,
    particleScale: 2.2, fish: true, kelpScale: 1.4,
    grain: true, aberration: true,
  },
};
export const QUALITY_ORDER = ['low', 'medium', 'high', 'ultra'];

export const RANKS = [
  { rank: 'S', color: '#ffe27a' },
  { rank: 'A', color: '#8dffb8' },
  { rank: 'B', color: '#8fd8ff' },
  { rank: 'C', color: '#cfcfcf' },
];

// time used ratio & remaining hp → rank
export function calcRank(usedRatio, hp) {
  const score = (1 - usedRatio) * 60 + hp * 0.4;
  if (score >= 72) return 'S';
  if (score >= 55) return 'A';
  if (score >= 35) return 'B';
  return 'C';
}
