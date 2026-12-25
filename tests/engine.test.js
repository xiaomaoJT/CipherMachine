const assert = require('node:assert/strict');
const E = require('../js/engine.js');

// 1. 重复颜色去重计数（Mastermind 经典案例）
assert.deepEqual(
  (() => { const f = E.judgeDot([0, 0, 1, 2], [0, 1, 0, 0]); return [f.green, f.white, f.black]; })(),
  [1, 2, 1], '去重计数：1绿2白1黑'
);
assert.deepEqual(
  (() => { const f = E.judgeDot([0, 0, 0, 0], [1, 1, 1, 1]); return [f.green, f.white, f.black]; })(),
  [0, 0, 4]
);
assert.deepEqual(
  (() => { const f = E.judgeDot([0, 1, 2, 3], [0, 1, 2, 3]); return [f.green, f.white, f.black]; })(),
  [4, 0, 0]
);
assert.deepEqual(
  (() => { const f = E.judgeDot([0, 1, 2, 0], [1, 0, 3, 4]); return [f.green, f.white, f.black]; })(),
  [0, 2, 2]
);

// 2. 初级划线按位独立判定
{
  const f = E.judgeLine([0, 1, 2, 3], [0, 2, 1, 4]);
  assert.deepEqual(f.lines, ['green', 'white', 'white', 'black']);
  assert.deepEqual([f.green, f.white, f.black], [1, 2, 1]);
}

// 3. 判定函数与求解器互洽
for (const mode of ['basic', 'advanced']) {
  const secret = mode === 'basic' ? [0, 1, 2, 3] : [2, 2, 0, 5];
  const guess = mode === 'basic' ? [1, 0, 2, 4] : [2, 0, 2, 1];
  const fb = E.judge(guess, secret, mode);
  const sols = E.solve([{ colors: guess, feedback: fb }], mode);
  assert.ok(sols.some(s => s.every((v, i) => v === secret[i])), `${mode} 求解器包含真实密码`);
}

// 4. 全关卡生成：自洽 + 唯一解 + 行数约束
let generated = 0;
let nonUnique = 0;
const t0 = Date.now();
for (const mode of ['basic', 'advanced']) {
  const total = mode === 'basic' ? E.BASIC_TOTAL : E.ADVANCED_TOTAL;
  for (let stage = 1; stage <= total; stage++) {
    const p = E.createPuzzle(mode, stage);
    assert.ok(p.secret && p.secret.length === 4, '密码长度正确');
    assert.equal(p.clues.length, p.config.clues, '线索行数与配置一致');
    assert.ok(p.clues.length + p.config.attempts <= E.ROWS, '总行数不超过 7');
    for (const clue of p.clues) {
      const fb = E.judge(clue.colors, p.secret, mode);
      assert.equal(fb.green, clue.feedback.green, '线索绿点自洽');
      assert.equal(fb.white, clue.feedback.white, '线索白点自洽');
      assert.equal(fb.dots.length, 4, '圆点始终为 4 个');
      assert.equal(fb.lines ? fb.lines.length : 4, 4, '划线始终为 4 条');
    }
    const sols = E.solve(p.clues, mode);
    assert.ok(sols.some(s => s.every((v, i) => v === p.secret[i])), '线索组包含真实密码');
    if (sols.length !== 1) nonUnique++;
    generated++;
  }
}
console.log(`已生成并校验 ${generated} 关，耗时 ${Date.now() - t0}ms，非唯一解 ${nonUnique} 关`);
assert.equal(nonUnique, 0, '所有关卡线索应唯一确定密码');

// 5. 难度配置校验
assert.deepEqual(E.TIERS.map(t => t.minutes), [3, 5, 8, 10, 15, 20]);
assert.equal(E.getConfig('basic', 100).stage, 100);
assert.equal(E.getConfig('advanced', 999).stage, 500);

console.log('✓ 引擎全部测试通过');
