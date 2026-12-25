/**
 * CipherMachine · 核心逻辑引擎
 * 纯函数实现：确定性关卡生成、划线/圆点判定、候选解求解、难度分级
 * 同时兼容浏览器全局对象与 Node.js CommonJS（便于单元测试）
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.CipherEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const COLS = 4;
  const ROWS = 7;
  const COLOR_COUNT = 6;
  const BASIC_TOTAL = 100;
  const ADVANCED_TOTAL = 500;
  const BLITZ_DURATION = 120;

  const COLORS = [
    { id: 0, name: '琥珀橙', short: '橙', hex: '#ff7a2f', light: '#ffa25c', dark: '#c74a0c' },
    { id: 1, name: '柠檬黄', short: '黄', hex: '#ffd23f', light: '#ffe685', dark: '#cc9508' },
    { id: 2, name: '星云紫', short: '紫', hex: '#9b5cf6', light: '#c295ff', dark: '#6d2fc4' },
    { id: 3, name: '绯红', short: '红', hex: '#ff3b54', light: '#ff7f90', dark: '#c41630' },
    { id: 4, name: '冰川青', short: '青', hex: '#28cfe6', light: '#7be8f6', dark: '#0b93aa' },
    { id: 5, name: '翡翠绿', short: '绿', hex: '#35d47a', light: '#7ceca9', dark: '#138f4c' }
  ];

  // 高级模式 L1~L6：参考限时 3/5/8/10/15/20 min，线索愈发抽象、验证次数递减
  const TIERS = [
    { level: 1, min: 1,   max: 60,  minutes: 3,  clues: 4, attempts: 3, name: '初探', desc: '线索充分，轻松上手', complexity: 0 },
    { level: 2, min: 61,  max: 140, minutes: 5,  clues: 4, attempts: 2, name: '解构', desc: '验证收紧，需要推演', complexity: 1 },
    { level: 3, min: 141, max: 230, minutes: 8,  clues: 3, attempts: 3, name: '破译', desc: '线索精简，逻辑进阶', complexity: 2 },
    { level: 4, min: 231, max: 330, minutes: 10, clues: 3, attempts: 2, name: '矩阵', desc: '约束更隐蔽', complexity: 3 },
    { level: 5, min: 331, max: 420, minutes: 15, clues: 3, attempts: 2, name: '深潜', desc: '高迷惑线索', complexity: 4 },
    { level: 6, min: 421, max: 500, minutes: 20, clues: 3, attempts: 1, name: '终局', desc: '仅凭线索一击破译', complexity: 5 }
  ];

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashSeed() {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < arguments.length; i++) {
      const str = String(arguments[i]);
      for (let j = 0; j < str.length; j++) {
        h ^= str.charCodeAt(j);
        h = Math.imul(h, 16777619) >>> 0;
      }
      h ^= 0x9e3779b9;
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function pick(rng, arr) {
    return arr[Math.floor(rng() * arr.length)];
  }

  function randomCode(rng, distinct) {
    if (!distinct) {
      return Array.from({ length: COLS }, () => Math.floor(rng() * COLOR_COUNT));
    }
    const pool = [0, 1, 2, 3, 4, 5];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
    }
    return pool.slice(0, COLS);
  }

  function allCodes(distinct) {
    const out = [];
    if (distinct) {
      for (let a = 0; a < 6; a++)
        for (let b = 0; b < 6; b++) {
          if (b === a) continue;
          for (let c = 0; c < 6; c++) {
            if (c === a || c === b) continue;
            for (let d = 0; d < 6; d++) {
              if (d === a || d === b || d === c) continue;
              out.push([a, b, c, d]);
            }
          }
        }
    } else {
      for (let a = 0; a < 6; a++)
        for (let b = 0; b < 6; b++)
          for (let c = 0; c < 6; c++)
            for (let d = 0; d < 6; d++)
              out.push([a, b, c, d]);
    }
    return out;
  }

  const CODES_DISTINCT = allCodes(true);
  const CODES_ANY = allCodes(false);

  /**
   * 初级划线判定：按位独立，与真机一致
   * 绿线 = 颜色与位置均正确；白线 = 颜色存在但位置不对；黑线 = 此颜色不在密码中
   * 为使重复颜色时逻辑严格自洽，初级关卡密码与线索均不重复用色
   */
  function judgeLine(guess, secret) {
    const lines = [];
    let green = 0, white = 0, black = 0;
    for (let i = 0; i < COLS; i++) {
      if (guess[i] === secret[i]) {
        lines.push('green'); green++;
      } else if (secret.indexOf(guess[i]) !== -1) {
        lines.push('white'); white++;
      } else {
        lines.push('black'); black++;
      }
    }
    return { type: 'line', lines, dots: toDots(green, white, black), green, white, black };
  }

  /** 高级圆点判定：Mastermind 频次抵消去重算法 */
  function judgeDot(guess, secret) {
    let green = 0;
    const remainSecret = [0, 0, 0, 0, 0, 0];
    const remainGuess = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < COLS; i++) {
      if (guess[i] === secret[i]) {
        green++;
      } else {
        remainSecret[secret[i]]++;
        remainGuess[guess[i]]++;
      }
    }
    let white = 0;
    for (let c = 0; c < COLOR_COUNT; c++) {
      white += Math.min(remainSecret[c], remainGuess[c]);
    }
    const black = COLS - green - white;
    return { type: 'dot', dots: toDots(green, white, black), lines: null, green, white, black };
  }

  function toDots(green, white, black) {
    const dots = [];
    for (let i = 0; i < green; i++) dots.push('green');
    for (let i = 0; i < white; i++) dots.push('white');
    for (let i = 0; i < black; i++) dots.push('black');
    return dots;
  }

  function judge(guess, secret, mode) {
    return mode === 'basic' ? judgeLine(guess, secret) : judgeDot(guess, secret);
  }

  function getTier(stage) {
    for (let i = 0; i < TIERS.length; i++) {
      if (stage >= TIERS[i].min && stage <= TIERS[i].max) return TIERS[i];
    }
    return TIERS[TIERS.length - 1];
  }

  function getConfig(mode, stage) {
    const st = Math.max(1, Math.floor(Number(stage) || 1));
    if (mode === 'basic') {
      const capped = Math.min(st, BASIC_TOTAL);
      const clues = capped <= 30 ? 3 : 2;
      const attempts = ROWS - clues;
      return {
        mode: 'basic', stage: capped, total: BASIC_TOTAL,
        clues, attempts, rows: ROWS,
        seconds: (clues === 3 ? 4 : 6) * 60,
        distinct: true, tier: null, tierLabel: clues === 3 ? '划线入门' : '划线进阶'
      };
    }
    if (mode === 'blitz') {
      return {
        mode: 'blitz', stage: st, total: Infinity,
        clues: 0, attempts: 4, rows: ROWS,
        seconds: 0, distinct: false, tier: null, tierLabel: '极速挑战'
      };
    }
    const capped = Math.min(st, ADVANCED_TOTAL);
    const tier = getTier(capped);
    return {
      mode: 'advanced', stage: capped, total: ADVANCED_TOTAL,
      clues: tier.clues, attempts: tier.attempts, rows: ROWS,
      seconds: tier.minutes * 60, distinct: false, tier,
      tierLabel: `L${tier.level} · ${tier.name}`
    };
  }

  /** 依据已判定的线索/玩家行，求出所有仍自洽的候选密码 */
  function solve(judgedRows, mode, limit) {
    const distinct = mode === 'basic';
    const pool = distinct ? CODES_DISTINCT : CODES_ANY;
    const judgeFn = distinct ? judgeLine : judgeDot;
    const result = [];
    const max = limit || 2000;
    for (let i = 0; i < pool.length; i++) {
      const candidate = pool[i];
      let ok = true;
      for (let r = 0; r < judgedRows.length; r++) {
        const row = judgedRows[r];
        const fb = judgeFn(row.colors, candidate);
        if (fb.green !== row.feedback.green || fb.white !== row.feedback.white) {
          ok = false; break;
        }
      }
      if (ok) {
        result.push(candidate);
        if (result.length >= max) break;
      }
    }
    return result;
  }

  function countSolutions(judgedRows, mode) {
    return solve(judgedRows, mode, 2000).length;
  }

  /** 线索质量：初级偏直观，高级随等级提升更强调白/黑推理 */
  function clueQuality(fb, mode, complexity) {
    if (fb.green === COLS) return -100; // 绝不直接泄密
    if (fb.green === 0 && fb.white === 0) {
      return mode === 'basic' ? -20 : (complexity >= 3 ? 2 : -5);
    }
    if (mode === 'basic') {
      return fb.green * 3 + fb.white * 2 + fb.black;
    }
    // 高级：高等级偏好低绿高白/黑（迷惑性更强），低等级偏好直观线索
    return fb.green * (5 - complexity) + fb.white * (2 + complexity) + fb.black * (1 + complexity * 0.5);
  }

  /**
   * 生成确定性关卡：线索自洽 + 唯一解（保证纯推理可破译）
   * 使用贪心信息增益挑选线索，兼顾速度与唯一性
   */
  function createPuzzle(mode, stage, salt) {
    const config = getConfig(mode, stage);
    if (mode === 'blitz') {
      const rng = mulberry32(hashSeed('blitz', config.stage, salt || 0));
      return { config, secret: randomCode(rng, false), clues: [], seed: hashSeed('blitz', config.stage, salt || 0) };
    }
    const complexity = config.tier ? config.tier.complexity : Math.min(4, Math.floor((config.stage - 1) / 25));
    const pool = config.distinct ? CODES_DISTINCT : CODES_ANY;
    const judgeFn = config.distinct ? judgeLine : judgeDot;
    let best = null;

    for (let attempt = 0; attempt < 40; attempt++) {
      const seed = hashSeed(mode, config.stage, salt || 0, 'v1', attempt);
      const rng = mulberry32(seed);
      const secret = randomCode(rng, config.distinct);
      const clues = [];
      let candidates = pool.slice();

      for (let k = 0; k < config.clues; k++) {
        // 从当前候选集合中采样若干猜码，选信息增益最大且质量合适的
        let chosen = null;
        let chosenScore = -Infinity;
        let chosenNext = null;
        const samples = 100;
        for (let s = 0; s < samples; s++) {
          const guess = pick(rng, candidates);
          const fb = judgeFn(guess, secret);
          const q = clueQuality(fb, mode, complexity);
          if (q <= -50) continue;
          const next = candidates.filter(c => {
            const t = judgeFn(guess, c);
            return t.green === fb.green && t.white === fb.white;
          });
          if (next.length === 0) continue;
          const gain = candidates.length / next.length;
          // 鼓励尽快收敛到唯一解，同时兼顾线索观感
          const score = Math.log(gain) * 12 + q * 0.35 + rng() * 0.8;
          if (score > chosenScore) {
            chosenScore = score;
            chosen = { colors: guess.slice(), feedback: fb };
            chosenNext = next;
          }
        }
        if (!chosen) break;
        clues.push(chosen);
        candidates = chosenNext;
        if (candidates.length === 1) break;
      }

      // 若提前收敛到唯一解，补足预置线索行数量（保持自洽且非全绿）
      let padTries = 0;
      while (clues.length < config.clues && padTries < 300) {
        padTries++;
        const guess = randomCode(rng, config.distinct);
        const fb = judgeFn(guess, secret);
        if (fb.green === COLS) continue;
        if (clues.some(c => c.colors.every((v, i) => v === guess[i]))) continue;
        if (clueQuality(fb, mode, complexity) < 0) continue;
        clues.push({ colors: guess.slice(), feedback: fb });
      }

      const unique = candidates.length === 1;
      const candidate = { config, secret, clues, seed, unique, remaining: candidates.length };
      if (unique) {
        best = candidate;
        break;
      }
      if (!best || candidate.remaining < best.remaining) best = candidate;
    }
    return best;
  }

  /** 胜利星级：根据剩余验证次数与用时计算 */
  function computeStars(config, attemptsLeft, secondsUsed) {
    const ratio = attemptsLeft / config.attempts;
    let stars = 1;
    if (ratio >= 0.5) stars = 2;
    if (ratio >= 0.5 && secondsUsed <= config.seconds * 0.55) stars = 3;
    if (config.mode === 'blitz') stars = attemptsLeft >= 3 ? 3 : attemptsLeft >= 2 ? 2 : 1;
    return stars;
  }

  return {
    COLS, ROWS, COLOR_COUNT, COLORS, TIERS,
    BASIC_TOTAL, ADVANCED_TOTAL, BLITZ_DURATION,
    mulberry32, hashSeed, randomCode, allCodes,
    judgeLine, judgeDot, judge, toDots,
    getTier, getConfig, solve, countSolutions, createPuzzle, computeStars
  };
});
