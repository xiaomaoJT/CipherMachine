/**
 * CipherMachine · 应用控制器
 * 状态管理、渲染、交互、道具、音效、存档
 */
(function () {
  'use strict';

  const E = window.CipherEngine;
  const A = window.CipherAudio;
  const STORE_KEY = 'ciphermachine.save.v1';
  const INFO_SEEN_KEY = 'ciphermachine.info.seen.v1';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const pad = (n, len) => String(Math.max(0, Math.floor(n))).padStart(len || 2, '0');
  const fmtTime = (s) => `${pad(Math.floor(Math.max(0, s) / 60))}:${pad(Math.max(0, s) % 60)}`;
  const SEG_MAP = {
    0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc',
    5: 'afgcd', 6: 'afgecd', 7: 'abc', 8: 'abcdefg', 9: 'abfgcd'
  };

  const defaultSave = () => ({
    sound: true,
    mode: 'basic',
    stage: { basic: 1, advanced: 1 },
    cleared: { basic: [], advanced: [] },
    solved: 0,
    streak: 0,
    bestStreak: 0,
    totalScore: 0,
    blitzBest: 0,
    active: null
  });

  let save = loadSave();
  let state = null;
  let timerHandle = null;
  let toastHandle = null;
  let blinkWarn = false;
  let resetArmed = false;

  function loadSave() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return defaultSave();
      const parsed = JSON.parse(raw);
      return Object.assign(defaultSave(), parsed, {
        stage: Object.assign({ basic: 1, advanced: 1 }, parsed.stage || {}),
        cleared: {
          basic: (parsed.cleared && parsed.cleared.basic) || [],
          advanced: (parsed.cleared && parsed.cleared.advanced) || []
        }
      });
    } catch (e) {
      return defaultSave();
    }
  }

  function persist() {
    try {
      save.active = state && state.mode !== 'blitz' && state.status === 'playing'
        ? {
            mode: state.mode, stage: state.stage, secret: state.secret,
            clues: state.clues, rows: state.rows, activeRow: state.activeRow,
            attemptsLeft: state.attemptsLeft, secondsLeft: state.secondsLeft,
            tools: state.tools, selectedColor: state.selectedColor,
            startedAt: state.startedAt
          }
        : null;
      localStorage.setItem(STORE_KEY, JSON.stringify(save));
    } catch (e) { /* 隐私模式下忽略 */ }
  }

  function initSegments() {
    $$('.digit').forEach(d => {
      d.innerHTML = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
        .map(s => `<i class="seg ${s}" data-seg="${s}"></i>`)
        .join('');
      d.querySelectorAll('.seg').forEach(el => {
        const horizontal = ['a', 'g', 'd'].includes(el.dataset.seg);
        el.classList.toggle('h', horizontal);
        el.classList.toggle('v', !horizontal);
      });
    });
  }

  function setSegment(num) {
    const digits = pad(num, 3).slice(-3).split('');
    $$('.digit').forEach((d, idx) => {
      const on = SEG_MAP[Number(digits[idx])] || '';
      d.querySelectorAll('.seg').forEach(el => {
        el.classList.toggle('is-on', on.includes(el.dataset.seg));
      });
    });
  }

  function emptyRow(locked, isClue) {
    return {
      colors: [null, null, null, null],
      feedback: null,
      locked: !!locked,
      isClue: !!isClue,
      pinned: [false, false, false, false]
    };
  }

  function startPuzzle(mode, stage, opts) {
    const options = opts || {};
    const puzzle = E.createPuzzle(mode, stage, options.salt || 0);
    const config = puzzle.config;
    const rows = [];
    for (let i = 0; i < puzzle.clues.length; i++) {
      const row = emptyRow(true, true);
      row.colors = puzzle.clues[i].colors.slice();
      row.feedback = puzzle.clues[i].feedback;
      rows.push(row);
    }
    while (rows.length < config.rows) rows.push(emptyRow(false, false));

    state = {
      mode, stage: config.stage, config, secret: puzzle.secret, clues: puzzle.clues,
      rows, activeRow: config.clues, attemptsLeft: config.attempts,
      secondsLeft: options.secondsLeft != null
        ? options.secondsLeft
        : (mode === 'blitz' ? E.BLITZ_DURATION : config.seconds),
      status: 'playing', selectedColor: 0, selectedCell: null,
      tools: { xray: 2, deduce: 2 }, deduceShown: false,
      startedAt: Date.now(),
      blitz: options.blitzState
        ? Object.assign({}, options.blitzState)
        : { score: 0, combo: 0, solved: 0, bestCombo: 0 }
    };
    if (mode !== 'blitz') save.stage[mode] = config.stage;
    buildBoard();
    syncAll();
    persist();
    startTimer();
  }

  function restorePuzzle(a) {
    const puzzle = E.createPuzzle(a.mode, a.stage, 0);
    const valid = a.secret && a.secret.length === 4 &&
      a.clues && a.clues.every(c => {
        const f = E.judge(c.colors, a.secret, a.mode);
        return f.green === c.feedback.green && f.white === c.feedback.white;
      });
    if (!valid || a.rows.length !== puzzle.config.rows) {
      startPuzzle(a.mode, a.stage);
      return;
    }
    state = {
      mode: a.mode, stage: a.stage, config: puzzle.config, secret: a.secret,
      clues: a.clues, rows: a.rows, activeRow: a.activeRow,
      attemptsLeft: a.attemptsLeft, secondsLeft: a.secondsLeft,
      status: 'playing', selectedColor: a.selectedColor || 0, selectedCell: null,
      tools: a.tools || { xray: 2, deduce: 2 }, deduceShown: false,
      startedAt: a.startedAt || Date.now(),
      blitz: { score: 0, combo: 0, solved: 0, bestCombo: 0 }
    };
    buildBoard();
    syncAll();
    startTimer();
  }

  /* ---------- 棋盘 DOM ---------- */
  function buildBoard() {
    const board = $('#board');
    board.className = 'board board--' + (state.mode === 'basic' ? 'line' : 'dot');
    board.innerHTML = state.rows.map((row, r) => {
      const cells = row.colors.map((_, c) => `
        <div class="cell-wrap">
          <button class="cell" data-row="${r}" data-col="${c}" aria-label="第${r + 1}行第${c + 1}格"></button>
          <span class="line-ind" data-line="${r}-${c}"></span>
        </div>`).join('');
      const rail = state.mode === 'basic'
        ? `<div class="bar-grid">${[0, 1, 2, 3].map(i => `<i class="bar-pip" data-bar="${r}-${i}"></i>`).join('')}</div>`
        : `<div class="dot-grid">${[0, 1, 2, 3].map(i => `<i class="dot" data-dot="${r}-${i}"></i>`).join('')}</div>`;
      return `<div class="board-row" data-row="${r}">${cells}<div class="row-rail">${rail}</div></div>`;
    }).join('');
  }

  function syncBoard() {
    const board = $('#board');
    state.rows.forEach((row, r) => {
      row.colors.forEach((color, c) => {
        const cell = board.querySelector(`.cell[data-row="${r}"][data-col="${c}"]`);
        const tile = cell.querySelector('.tile');
        if (color == null) {
          if (tile) tile.remove();
        } else {
          const col = E.COLORS[color];
          if (!tile) {
            const span = document.createElement('span');
            span.className = 'tile';
            span.dataset.color = String(color);
            cell.appendChild(span);
          } else if (Number(tile.dataset.color) !== color) {
            tile.dataset.color = String(color);
            tile.style.animation = 'none';
            void tile.offsetWidth;
            tile.style.animation = '';
          }
          const el = cell.querySelector('.tile');
          el.style.setProperty('--tile-color', col.hex);
          el.style.setProperty('--tile-light', col.light);
          el.style.setProperty('--tile-dark', col.dark);
          el.style.setProperty('--tile-glow', col.hex + '55');
        }
        cell.disabled = row.locked || row.pinned[c];
        cell.classList.toggle('is-clue', row.isClue);
        cell.classList.toggle('is-locked', row.locked);
        cell.classList.toggle('is-pinned', row.pinned[c]);
        const selected = state.selectedCell && state.selectedCell.row === r && state.selectedCell.col === c;
        cell.classList.toggle('is-selected', !!selected);

        const line = board.querySelector(`[data-line="${r}-${c}"]`);
        line.className = 'line-ind';
        if (row.feedback && row.feedback.lines) {
          line.classList.add('is-judged', row.feedback.lines[c]);
          line.style.setProperty('--d', c);
        }
      });
      if (row.feedback) {
        if (state.mode === 'basic') {
          const flat = [];
          ['green', 'white', 'black'].forEach(k => { for (let i = 0; i < row.feedback[k]; i++) flat.push(k); });
          for (let i = 0; i < 4; i++) {
            const el = board.querySelector(`[data-bar="${r}-${i}"]`);
            el.className = 'bar-pip';
            if (flat[i]) { el.classList.add('is-judged', flat[i]); el.style.setProperty('--d', i); }
          }
        } else {
          for (let i = 0; i < 4; i++) {
            const el = board.querySelector(`[data-dot="${r}-${i}"]`);
            el.className = 'dot';
            if (row.feedback.dots[i]) { el.classList.add('is-judged', row.feedback.dots[i]); el.style.setProperty('--d', i); }
          }
        }
      }
    });
  }

  function syncLeds() {
    const strip = $('#ledStrip');
    if (!strip.children.length) {
      strip.innerHTML = E.COLORS.map((c, i) => `
        <button class="led" data-color="${i}" data-key="${i + 1}" style="--led:${c.hex};--led-l:${c.light};--led-d:${c.dark}"
          title="${c.name}（按 ${i + 1}）" aria-label="选择${c.name}"></button>
      `).join('');
    }
    strip.querySelectorAll('.led').forEach(el => {
      el.classList.toggle('is-active', Number(el.dataset.color) === state.selectedColor);
    });
    $('#brushLabel').textContent = `当前色：${E.COLORS[state.selectedColor].name}`;
  }

  function syncAll() {
    syncBoard(); syncLeds(); syncHud(); syncChrome();
  }

  function syncHud() {
    const s = state;
    const isBlitz = s.mode === 'blitz';
    const urgent = s.secondsLeft <= 30 && s.status === 'playing';
    const timeText = fmtTime(s.secondsLeft);

    setSegment(s.attemptsLeft);
    $('#segDisplay').classList.toggle('is-urgent', urgent);
    $('#consoleTimer').textContent = timeText;
    $('#consoleSub').textContent = isBlitz ? `本关剩余 ${s.attemptsLeft} 次` : `剩余验证 ${s.attemptsLeft} 次`;
    $('#hudTimer').textContent = timeText;
    $('#hudTimerFull').textContent = timeText;
    $('#hudTimer').classList.toggle('is-urgent', urgent);
    $('#hudTimerFull').classList.toggle('is-urgent', urgent);
    $('#hudAttempts').textContent = isBlitz ? `${s.blitz.combo} 连破` : String(s.attemptsLeft);
    $('#hudScore').textContent = isBlitz ? `${s.blitz.score} 分` : `${save.totalScore} 分`;
    $('#hudScoreFull').textContent = isBlitz ? String(s.blitz.score) : String(save.totalScore);
    $('#hudCandidates').textContent = s.deduceShown ? s.deduceCount : '—';

    const activeRow = s.rows[s.activeRow];
    const ready = s.status === 'playing' && activeRow && activeRow.colors.every(v => v != null);
    $('#knobBtn').classList.toggle('is-ready', !!ready);

    const combo = $('#comboLine');
    combo.hidden = !(isBlitz && s.blitz.combo > 1);
    $('#comboVal').textContent = s.blitz.combo;
    $('#comboBonus').textContent = `+${(s.blitz.combo - 1) * 30} 奖励`;

    $('#xrayCount').textContent = s.tools.xray;
    $('#deduceCount').textContent = s.tools.deduce;
    $('#xrayBtn').disabled = s.tools.xray <= 0 || s.status !== 'playing';
    $('#deduceBtn').disabled = s.tools.deduce <= 0 || s.status !== 'playing';

    $('#recSolved').textContent = save.solved;
    $('#recStreak').textContent = save.streak;
    $('#recBestStreak').textContent = save.bestStreak;
    $('#recBlitz').textContent = save.blitzBest;
    $('#soundState').textContent = save.sound ? '开启' : '静音';
    A.setEnabled(save.sound);
  }

  function syncChrome() {
    const s = state;
    const rocker = $('#modeRocker');
    rocker.classList.toggle('is-basic', s.mode === 'basic');
    rocker.classList.toggle('is-advanced', s.mode === 'advanced');
    rocker.classList.toggle('is-blitz', s.mode === 'blitz');
    rocker.querySelectorAll('.rocker-opt').forEach(opt => opt.classList.toggle('is-active', opt.dataset.mode === s.mode));
    const stageStr = s.mode === 'blitz' ? '∞' : pad(s.stage, 3);
    const totalStr = s.mode === 'blitz' ? '限时挑战' : `/ ${s.config.total}`;
    $('#stageNum').textContent = stageStr;
    $('#stageNum2').textContent = stageStr;
    $('#stageTotal').textContent = totalStr;
    $('#stageTotal2').textContent = totalStr;
    $('#stageTierChip').textContent = s.config.tierLabel;
    $('#stageTierChip2').textContent = s.config.tierLabel;
    $('#deviceHeadStatus').textContent = s.mode === 'blitz' ? 'BLITZ · ∞' : `${s.mode === 'basic' ? 'LINE' : 'DOT'} · ${pad(s.stage, 3)}`;

    const prevDisabled = s.mode === 'blitz' || s.stage <= 1;
    const nextDisabled = s.mode === 'blitz' || s.stage >= s.config.total;
    $('#prevStage').disabled = prevDisabled;
    $('#nextStage').disabled = nextDisabled;
    $('#prevStageBtn').disabled = prevDisabled;
    $('#nextStageBtn').disabled = nextDisabled;
    $('#jumpStage').disabled = s.mode === 'blitz';

    const cleared = save.cleared[s.mode] || [];
    const total = s.config.total;
    $('#progressText').textContent = s.mode === 'blitz' ? `${s.blitz.solved} 组破译` : `${cleared.length} / ${total}`;
    $('#progressFill').style.width = s.mode === 'blitz'
      ? `${Math.min(100, s.blitz.solved * 12)}%`
      : `${Math.min(100, (cleared.length / total) * 100)}%`;

    const tierSection = $('#tierSection');
    tierSection.hidden = s.mode !== 'advanced';
    if (s.mode === 'advanced') {
      const rail = $('#tierRail');
      if (!rail.children.length) {
        rail.innerHTML = E.TIERS.map(t => `<button class="tier-btn" data-tier="${t.level}" title="${t.name} · ${t.minutes}分钟">L${t.level}</button>`).join('');
      }
      const tier = E.getTier(s.stage);
      rail.querySelectorAll('.tier-btn').forEach(b => b.classList.toggle('is-active', Number(b.dataset.tier) === tier.level));
      $('#tierNote').innerHTML = `<b>L${tier.level} ${tier.name}</b> · 限时 ${tier.minutes} 分钟 · 预置 ${tier.clues} 行线索 · ${tier.attempts} 次验证<br>${tier.desc}`;
    }

    $('#legendBody').innerHTML = s.mode === 'basic'
      ? `<div class="legend-row"><span class="legend-swatch green"></span><span><b>绿线</b> 颜色 ✓ 位置 ✓</span></div>
         <div class="legend-row"><span class="legend-swatch white"></span><span><b>白线</b> 颜色 ✓ 位置 ✗（需换位）</span></div>
         <div class="legend-row"><span class="legend-swatch black"></span><span><b>黑线</b> 颜色 ✗（需排除）</span></div>`
      : `<div class="legend-row"><span class="legend-dot green"></span><span><b>绿点</b> 颜色 ✓ 位置 ✓ 的数量</span></div>
         <div class="legend-row"><span class="legend-dot white"></span><span><b>白点</b> 颜色 ✓ 位置 ✗ 的数量</span></div>
         <div class="legend-row"><span class="legend-dot black"></span><span><b>黑点</b> 颜色 ✗ 的数量</span></div>`;
  }

  /* ---------- 交互核心 ---------- */
  function paintCell(row, col, color) {
    const r = state.rows[row];
    if (!r || r.locked || row !== state.activeRow || r.pinned[col]) return false;
    r.colors[col] = color;
    state.selectedCell = { row, col };
    A.place(color == null ? 0 : color);
    syncBoard();
    syncHud();
    persist();
    return true;
  }

  function focusNextEmpty(fromCol = -1) {
    const r = state.rows[state.activeRow];
    if (!r || r.locked) return;
    // 从当前格右侧起循环查找本行第一个可填空格，便于连续选色填色
    for (let step = 1; step <= 4; step++) {
      const col = (fromCol + step) % 4;
      if (r.colors[col] == null && !r.pinned[col]) {
        state.selectedCell = { row: state.activeRow, col };
        return;
      }
    }
  }

  function handleCellClick(btn) {
    if (state.status !== 'playing') return;
    const row = Number(btn.dataset.row);
    const col = Number(btn.dataset.col);
    if (row !== state.activeRow) {
      if (!state.rows[row].isClue) toast('请先完成当前行验证');
      return;
    }
    const r = state.rows[row];
    if (r.locked || r.pinned[col]) return;
    const cur = r.colors[col];
    const isSelected = state.selectedCell && state.selectedCell.row === row && state.selectedCell.col === col;
    if (cur == null) {
      paintCell(row, col, state.selectedColor);
    } else if (isSelected) {
      // 再次点已选中的方块：循环换色，同步当前画笔，保留单手快捷操作
      const next = (cur + 1) % E.COLOR_COUNT;
      state.selectedColor = next;
      paintCell(row, col, next);
      syncLeds();
    } else {
      // 首次点已填方块：仅选中，随后可点下方色键直接替换该格颜色
      state.selectedCell = { row, col };
      A.select();
      syncBoard();
      persist();
    }
  }

  function clearSingleCell(btn) {
    if (state.status !== 'playing') return;
    const row = Number(btn.dataset.row);
    const col = Number(btn.dataset.col);
    if (row !== state.activeRow || state.rows[row].pinned[col]) return;
    if (state.rows[row].colors[col] != null) {
      paintCell(row, col, null);
      A.clear();
    }
  }

  function shakeBoard() {
    const b = $('#board');
    b.classList.remove('is-shaking');
    void b.offsetWidth;
    b.classList.add('is-shaking');
  }

  function submitRow() {
    if (state.status !== 'playing') return;
    const row = state.rows[state.activeRow];
    if (!row || row.colors.some(v => v == null)) {
      shakeBoard();
      A.error();
      toast('请先填满 4 个色块，再旋转橙色旋钮提交');
      return;
    }
    A.knob();
    const knob = $('#knobBtn');
    knob.classList.add('is-pressing');
    setTimeout(() => knob.classList.remove('is-pressing'), 220);

    const fb = E.judge(row.colors, state.secret, state.mode);
    row.feedback = fb;
    row.locked = true;
    A.reveal(fb.green, fb.white);
    syncBoard();

    if (fb.green === 4) { onWin(); return; }
    state.attemptsLeft--;
    state.selectedCell = null;
    if (state.attemptsLeft <= 0) { onLose('验证次数已用尽'); return; }
    state.activeRow++;
    if (state.deduceShown) state.deduceCount = E.countSolutions(judgedRows(), state.mode);
    syncAll();
    persist();
  }

  function judgedRows() {
    return state.rows.filter(r => r.feedback).map(r => ({ colors: r.colors, feedback: r.feedback }));
  }

  function onWin() {
    const used = Math.floor((Date.now() - state.startedAt) / 1000);
    const stars = E.computeStars(state.config, state.attemptsLeft, used);
    const bonus = state.attemptsLeft * 40 + Math.max(0, Math.floor((state.config.seconds - used) / 10));
    let points = 100 + bonus;
    save.streak += 1;
    save.bestStreak = Math.max(save.bestStreak, save.streak);
    save.solved += 1;
    if (state.mode !== 'blitz') {
      points += state.config.tier ? state.config.tier.level * 25 : Math.floor(state.stage / 20) * 10;
      save.totalScore += points;
      const cleared = save.cleared[state.mode];
      if (!cleared.includes(state.stage)) cleared.push(state.stage);
      state.status = 'win';
      $('#board').classList.add('is-won');
      A.win();
      pauseTimer();
      syncAll();
      persist();
      setTimeout(() => showResultModal(true, { stars, used, points }), 520);
    } else {
      state.blitz.combo += 1;
      state.blitz.solved += 1;
      state.blitz.bestCombo = Math.max(state.blitz.bestCombo, state.blitz.combo);
      const comboBonus = (state.blitz.combo - 1) * 30;
      points = 120 + comboBonus + state.attemptsLeft * 20;
      state.blitz.score += points;
      save.totalScore += points;
      A.win();
      toast(`破译成功 +${points} · 奖励 +8 秒${state.blitz.combo > 1 ? ` · 连破 ×${state.blitz.combo}` : ''}`);
      state.secondsLeft = Math.min(E.BLITZ_DURATION, state.secondsLeft + 8);
      syncAll();
      persist();
      setTimeout(() => {
        if (state && state.mode === 'blitz' && state.status === 'playing') {
          startPuzzle('blitz', state.blitz.solved + 1, {
            salt: Date.now(), blitzState: state.blitz, secondsLeft: state.secondsLeft
          });
        }
      }, 620);
    }
  }

  function onLose(reason) {
    state.status = 'lose';
    save.streak = 0;
    A.lose();
    pauseTimer();
    if (state.mode === 'blitz') {
      save.blitzBest = Math.max(save.blitzBest, state.blitz.score);
      syncAll();
      persist();
      setTimeout(() => {
        if (state && state.mode === 'blitz' && state.status === 'lose') {
          startPuzzle('blitz', state.blitz.solved + 1, {
            salt: Date.now(), blitzState: state.blitz, secondsLeft: state.secondsLeft
          });
        }
      }, 900);
      return;
    }
    syncAll();
    persist();
    setTimeout(() => showResultModal(false, { reason }), 420);
  }

  function clearRow() {
    if (state.status !== 'playing') return;
    const r = state.rows[state.activeRow];
    if (!r) return;
    let changed = false;
    for (let c = 0; c < 4; c++) {
      if (!r.pinned[c] && r.colors[c] != null) { r.colors[c] = null; changed = true; }
    }
    if (changed) { A.clear(); syncBoard(); syncHud(); persist(); }
    else toast('当前行已是空的');
  }

  function useXray() {
    if (state.status !== 'playing' || state.tools.xray <= 0) return;
    const r = state.rows[state.activeRow];
    const candidates = [];
    for (let c = 0; c < 4; c++) if (!r.pinned[c]) candidates.push(c);
    if (!candidates.length) return;
    const col = candidates[Math.floor(Math.random() * candidates.length)];
    r.colors[col] = state.secret[col];
    r.pinned[col] = true;
    state.tools.xray--;
    state.selectedColor = state.secret[col];
    A.tool();
    flashButton($('#xrayBtn'));
    toast(`透视成功：第 ${col + 1} 位为「${E.COLORS[state.secret[col]].name}」，已锁定`);
    syncAll();
    persist();
  }

  function useDeduce() {
    if (state.status !== 'playing' || state.tools.deduce <= 0) return;
    const sols = E.countSolutions(judgedRows(), state.mode);
    state.deduceCount = sols;
    state.deduceShown = true;
    state.tools.deduce--;
    A.tool();
    flashButton($('#deduceBtn'));
    toast(sols === 1 ? '逻辑推演：候选已唯一收敛，答案呼之欲出！' : `逻辑推演：当前仍有 ${sols} 组密码符合全部线索`);
    syncAll();
    persist();
  }

  function flashButton(el) {
    el.classList.add('is-flash');
    setTimeout(() => el.classList.remove('is-flash'), 450);
  }

  /* ---------- 计时器 ---------- */
  function startTimer() {
    clearInterval(timerHandle);
    timerHandle = setInterval(() => {
      if (!state || state.status !== 'playing' || state.paused) return;
      state.secondsLeft--;
      if (state.secondsLeft <= 10 && state.secondsLeft > 0) {
        blinkWarn = !blinkWarn;
        if (blinkWarn) A.tick();
      }
      if (state.secondsLeft <= 0) {
        if (state.mode === 'blitz') {
          state.secondsLeft = 0;
          save.blitzBest = Math.max(save.blitzBest, state.blitz.score);
          state.status = 'lose';
          pauseTimer();
          syncAll();
          persist();
          showBlitzEndModal();
          return;
        }
        onLose('倒计时归零');
        return;
      }
      syncHud();
      if (state.mode !== 'blitz' && state.secondsLeft % 5 === 0) persist();
    }, 1000);
  }

  function pauseTimer() { if (state) state.paused = true; }
  function resumeTimer() { if (state) state.paused = false; }

  /* ---------- 弹窗与控制台 ---------- */
  function openModal(eyebrow, title, bodyHtml, actionsHtml) {
    closeSettings();
    $('#modalEyebrow').textContent = eyebrow;
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = bodyHtml;
    $('#modalActions').innerHTML = actionsHtml;
    $('#modal').hidden = false;
    pauseTimer();
  }
  function closeModal() {
    $('#modal').hidden = true;
    resumeTimer();
  }

  function openInfo() {
    $('#infoModal').hidden = false;
    pauseTimer();
  }
  function closeInfo() {
    $('#infoModal').hidden = true;
    try { localStorage.setItem(INFO_SEEN_KEY, '1'); } catch (e) {}
    resumeTimer();
  }

  function openSettings(tab) {
    $('#settingsPanel').hidden = false;
    setSettingsTab(tab || 'stage');
    pauseTimer();
    syncChrome();
    syncHud();
  }
  function closeSettings() {
    $('#settingsPanel').hidden = true;
    resetArmed = false;
    $('#resetSaveBtn').textContent = '清空全部进度';
    resumeTimer();
  }
  function setSettingsTab(tab) {
    $$('#settingsTabs button').forEach(b => b.classList.toggle('is-active', b.dataset.tab === tab));
    $$('.settings-pane').forEach(p => { p.hidden = p.dataset.pane !== tab; });
  }

  function codeHtml(code) {
    return `<div class="answer-code">${code.map(c => {
      const col = E.COLORS[c];
      return `<span class="answer-chip" style="--tile-color:${col.hex};--tile-light:${col.light};--tile-dark:${col.dark}"></span>`;
    }).join('')}</div>`;
  }

  function showResultModal(win, info) {
    const s = state;
    const nextAvailable = s.stage < s.config.total;
    const body = `
      ${win ? `<div class="result-stars">${'★'.repeat(info.stars)}${'☆'.repeat(3 - info.stars)}</div>` : ''}
      <p>${win ? '密码已成功破译，逻辑链路完全吻合。' : `<strong>${info.reason}</strong>，本次破译失败。`}</p>
      <div class="mini-label" style="margin-top:14px">本关正确密码</div>
      ${codeHtml(s.secret)}
      <div class="result-grid">
        <div class="result-cell"><span>用时</span><b>${fmtTime(info.used != null ? info.used : (Date.now() - s.startedAt) / 1000)}</b></div>
        <div class="result-cell"><span>剩余验证</span><b>${s.attemptsLeft} 次</b></div>
        <div class="result-cell"><span>本关得分</span><b>${win ? '+' + info.points : '0'}</b></div>
        <div class="result-cell"><span>当前连胜</span><b>${save.streak}</b></div>
      </div>`;
    const actions = `
      ${win && nextAvailable ? '<button class="btn-primary" data-act="next">下一关 →</button>' : ''}
      <button class="${win && nextAvailable ? 'btn-secondary' : 'btn-primary'}" data-act="replay">重玩本关</button>
      <button class="btn-secondary" data-act="close">留在本页</button>`;
    openModal(win ? 'DECODE COMPLETE' : 'DECODE FAILED', win ? '破译成功' : '破译失败', body, actions);
  }

  function showBlitzEndModal() {
    const b = state.blitz;
    const body = `
      <p>时间到！本次极速挑战共破译 <strong>${b.solved}</strong> 组密码。</p>
      <div class="result-grid">
        <div class="result-cell"><span>本局积分</span><b>${b.score}</b></div>
        <div class="result-cell"><span>历史最高</span><b>${save.blitzBest}</b></div>
        <div class="result-cell"><span>最高连破</span><b>${b.bestCombo}</b></div>
        <div class="result-cell"><span>累计破译</span><b>${save.solved}</b></div>
      </div>`;
    openModal('BLITZ FINISHED', '挑战结束', body,
      '<button class="btn-primary" data-act="blitz-again">再来一局</button><button class="btn-secondary" data-act="back-basic">返回闯关</button>');
  }

  function showJumpModal() {
    const max = state.config.total;
    const body = `
      <p>输入 ${state.mode === 'basic' ? '初级（1–100）' : '高级（1–500）'} 关卡编号直接跳转。</p>
      <input class="jump-input" id="jumpInput" type="number" min="1" max="${max}" value="${state.stage}" inputmode="numeric" />`;
    openModal('STAGE SELECT', '选择关卡', body,
      '<button class="btn-secondary" data-act="close">取消</button><button class="btn-primary" data-act="jump-confirm">前往</button>');
    setTimeout(() => { const inp = $('#jumpInput'); if (inp) { inp.focus(); inp.select(); } }, 60);
  }

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('is-show');
    clearTimeout(toastHandle);
    toastHandle = setTimeout(() => el.classList.remove('is-show'), 2500);
  }

  function goStage(stage) {
    if (state.mode === 'blitz') return;
    const clamped = Math.min(state.config.total, Math.max(1, stage));
    if (clamped === state.stage && state.status === 'playing') return;
    A.select();
    startPuzzle(state.mode, clamped);
  }

  /* ---------- 沉浸全屏：只呈现完整机器 ---------- */
  const PEG_EXTRA = 22; // 顶部红绿天线柱相对 .device 的溢出高度
  function readSafeArea() {
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;'
      + 'padding-top:env(safe-area-inset-top);padding-right:env(safe-area-inset-right);'
      + 'padding-bottom:env(safe-area-inset-bottom);padding-left:env(safe-area-inset-left);';
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe);
    const out = {
      top: parseFloat(cs.paddingTop) || 0,
      right: parseFloat(cs.paddingRight) || 0,
      bottom: parseFloat(cs.paddingBottom) || 0,
      left: parseFloat(cs.paddingLeft) || 0
    };
    probe.remove();
    return out;
  }
  function applyFullscreenScale() {
    if (!document.body.classList.contains('is-fullscreen-ui')) return;
    const device = $('#device');
    const w = device.offsetWidth;
    const h = device.offsetHeight;
    if (!w || !h) return;
    const safe = readSafeArea();
    const availW = Math.max(240, window.innerWidth - safe.left - safe.right);
    const availH = Math.max(320, window.innerHeight - safe.top - safe.bottom);
    // 窄屏优先宽度撑满，同时保证含天线柱的高度不超出安全区
    const scale = Math.min(availW / w, availH / (h + PEG_EXTRA));
    device.style.setProperty('--fs-scale', String(scale));
    device.style.setProperty('--fs-shift-x', ((safe.left - safe.right) / 2) + 'px');
    device.style.setProperty('--fs-shift-y', ((safe.top - safe.bottom) / 2 + PEG_EXTRA * scale / 2) + 'px');
  }
  function setThemeColor(color) {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', color);
  }
  async function enterFullscreen() {
    A.select();
    document.body.classList.add('is-fullscreen-ui');
    document.documentElement.classList.add('is-fullscreen-ui');
    setThemeColor('#0b241b');
    applyFullscreenScale();
    requestAnimationFrame(() => requestAnimationFrame(applyFullscreenScale));
    setTimeout(applyFullscreenScale, 80);
    try {
      if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
    } catch (err) {
      // 浏览器拒绝原生全屏时，沉浸 UI 依然生效
    }
  }
  function exitFullscreen() {
    document.body.classList.remove('is-fullscreen-ui');
    document.documentElement.classList.remove('is-fullscreen-ui');
    setThemeColor('#0b201a');
    $('#device').style.removeProperty('--fs-scale');
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }

  /* ---------- 事件绑定 ---------- */
  function bindEvents() {
    // 阻止移动端双击缩放 / 双击选中，保证连续点色块的手感
    document.addEventListener('dblclick', e => e.preventDefault(), { passive: false });
    const switchMode = mode => {
      if (mode === state.mode) return;
      A.select();
      startPuzzle(mode, mode === 'blitz' ? 1 : save.stage[mode]);
    };
    const MODE_ORDER = ['basic', 'advanced', 'blitz'];
    $('#modeRocker').addEventListener('click', e => {
      const opt = e.target.closest('.rocker-opt');
      if (opt) switchMode(opt.dataset.mode);
      else switchMode(MODE_ORDER[(MODE_ORDER.indexOf(state.mode) + 1) % MODE_ORDER.length]);
    });
    $('#fullscreenBtn').addEventListener('click', enterFullscreen);
    $('#fsExitBtn').addEventListener('click', exitFullscreen);
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement) {
        if (document.body.classList.contains('is-fullscreen-ui')) exitFullscreen();
      } else {
        applyFullscreenScale();
      }
    });
    window.addEventListener('resize', applyFullscreenScale);
    window.addEventListener('orientationchange', () => setTimeout(applyFullscreenScale, 120));
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => applyFullscreenScale()).observe($('#device'));
    }

    $('#board').addEventListener('click', e => {
      const btn = e.target.closest('.cell');
      if (btn) handleCellClick(btn);
    });
    $('#board').addEventListener('contextmenu', e => {
      const btn = e.target.closest('.cell');
      if (btn) { e.preventDefault(); clearSingleCell(btn); }
    });
    $('#ledStrip').addEventListener('click', e => {
      const led = e.target.closest('.led');
      if (!led || state.status !== 'playing') return;
      const color = Number(led.dataset.color);
      state.selectedColor = color;
      const sel = state.selectedCell;
      const row = sel && state.rows[sel.row];
      const editable = row && !row.locked && sel.row === state.activeRow && !row.pinned[sel.col]
        && row.colors[sel.col] != null;
      if (editable) {
        // 选中已填格时点色键替换颜色，随后光标自动跳到本行下一个空格
        paintCell(sel.row, sel.col, color);
        focusNextEmpty(sel.col);
        syncBoard();
      } else {
        A.select();
        persist();
      }
      syncLeds();
    });

    $('#knobBtn').addEventListener('click', submitRow);
    $('#clearRowBtn').addEventListener('click', clearRow);
    $('#xrayBtn').addEventListener('click', useXray);
    $('#deduceBtn').addEventListener('click', useDeduce);
    $('#restartBtn').addEventListener('click', () => {
      A.clear();
      startPuzzle(state.mode, state.stage, { salt: Date.now() });
      toast('本关已重置');
    });
    [$('#prevStage'), $('#prevStageBtn')].forEach(btn => btn.addEventListener('click', () => goStage(state.stage - 1)));
    [$('#nextStage'), $('#nextStageBtn')].forEach(btn => btn.addEventListener('click', () => goStage(state.stage + 1)));
    $('#stageChip').addEventListener('click', () => openSettings('stage'));
    $('#jumpStage').addEventListener('click', showJumpModal);
    $('#tierRail').addEventListener('click', e => {
      const btn = e.target.closest('.tier-btn');
      if (!btn) return;
      const t = E.TIERS[Number(btn.dataset.tier) - 1];
      goStage(t.min);
      toast(`已切换至 L${t.level} · ${t.name}（${t.minutes} 分钟）`);
    });

    // 信息弹窗（玩法 + 仓库 / 频道）
    $('#infoBtn').addEventListener('click', () => { A.select(); openInfo(); });
    $('#infoClose').addEventListener('click', closeInfo);
    $('#infoStart').addEventListener('click', closeInfo);
    $('#infoModal').addEventListener('click', e => { if (e.target.id === 'infoModal') closeInfo(); });
    $('#reopenInfoBtn').addEventListener('click', () => { A.select(); closeSettings(); openInfo(); });

    // 控制台（设置 / 关卡 / 玩法 / 档案）
    $('#settingsBtn').addEventListener('click', () => openSettings('stage'));
    $('#settingsClose').addEventListener('click', closeSettings);
    $('#settingsPanel').addEventListener('click', e => { if (e.target.id === 'settingsPanel') closeSettings(); });
    $('#settingsTabs').addEventListener('click', e => {
      const btn = e.target.closest('[data-tab]');
      if (btn) { A.select(); setSettingsTab(btn.dataset.tab); }
    });
    $('#soundToggle').addEventListener('click', () => {
      save.sound = !save.sound;
      A.setEnabled(save.sound);
      if (save.sound) A.select();
      syncHud();
      persist();
    });
    $('#resetSaveBtn').addEventListener('click', () => {
      if (!resetArmed) {
        resetArmed = true;
        $('#resetSaveBtn').textContent = '再点一次确认清空';
        return;
      }
      save = defaultSave();
      persist();
      closeSettings();
      startPuzzle('basic', 1);
      toast('存档已清空');
    });

    $('#modalClose').addEventListener('click', closeModal);
    $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
    $('#modalActions').addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      A.select();
      if (act === 'close') { closeModal(); return; }
      if (act === 'next') { closeModal(); goStage(state.stage + 1); return; }
      if (act === 'replay') { closeModal(); startPuzzle(state.mode, state.stage, { salt: Date.now() }); return; }
      if (act === 'blitz-again') { closeModal(); startPuzzle('blitz', 1); return; }
      if (act === 'back-basic') { closeModal(); startPuzzle('basic', save.stage.basic); return; }
      if (act === 'jump-confirm') {
        const val = Math.min(state.config.total, Math.max(1, parseInt($('#jumpInput').value, 10) || 1));
        closeModal();
        goStage(val);
        return;
      }
    });

    document.addEventListener('keydown', e => {
      const overlayOpen = !$('#modal').hidden || !$('#settingsPanel').hidden || !$('#infoModal').hidden;
      if (overlayOpen) {
        if (e.key === 'Escape') {
          if (!$('#infoModal').hidden) closeInfo();
          else if (!$('#modal').hidden) closeModal();
          else closeSettings();
        }
        if (e.key === 'Enter' && $('#jumpInput')) {
          const btn = $('#modalActions').querySelector('[data-act="jump-confirm"]');
          if (btn) btn.click();
        }
        return;
      }
      if (/^[1-6]$/.test(e.key)) {
        state.selectedColor = Number(e.key) - 1;
        A.select();
        if (state.selectedCell && state.selectedCell.row === state.activeRow) {
          paintCell(state.selectedCell.row, state.selectedCell.col, state.selectedColor);
          focusNextEmpty(state.selectedCell.col);
          syncBoard();
        }
        syncLeds();
        return;
      }
      if (e.key === 'Escape' && document.body.classList.contains('is-fullscreen-ui') && !document.fullscreenElement) {
        exitFullscreen();
        return;
      }
      if (e.key === 'Enter') { e.preventDefault(); submitRow(); return; }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        if (state.selectedCell && state.selectedCell.row === state.activeRow) {
          const { row, col } = state.selectedCell;
          if (!state.rows[row].pinned[col]) paintCell(row, col, null);
        } else clearRow();
        A.clear();
        return;
      }
      if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        const cur = state.selectedCell || { row: state.activeRow, col: -1 };
        let col = cur.col;
        if (e.key === 'ArrowLeft') col = Math.max(0, col - 1);
        if (e.key === 'ArrowRight') col = Math.min(3, col + 1);
        state.selectedCell = { row: state.activeRow, col };
        A.select();
        syncBoard();
      }
    });
  }

  /* ---------- 启动 ---------- */
  initSegments();
  bindEvents();
  if (save.active && save.active.mode !== 'blitz' && save.active.status !== 'lose') {
    restorePuzzle(save.active);
  } else {
    startPuzzle(save.mode || 'basic', (save.mode && save.stage[save.mode]) || 1);
  }
  let infoSeen = false;
  try { infoSeen = localStorage.getItem(INFO_SEEN_KEY) === '1'; } catch (e) {}
  if (!infoSeen) openInfo();
})();
