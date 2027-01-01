/*
 * constraints/same-arrow.js
 *
 * Same-value step arrows ("same-arrow"): a cell may carry one or more arrows
 * pointing in any of the 8 compass directions (N, NE, E, SE, S, SW, W, NW).
 * If the arrow cell holds digit V, then the cell reached by walking V cells
 * along that arrow direction must ALSO hold V.
 *
 *   value V at cell i, arrow direction d  =>  value V at (i + V*d)
 *
 * The target cell must exist (be inside the grid and not be a deleted hole):
 * a digit V whose target falls outside the board is not allowed at the arrow
 * cell.
 *
 * Note that row / column / region uniqueness still applies, so an arrow whose
 * target shares a row, column or region with the arrow cell can never be
 * satisfied (the same digit would repeat there). In practice the satisfiable
 * arrows are diagonal ones that step far enough to leave the box; the UI
 * warns about arrows with no feasible digit.
 *
 * State model:
 *   p.sameArrows = [{ cell: idx, dirs: bitmask 0..255 }, ...]
 *   Direction bits (LSB first), same order as Hitpoint arrows:
 *     0: N   [-1, 0]
 *     1: NE  [-1, 1]
 *     2: E   [ 0, 1]
 *     3: SE  [ 1, 1]
 *     4: S   [ 1, 0]
 *     5: SW  [ 1,-1]
 *     6: W   [ 0,-1]
 *     7: NW  [-1,-1]
 */
(function () {
  const DIRS = [
    [-1, 0], [-1, 1], [0, 1], [1, 1],
    [1, 0], [1, -1], [0, -1], [-1, -1],
  ];

  self.SameArrowHelpers = { DIRS };

  /* Target cell of the arrow on `cell` in direction `d` when the cell's
     digit is `v`; returns -1 when the target is outside the board or is a
     deleted hole. */
  function targetCell(cell, d, v, rows, cols, deleted) {
    const r0 = (cell / cols) | 0, c0 = cell % cols;
    const tr = r0 + DIRS[d][0] * v, tc = c0 + DIRS[d][1] * v;
    if (tr < 0 || tr >= rows || tc < 0 || tc >= cols) return -1;
    const t = tr * cols + tc;
    if (deleted && deleted[t]) return -1;
    return t;
  }

  self.SudokuConstraints.register({
    id: 'same-arrow',

    newFields(p)      { p.sameArrows = []; },
    serialize(p)      { return { sameArrows: p.sameArrows || [] }; },
    deserialize(p, j) {
      p.sameArrows = (j.sameArrows || []).map(a => ({
        cell: a.cell | 0, dirs: a.dirs | 0,
      }));
    },

    findConflicts(p, ctx) {
      const N = p.N, values = p.values;
      const rows = p.rows != null ? p.rows : N;
      const cols = p.cols != null ? p.cols : N;
      const deleted = p.deleted || null;
      for (const a of (p.sameArrows || [])) {
        if (!a.dirs) continue;
        const v = values[a.cell];
        if (!v) continue;
        for (let d = 0; d < 8; d++) {
          if (!(a.dirs & (1 << d))) continue;
          const t = targetCell(a.cell, d, v, rows, cols, deleted);
          if (t < 0) {
            /* Value V needs a target V steps away — none exists. */
            ctx.conflicts.add(a.cell);
            continue;
          }
          const tv = values[t];
          if (tv && tv !== v) {
            ctx.conflicts.add(a.cell);
            ctx.conflicts.add(t);
          }
        }
      }
    },

    solverInit(p, ctx) {
      const list = (p.sameArrows || []).filter(a => a.dirs);
      if (!list.length) return null;
      const N = ctx.N;
      const rows = ctx.rows != null ? ctx.rows : N;
      const cols = ctx.cols != null ? ctx.cols : N;
      const total = ctx.total != null ? ctx.total : rows * cols;
      const deleted = ctx.deleted || null;

      /* Merge duplicate entries for the same cell into one dir mask. */
      const dirsAt = new Int32Array(total);
      for (const a of list) {
        if (a.cell >= 0 && a.cell < total) dirsAt[a.cell] |= a.dirs;
      }

      /* Reverse map: for each target cell, every (source cell, digit) pair
         whose arrow would land on it. When a source is filled with `val`,
         the target is forced to `val`. */
      const revOf = Array.from({ length: total }, () => []);
      for (let cell = 0; cell < total; cell++) {
        const dirs = dirsAt[cell];
        if (!dirs) continue;
        for (let d = 0; d < 8; d++) {
          if (!(dirs & (1 << d))) continue;
          for (let v = 1; v <= N; v++) {
            const t = targetCell(cell, d, v, rows, cols, deleted);
            if (t >= 0) revOf[t].push({ cell, val: v });
          }
        }
      }
      return { dirsAt, revOf, rows, cols, deleted };
    },

    solverCheck(p, ctx, h, i, v) {
      const grid = ctx.grid;
      /* Reverse: an already-placed arrow whose target is this cell forces
         this cell to equal that arrow's digit. */
      for (const ref of h.revOf[i]) {
        if (grid[ref.cell] === ref.val && ref.val !== v) return false;
      }
      /* Forward: every arrow on this cell needs its target to exist and not
         already disagree. An empty target will be forced to V when it is
         filled (via the reverse check above). */
      const dirs = h.dirsAt[i];
      if (dirs) {
        const r = (i / h.cols) | 0, c = i % h.cols;
        for (let d = 0; d < 8; d++) {
          if (!(dirs & (1 << d))) continue;
          const tr = r + DIRS[d][0] * v, tc = c + DIRS[d][1] * v;
          if (tr < 0 || tr >= h.rows || tc < 0 || tc >= h.cols) return false;
          const t = tr * h.cols + tc;
          if (h.deleted && h.deleted[t]) return false;
          const gv = grid[t];
          if (gv && gv !== v) return false;
        }
      }
      return true;
    },

    solverForbid(p, ctx, h, i, used) {
      const grid = ctx.grid, N = ctx.N;
      /* Reverse: if a placed source forces a digit here, forbid all others.
         Two sources demanding different digits make the cell impossible. */
      let must = 0, clash = false;
      for (const ref of h.revOf[i]) {
        if (grid[ref.cell] !== ref.val) continue;
        if (!must) must = ref.val;
        else if (must !== ref.val) clash = true;
      }
      if (clash) return ctx.full;
      if (must) {
        for (let vv = 1; vv <= N; vv++) if (vv !== must) used |= ctx.bit(vv);
      }
      /* Forward pruning: forbid values whose target would be missing, would
         already disagree, or is an empty cell whose notes exclude the value. */
      const dirs = h.dirsAt[i];
      if (dirs) {
        const r = (i / h.cols) | 0, c = i % h.cols;
        for (let v = 1; v <= N; v++) {
          let ok = true;
          for (let d = 0; d < 8 && ok; d++) {
            if (!(dirs & (1 << d))) continue;
            const tr = r + DIRS[d][0] * v, tc = c + DIRS[d][1] * v;
            if (tr < 0 || tr >= h.rows || tc < 0 || tc >= h.cols) { ok = false; break; }
            const t = tr * h.cols + tc;
            if (h.deleted && h.deleted[t]) { ok = false; break; }
            const gv = grid[t];
            if (gv) {
              if (gv !== v) ok = false;
            } else if (p.notes && p.notes[t] && !(p.notes[t] & ctx.bit(v))) {
              /* The target can only be V if its notes allow V. */
              ok = false;
            }
          }
          if (!ok) used |= ctx.bit(v);
        }
      }
      return used;
    },
  });
})();
