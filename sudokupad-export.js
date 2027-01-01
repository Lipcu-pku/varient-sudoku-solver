/*
 * sudokupad-export.js — convert the internal puzzle state into an
 * f-puzzles JSON blob, LZ-compress it, and build the SudokuPad play link.
 *
 * SudokuPad accepts an f-puzzles payload via:
 *   https://sudokupad.app/?puzzleid=fpuzzles{ENCODED}
 * where ENCODED is `encodeURIComponent(LZString.compressToBase64(json))`
 * — the same handshake used by the community fpuzzles → SudokuPad
 * userscript.
 *
 * f-puzzles / SudokuPad only render a subset of variant constraints
 * natively. Anything outside that subset (whisper, region-sum, modular,
 * entropic, parity-line, slow-thermo, lockout, sequence, compare, and
 * self-referential markers like count-circle / index cells / hitpoints)
 * is emitted as a decorative overlay in a distinct color, and the puzzle's
 * `ruleset` field carries a text legend describing what each color means.
 * The player then sees the correct visual layout on SudokuPad and reads
 * the rules from the description panel.
 *
 * Native fpuzzles constraints kept as-is:
 *   givens, region overrides, X-sudoku, anti-knight/king/consecutive,
 *   disjoint groups, killer cages, thermometer, arrow, renban, palindrome,
 *   betweenline, extra region, quadruple, odd/even, kropki (difference /
 *   ratio), XV, skyscraper, sandwichsum, x-sums, little killer.
 */
(function () {
  const RC = (r, c) => `R${r}C${c}`;
  const idxRC = (i, N) => RC(((i / N) | 0) + 1, (i % N) + 1);
  const outerCell = (side, k, N) => {
    if (side === 'top')    return RC(0,       k + 1);
    if (side === 'bottom') return RC(N + 1,   k + 1);
    if (side === 'left')   return RC(k + 1,   0);
    if (side === 'right')  return RC(k + 1,   N + 1);
    if (side === 'tl')     return RC(0, 0);          /* corner slots: one cell */
    if (side === 'tr')     return RC(0, N + 1);      /* diagonally outside a   */
    if (side === 'bl')     return RC(N + 1, 0);      /* grid vertex            */
    if (side === 'br')     return RC(N + 1, N + 1);
    return                        RC(0,       k + 1);
  };
  const LK_DIR = { dr: 'DR', dl: 'DL', ur: 'UR', ul: 'UL' };

  /* Decorative palette for constraints without native fpuzzles support.
     Colors are chosen distinct from each other AND from fpuzzles' own
     defaults (thermo gray, arrow black) so the legend stays readable.
     Each entry drives both the drawn overlay and the ruleset legend. */
  const DECO = {
    whisper:      { color: '#10b981', label: { en: 'green',        zh: '绿色' } },
    regionSum:    { color: '#3b82f6', label: { en: 'blue',         zh: '蓝色' } },
    modular:      { color: '#a855f7', label: { en: 'purple',       zh: '紫色' } },
    entropic:     { color: '#f97316', label: { en: 'orange',       zh: '橙色' } },
    parityLine:   { color: '#ec4899', label: { en: 'pink',         zh: '粉红色' } },
    slowThermo:   { color: '#9ca3af', label: { en: 'light gray',   zh: '浅灰色' } },
    lockout:      { color: '#f43f5e', label: { en: 'rose',         zh: '玫红色' } },
    sequence:     { color: '#14b8a6', label: { en: 'teal',         zh: '青绿色' } },
    hitpoint:     { color: '#1e40af', label: { en: 'dark blue',    zh: '深蓝色' } },
    extremeHigh:  { color: '#b45309', label: { en: 'amber',        zh: '琥珀色' } },
    extremeLow:   { color: '#4338ca', label: { en: 'indigo',       zh: '靛蓝色' } },
    sameArrow:    { color: '#4c1d95', label: { en: 'deep violet',  zh: '深紫色' } },
    countCircle:  { color: '#000000', label: { en: 'black circle', zh: '黑圆' } },
    indexCol:     { color: '#009688', label: { en: 'teal "C"',     zh: '青色 C' } },
    indexRow:     { color: '#795548', label: { en: 'brown "R"',    zh: '棕色 R' } },
  };

  const N_WORD = (N) => `⌈${N}/2⌉`;

  /* Normalize one whisper-line entry: legacy [idx,...] = German whisper
     (|a-b| >= ⌈N/2⌉); newer entries are { cells, op:'ge'|'le', value }. */
  function normWhisper(N, w) {
    if (Array.isArray(w)) return { cells: w, op: 'ge', value: Math.ceil(N / 2) };
    const cells = w && Array.isArray(w.cells) ? w.cells : [];
    let value = w && w.value != null ? (w.value | 0) : Math.ceil(N / 2);
    if (value < 0) value = 0;
    if (value > N - 1) value = N - 1;
    return { cells, op: w && w.op === 'le' ? 'le' : 'ge', value };
  }

  /* Ruleset (description) blurbs per constraint. When the puzzle uses a
     given constraint we append its rule to a `ruleset` field so SudokuPad's
     Rules pane spells out what the color means. */
  function ruleBlurbs(N) {
    return {
      whisper:     { en: `${DECO.whisper.label.en} line — adjacent digits satisfy the difference condition stated in the ruleset (e.g. ≥5 German whisper, ≥4 Dutch whisper, or a custom bound).`,
                     zh: `${DECO.whisper.label.zh}线：相邻数字之差满足规则说明中写出的条件（如德国耳语线 ≥5、荷兰耳语线 ≥4 或自定阈值）。` },
      regionSum:   { en: `${DECO.regionSum.label.en} line — segments inside each region share the same sum.`,
                     zh: `${DECO.regionSum.label.zh}线：线在每个宫内的部分和相同。` },
      modular:     { en: `${DECO.modular.label.en} line — every three consecutive cells cover residues {0,1,2} mod 3.`,
                     zh: `${DECO.modular.label.zh}线：任意三连格覆盖 mod 3 的 {0,1,2} 剩余。` },
      entropic:    { en: `${DECO.entropic.label.en} line — every three consecutive cells hit low / mid / high thirds (1-3 / 4-6 / 7-9 on 9×9).`,
                     zh: `${DECO.entropic.label.zh}线：任意三连格分别落在低/中/高三分区。` },
      parityLine:  { en: `${DECO.parityLine.label.en} line — adjacent digits alternate odd / even.`,
                     zh: `${DECO.parityLine.label.zh}线：相邻数字奇偶交替。` },
      slowThermo:  { en: `${DECO.slowThermo.label.en} line (slow thermometer) — digits along the line are non-decreasing from the bulb.`,
                     zh: `${DECO.slowThermo.label.zh}线（慢速温度计）：从球端起沿线非递减。` },
      lockout:     { en: `${DECO.lockout.label.en} line — endpoints differ by at least 4; every middle digit lies outside [min, max] of the endpoints.`,
                     zh: `${DECO.lockout.label.zh}线：端点差 ≥ 4；中间数字在端点区间之外。` },
      sequence:    { en: `${DECO.sequence.label.en} line — digits form an arithmetic sequence.`,
                     zh: `${DECO.sequence.label.zh}线：数字构成等差数列。` },
      extremeEnds: { en: `${DECO.extremeHigh.label.en} line (▲ at one end) — BOTH endpoints are strictly greater than every middle digit; ${DECO.extremeLow.label.en} line (▼ at one end) — BOTH endpoints are strictly less than every middle digit.`,
                     zh: `${DECO.extremeHigh.label.zh}线（一端标 ▲）：两端数字都严格大于线上所有中间格；${DECO.extremeLow.label.zh}线（一端标 ▼）：两端数字都严格小于所有中间格。` },
      hitpoint:    { en: `${DECO.hitpoint.label.en} short arrows — the arrow cell's digit equals the total of "hits" along its directions (a hit is a downstream cell whose digit equals its distance).`,
                     zh: `${DECO.hitpoint.label.zh}短箭头：起点数字 = 各方向上「命中数」之和（命中：下游格数字 = 距离）。` },
      sameArrow:   { en: `${DECO.sameArrow.label.en} short arrows — if the arrow cell's digit is V, the cell V squares along the arrow must also be V.`,
                     zh: `${DECO.sameArrow.label.zh}短箭头：若箭头格数字为 V，则沿箭头方向走 V 格的位置也必须为 V。` },
      compare:     { en: 'Comparison marks (< / >) on shared edges show the digit relation between the two neighbouring cells.',
                     zh: '相邻两格边界上的 </> 号表示两格之间的大小关系。' },
      countCircle: { en: `${DECO.countCircle.label.en}s (counting circles) — if digit v appears in any circle, exactly v circles hold the digit v.`,
                     zh: `${DECO.countCircle.label.zh}（计数圆）：若数字 v 出现在圆内，则恰有 v 个圆内含 v。` },
      indexCol:    { en: `${DECO.indexCol.label.en} marker — column-index cell: if a value at (r, c) is z, then (r, z) holds c.`,
                     zh: `${DECO.indexCol.label.zh} 标记：列索引格：若 (r, c) 位置为 z，则 (r, z) 位置为 c。` },
      indexRow:    { en: `${DECO.indexRow.label.en} marker — row-index cell: if a value at (r, c) is z, then (z, c) holds r.`,
                     zh: `${DECO.indexRow.label.zh} 标记：行索引格：若 (r, c) 位置为 z，则 (z, c) 位置为 r。` },
      spectradoku: { en: 'Spectradoku (rainbow) coloring is not shown on SudokuPad; digits still obey the row / column / box / color-partition rules.',
                     zh: '光谱数独（彩虹）着色未在 SudokuPad 中显示；数字仍需满足行 / 列 / 宫 / 颜色分区规则。' },
    };
  }

  /* Default rectangular region layout for a rows×cols grid tiled by
     boxR × boxC boxes. Kept local so this module can load standalone. */
  function rectRegions(rows, cols, boxR, boxC) {
    const boxesPerRow = Math.ceil(cols / boxC);
    const out = new Int8Array(rows * cols);
    for (let i = 0; i < rows * cols; i++) {
      const r = (i / cols) | 0, c = i % cols;
      out[i] = Math.floor(r / boxR) * boxesPerRow + Math.floor(c / boxC);
    }
    return out;
  }

  /* Pick the pill (base) cell nearest to the first shaft cell — matches
     the "arrow attaches at the closest corner" convention that fpuzzles
     uses for multi-cell pills. */
  function nearestBaseIdx(base, pathStart, N) {
    const pr = (pathStart / N) | 0, pc = pathStart % N;
    let best = base[0], bestD = Infinity;
    for (const b of base) {
      const r = (b / N) | 0, c = b % N;
      const d = Math.abs(r - pr) + Math.abs(c - pc);
      if (d < bestD) { bestD = d; best = b; }
    }
    return best;
  }

  function toFpuzzlesJson(p, opts) {
    opts = opts || {};
    const lang = opts.lang === 'zh' ? 'zh' : 'en';
    const N = p.N;
    const nRows = p.rows != null ? p.rows : N;
    const nCols = p.cols != null ? p.cols : N;
    const total = nRows * nCols;
    /* SudokuPad's fpuzzles renderer only handles square grids. For anything
       else we pad to a bounding square and mark the out-of-shape cells with
       a decorative overlay + explanation. */
    const size = Math.max(nRows, nCols);
    const nonSquare = nRows !== nCols;
    const anyDeleted = p.deleted && Array.prototype.some.call(p.deleted, v => v);
    const outsideCellStr = [];  /* R{r}C{c} strings of cells to mark "outside" */
    const dropped = new Set();
    const rules = ruleBlurbs(N);
    const legend = [];

    /* --- grid: values / givens / region overrides --- */
    const grid = Array.from({ length: size }, () => Array.from({ length: size }, () => ({})));
    const defRegions = rectRegions(nRows, nCols, p.boxR, p.boxC);
    let regionsDiverge = false;
    if (p.regions) {
      for (let i = 0; i < total; i++) {
        if (p.deleted && p.deleted[i]) continue;
        if (p.regions[i] !== defRegions[i]) { regionsDiverge = true; break; }
      }
    }
    /* Real cells inside the internal bounding rectangle. */
    for (let i = 0; i < total; i++) {
      const r = (i / nCols) | 0, c = i % nCols;
      const cell = grid[r][c];
      if (p.deleted && p.deleted[i]) {
        outsideCellStr.push(RC(r + 1, c + 1));
        continue;
      }
      const v = p.values[i];
      if (v) {
        cell.value = v;
        if (p.given[i]) cell.given = true;
      }
      if (regionsDiverge && p.regions[i] >= 0) cell.region = p.regions[i];
    }
    /* Padding cells outside the internal rectangle also get flagged. */
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (r < nRows && c < nCols) continue;
        outsideCellStr.push(RC(r + 1, c + 1));
      }
    }

    const out = { size, grid };
    if (nonSquare || anyDeleted) {
      dropped.add('grid-shape');
      legend.push(lang === 'zh'
        ? '灰色阴影格不在数独形状之内 — 请留空并忽略。'
        : 'Grey shaded cells are outside the puzzle shape — leave them blank and ignore them.');
      /* Cover each outside cell with a translucent grey square so it reads
         as "not part of the puzzle" even though SudokuPad still shows the
         underlying input. */
      out._outsideCells = outsideCellStr;
    }

    /* --- global flags --- */
    if (p.flags) {
      if (p.flags.diagonal) {
        out['diagonal+'] = true;
        out['diagonal-'] = true;
      }
      if (p.flags.antiKnight)      out.antiknight      = true;
      if (p.flags.antiKing)        out.antiking        = true;
      if (p.flags.antiConsecutive) out.nonconsecutive  = true;
      if (p.flags.disjoint)        out.disjointgroups  = true;
    }

    /* --- native constraints --- */
    if ((p.cages || []).length) {
      out.killercage = p.cages.map(c => {
        const entry = { cells: c.cells.map(i => idxRC(i, N)) };
        if (c.sum != null) entry.value = String(c.sum);
        return entry;
      });
    }
    if ((p.thermos || []).length) {
      out.thermometer = p.thermos.map(t => ({ lines: [t.map(i => idxRC(i, N))] }));
    }
    if ((p.arrows || []).length) {
      out.arrow = p.arrows
        .filter(a => a.base && a.base.length && a.path && a.path.length)
        .map(a => {
          const anchor = nearestBaseIdx(a.base, a.path[0], N);
          return {
            cells: a.base.map(i => idxRC(i, N)),
            lines: [[idxRC(anchor, N), ...a.path.map(i => idxRC(i, N))]],
          };
        });
    }

    const mapLines = (list) => list.map(l => ({ lines: [l.map(i => idxRC(i, N))] }));
    if ((p.renbans     || []).length) out.renban       = mapLines(p.renbans);
    if ((p.palindromes || []).length) out.palindrome   = mapLines(p.palindromes);
    if ((p.betweenLines|| []).length) out.betweenline  = mapLines(p.betweenLines);

    if ((p.extraRegions || []).length) {
      out.extraregion = p.extraRegions.map(er => ({
        cells: er.cells.map(i => idxRC(i, N)),
      }));
    }

    if ((p.quadruples || []).length) {
      out.quadruple = p.quadruples
        .filter(q => q.r > 0 && q.r < N && q.c > 0 && q.c < N)
        .map(q => ({
          cells: [
            RC(q.r,     q.c),
            RC(q.r,     q.c + 1),
            RC(q.r + 1, q.c),
            RC(q.r + 1, q.c + 1),
          ],
          values: [...(q.digits || [])],
        }));
    }

    if (p.parity) {
      const odd = [], even = [];
      for (let i = 0; i < total; i++) {
        if (p.parity[i] === 1) odd.push({ cell: idxRC(i, N) });
        else if (p.parity[i] === 2) even.push({ cell: idxRC(i, N) });
      }
      if (odd.length)  out.odd  = odd;
      if (even.length) out.even = even;
    }

    if ((p.kropki || []).length) {
      const diff = [], ratio = [];
      for (const d of p.kropki) {
        const pair = { cells: [idxRC(d.a, N), idxRC(d.b, N)] };
        if (d.kind === 'w') diff.push(pair);
        else                { pair.value = '2'; ratio.push(pair); }
      }
      if (diff.length)  out.difference = diff;
      if (ratio.length) out.ratio      = ratio;
    }

    if ((p.xv || []).length) {
      out.xv = p.xv.map(d => ({
        cells: [idxRC(d.a, N), idxRC(d.b, N)],
        value: d.kind === 'x' ? 'X' : 'V',
      }));
    }

    const sideEdgeClues = (arrObj, key) => {
      if (!arrObj) return;
      const acc = [];
      for (const side of ['top', 'bottom', 'left', 'right']) {
        const arr = arrObj[side];
        if (!arr) continue;
        for (let k = 0; k < arr.length; k++) {
          const v = arr[k];
          if (!v) continue;
          acc.push({ cell: outerCell(side, k, N), value: String(v) });
        }
      }
      if (acc.length) out[key] = acc;
    };
    sideEdgeClues(p.sky,      'skyscraper');
    sideEdgeClues(p.sandwich, 'sandwichsum');
    sideEdgeClues(p.xsum,     'xsum');

    if ((p.littleKillers || []).length) {
      out.littlekillersum = p.littleKillers.map(lk => ({
        cell: outerCell(lk.side, lk.idx, N),
        direction: LK_DIR[lk.dir] || 'DR',
        value: String(lk.sum),
      }));
    }

    /* --- decorative colored lines for non-native constraints --- */
    const decoLines = [];
    const addDecoLine = (list, deco, dropId, ruleKey) => {
      if (!list || !list.length) return;
      let added = false;
      for (const l of list) {
        if (!l || !l.length) continue;
        decoLines.push({
          lines: [l.map(i => idxRC(i, N))],
          outlineC: deco.color,
          width: 0.2,
          isNewConstraint: true,
        });
        added = true;
      }
      if (added) {
        dropped.add(dropId);
        if (ruleKey && rules[ruleKey]) legend.push(rules[ruleKey][lang]);
      }
    };
    /* Whisper lines: each line may carry its own difference condition, so the
       ruleset lists the conditions actually used. */
    if ((p.whispers || []).length) {
      let added = false;
      const conds = [];
      for (const w of p.whispers) {
        const nw = normWhisper(N, w);
        if (nw.cells.length < 2) continue;
        decoLines.push({
          lines: [nw.cells.map(i => idxRC(i, N))],
          outlineC: DECO.whisper.color,
          width: 0.2,
          isNewConstraint: true,
        });
        const key = (nw.op === 'le' ? '≤' : '≥') + nw.value;
        if (!conds.includes(key)) conds.push(key);
        added = true;
      }
      if (added) {
        dropped.add('whisper');
        legend.push(lang === 'zh'
          ? `绿色线（耳语线）：相邻两格数字之差的绝对值满足 ${conds.join('、')}（如德国耳语线 ≥5、荷兰耳语线 ≥4；每条线条件以本条为准）。`
          : `Green lines (whispers): the absolute difference of adjacent digits satisfies ${conds.join(', ')} (e.g. German whisper ≥5, Dutch whisper ≥4; each line follows the condition listed here).`);
      }
    }
    addDecoLine(p.regionSums,    DECO.regionSum,   'region-sum',  'regionSum');
    addDecoLine(p.modulars,      DECO.modular,     'modular',     'modular');
    addDecoLine(p.entropics,     DECO.entropic,    'entropic',    'entropic');
    addDecoLine(p.parityLines,   DECO.parityLine,  'parity-line', 'parityLine');
    addDecoLine(p.slowThermos,   DECO.slowThermo,  'slow-thermo', 'slowThermo');
    addDecoLine(p.lockoutLines,  DECO.lockout,     'lockout',     'lockout');
    addDecoLine(p.sequenceLines, DECO.sequence,    'sequence',    'sequence');

    /* Extreme-ends lines: amber = both ends higher than all middles,
       indigo = both ends lower than all middles. */
    if ((p.extremeEnds || []).length) {
      let any = false;
      for (const e of p.extremeEnds) {
        const cells = e.cells || [];
        if (cells.length < 2) continue;
        decoLines.push({
          lines: [cells.map(i => idxRC(i, nCols))],
          outlineC: e.kind === 'low' ? DECO.extremeLow.color : DECO.extremeHigh.color,
          width: 0.2,
          isNewConstraint: true,
        });
        any = true;
      }
      if (any) { dropped.add('extreme-ends'); legend.push(rules.extremeEnds[lang]); }
    }

    /* Hitpoint arrows: one short segment per set direction so intent survives. */
    const DIR8 = [
      [-1, 0], [-1, 1], [0, 1], [1, 1],
      [1, 0], [1, -1], [0, -1], [-1, -1],
    ];
    if ((p.hitpoints || []).length) {
      let any = false;
      for (const hp of p.hitpoints) {
        if (!hp.dirs) continue;
        const r0 = (hp.cell / N) | 0, c0 = hp.cell % N;
        for (let d = 0; d < 8; d++) {
          if (!(hp.dirs & (1 << d))) continue;
          const [dr, dc] = DIR8[d];
          const r1 = r0 + dr, c1 = c0 + dc;
          if (r1 < 0 || r1 >= N || c1 < 0 || c1 >= N) continue;
          decoLines.push({
            lines: [[idxRC(hp.cell, N), RC(r1 + 1, c1 + 1)]],
            outlineC: DECO.hitpoint.color,
            width: 0.15,
            isNewConstraint: true,
          });
          any = true;
        }
      }
      if (any) { dropped.add('hitpoint-arrow'); legend.push(rules.hitpoint[lang]); }
    }
    /* Same-value step arrows: same short-segment drawing as Hitpoint arrows,
       in their own colour, with the rule spelled out in the ruleset. */
    if ((p.sameArrows || []).length) {
      let any = false;
      for (const a of p.sameArrows) {
        if (!a.dirs) continue;
        const r0 = (a.cell / nCols) | 0, c0 = a.cell % nCols;
        for (let d = 0; d < 8; d++) {
          if (!(a.dirs & (1 << d))) continue;
          const [dr, dc] = DIR8[d];
          const r1 = r0 + dr, c1 = c0 + dc;
          if (r1 < 0 || r1 >= nRows || c1 < 0 || c1 >= nCols) continue;
          decoLines.push({
            lines: [[idxRC(a.cell, nCols), RC(r1 + 1, c1 + 1)]],
            outlineC: DECO.sameArrow.color,
            width: 0.15,
            isNewConstraint: true,
          });
          any = true;
        }
      }
      if (any) { dropped.add('same-arrow'); legend.push(rules.sameArrow[lang]); }
    }
    if (decoLines.length) out.line = decoLines;

    /* --- Compare marks: text "<" / ">" straddling the shared edge --- */
    const texts = [];
    if ((p.compare || []).length) {
      let any = false;
      for (const d of p.compare) {
        /* In fpuzzles, a text spanning two cells is drawn at the midpoint —
           perfect for an edge marker. We orient the glyph so it always
           points from the "less" cell to the "greater" cell. */
        const [a, b] = d.kind === 'lt' ? [d.a, d.b] : [d.b, d.a];
        /* a < b: glyph should point from a toward b. Determine adjacency. */
        const ra = (a / N) | 0, ca = a % N;
        const rb = (b / N) | 0, cb = b % N;
        let glyph = '<';
        if      (rb === ra && cb === ca + 1) glyph = '<';   /* a-|b horizontal: a is left, "<" opens right toward greater */
        else if (rb === ra && cb === ca - 1) glyph = '>';   /* a is right */
        else if (rb === ra + 1 && cb === ca) glyph = '∧';   /* a on top, b below → point down */
        else if (rb === ra - 1 && cb === ca) glyph = '∨';   /* a below, b on top → point up */
        texts.push({
          cells: [idxRC(a, N), idxRC(b, N)],
          value: glyph,
          fontC: '#000000',
          size: 0.5,
          isNewConstraint: true,
        });
        any = true;
      }
      if (any) { dropped.add('compare'); legend.push(rules.compare[lang]); }
    }

    /* --- Cell decorations: count-circle, col-index, row-index --- */
    const circles = [];
    if (p.countCircles) {
      let any = false;
      for (let i = 0; i < total; i++) {
        if (!p.countCircles[i]) continue;
        circles.push({
          cells: [idxRC(i, N)],
          baseC: '#ffffff',
          outlineC: DECO.countCircle.color,
          fontC: '#000000',
          width: 0.7, height: 0.7,
          angle: 0,
          isNewConstraint: true,
          value: '',
        });
        any = true;
      }
      if (any) { dropped.add('count-circle'); legend.push(rules.countCircle[lang]); }
    }
    if (p.colIndex) {
      let any = false;
      for (let i = 0; i < total; i++) {
        if (!p.colIndex[i]) continue;
        texts.push({
          cells: [idxRC(i, N)],
          value: 'C',
          fontC: DECO.indexCol.color,
          size: 0.3,
          isNewConstraint: true,
        });
        any = true;
      }
      if (any) { dropped.add('col-index'); legend.push(rules.indexCol[lang]); }
    }
    if (p.rowIndex) {
      let any = false;
      for (let i = 0; i < total; i++) {
        if (!p.rowIndex[i]) continue;
        texts.push({
          cells: [idxRC(i, N)],
          value: 'R',
          fontC: DECO.indexRow.color,
          size: 0.3,
          isNewConstraint: true,
        });
        any = true;
      }
      if (any) { dropped.add('row-index'); legend.push(rules.indexRow[lang]); }
    }
    /* Custom JS rules have no fpuzzles representation — the logic is simply
       not exported; call it out so players know to apply the code manually. */
    const customList = (p.customRules || []).filter(r => r && r.code && r.enabled !== false);
    if (customList.length) {
      dropped.add('custom-constraints');
      legend.push(lang === 'zh'
        ? `自定义 JS 限制（未导出）：${customList.map(r => (r.name && r.name.trim()) || r.id).join('、')} — 请按规则代码自行遵守。`
        : `Custom JS constraints (not exported): ${customList.map(r => (r.name && r.name.trim()) || r.id).join(', ')} — apply the rules in the code yourself.`);
    }
    /* Candidate-notes restrictions (per-cell digit allow-lists) have no
       fpuzzles representation — call them out so players apply them. */
    if (p.notes && Array.prototype.some.call(p.notes, v => !!v)) {
      dropped.add('notes');
      legend.push(lang === 'zh'
        ? '笔记候选限制（未导出）：部分格子只允许填入指定的数字 — 请自行遵守。'
        : 'Notes candidate restrictions (not exported): some cells only allow their noted digits — apply them yourself.');
    }
    /* Outside-shape cells: paint an opaque grey underlay so the player
       reads them as "not part of the puzzle". Native fpuzzles renders
       `text[]` with a big filled square block character to achieve the
       same effect without needing the newer `underlay` field. */
    if (out._outsideCells && out._outsideCells.length) {
      for (const cell of out._outsideCells) {
        texts.push({
          cells: [cell],
          value: '■',
          fontC: '#bfbfbf',
          size: 1.2,
          isNewConstraint: true,
        });
      }
      delete out._outsideCells;
    }

    if (circles.length) out.circle = circles;
    if (texts.length)   out.text   = texts;

    /* Spectradoku has no useful visual — call it out in the ruleset. */
    if (p.rainbow && Array.prototype.some.call(p.rainbow, v => !!v)) {
      dropped.add('spectradoku');
      legend.push(rules.spectradoku[lang]);
    }

    /* --- ruleset: color legend for non-native constraints --- */
    if (legend.length) {
      const header = lang === 'zh'
        ? 'SudokuPad 未原生支持的约束通过颜色/标记表示，逻辑仍需玩家自行遵守：'
        : 'SudokuPad does not natively enforce these constraints — they are shown by color/marker and the rules below apply:';
      out.ruleset = header + '\n\n• ' + legend.join('\n• ');
    }

    return { fpuz: out, dropped: [...dropped], legend };
  }

  function buildLink(p, opts) {
    if (typeof LZString === 'undefined' || !LZString.compressToBase64) {
      throw new Error('LZString.compressToBase64 not available — vendor/lz-string.min.js missing?');
    }
    const { fpuz, dropped, legend } = toFpuzzlesJson(p, opts);
    const json = JSON.stringify(fpuz);
    const compressed = LZString.compressToBase64(json);
    const url = `https://sudokupad.app/?puzzleid=fpuzzles${encodeURIComponent(compressed)}`;
    return { url, dropped, legend };
  }

  window.SudokuPadExport = {
    toFpuzzlesJson,
    buildLink,
    _internal: { RC, idxRC, outerCell, LK_DIR, DECO, rectRegions, nearestBaseIdx },
  };
})();
