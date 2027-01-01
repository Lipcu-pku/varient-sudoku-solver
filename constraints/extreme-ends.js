/*
 * constraints/extreme-ends.js
 *
 * Extreme-ends lines: a line runs through a sequence of cells; the first and
 * last cell are its two endpoints, everything between them is a middle cell.
 * The rule comes in two modes:
 *
 *   kind 'high' — BOTH endpoints are strictly greater than EVERY middle digit:
 *                 middle < min(endpointA, endpointB)
 *   kind 'low'  — BOTH endpoints are strictly less than EVERY middle digit:
 *                 middle > max(endpointA, endpointB)
 *
 * The endpoints themselves have no ordering relation to each other (both only
 * have to sit on the same side of every middle digit). A line needs at least
 * 3 cells (two ends + at least one middle); shorter lines are ignored.
 *
 * State model:
 *   p.extremeEnds = [{ cells: [idxA, ...middles, idxB], kind: 'high' | 'low' }, ...]
 */
self.SudokuConstraints.register({
  id: 'extreme-ends',

  newFields(p) { p.extremeEnds = []; },
  serialize(p) {
    return {
      extremeEnds: (p.extremeEnds || []).map(e => ({
        cells: [...e.cells],
        kind: e.kind === 'low' ? 'low' : 'high',
      })),
    };
  },
  deserialize(p, j) {
    p.extremeEnds = (j.extremeEnds || []).map(e => ({
      cells: [...(e.cells || [])],
      kind: e.kind === 'low' ? 'low' : 'high',
    })).filter(e => e.cells.length >= 2);
  },

  findConflicts(p, ctx) {
    const values = p.values;
    for (const e of (p.extremeEnds || [])) {
      const cells = e.cells || [];
      if (cells.length < 3) continue;
      const kind = e.kind === 'low' ? 'low' : 'high';
      const a = cells[0], b = cells[cells.length - 1];
      const va = values[a], vb = values[b];
      if (!va && !vb) continue;                 /* no bound known yet */
      /* With both ends known a middle must sit beyond min (high) / max (low)
         of the pair; with only one end known it must sit beyond that end. */
      const bound = (va && vb)
        ? (kind === 'high' ? Math.min(va, vb) : Math.max(va, vb))
        : (va || vb);
      const badMids = [];
      for (let k = 1; k < cells.length - 1; k++) {
        const mv = values[cells[k]];
        if (!mv) continue;
        const bad = kind === 'high' ? !(mv < bound) : !(mv > bound);
        if (bad) badMids.push(cells[k]);
      }
      if (!badMids.length) continue;
      if (va) ctx.conflicts.add(a);
      if (vb) ctx.conflicts.add(b);
      for (const mi of badMids) ctx.conflicts.add(mi);
    }
  },

  solverInit(p, ctx) {
    const list = (p.extremeEnds || []).filter(e => e.cells && e.cells.length >= 3);
    if (!list.length) return null;
    const N = ctx.N;
    const total = ctx.total != null ? ctx.total : N * N;
    /* Per cell: [ { li, role: 'a' | 'b' | 'm' } ]. */
    const lookup = Array.from({ length: total }, () => []);
    list.forEach((e, li) => {
      const cells = e.cells;
      lookup[cells[0]].push({ li, role: 'a' });
      lookup[cells[cells.length - 1]].push({ li, role: 'b' });
      for (let k = 1; k < cells.length - 1; k++) lookup[cells[k]].push({ li, role: 'm' });
    });
    return { list, lookup };
  },

  /* Check placing v at cell i. For every line touching i:
       - a middle value must stay strictly on the right side of every
         already-filled endpoint;
       - an endpoint value must stay strictly on the right side of every
         already-filled middle (the other end is handled by its own
         placement / by the middles). */
  solverCheck(p, ctx, h, i, v) {
    const grid = ctx.grid;
    for (const ref of h.lookup[i]) {
      const e = h.list[ref.li];
      const cells = e.cells;
      const kind = e.kind === 'low' ? 'low' : 'high';
      if (ref.role === 'm') {
        const va = grid[cells[0]];
        const vb = grid[cells[cells.length - 1]];
        if (va && (kind === 'high' ? !(v < va) : !(v > va))) return false;
        if (vb && (kind === 'high' ? !(v < vb) : !(v > vb))) return false;
      } else {
        for (let k = 1; k < cells.length - 1; k++) {
          const mv = grid[cells[k]];
          if (!mv) continue;
          if (kind === 'high' ? !(mv < v) : !(mv > v)) return false;
        }
      }
    }
    return true;
  },

  solverCommit()  {},
  solverUnplace() {},

  solverForbid(p, ctx, h, i, used) {
    const grid = ctx.grid, N = ctx.N;
    for (const ref of h.lookup[i]) {
      const e = h.list[ref.li];
      const cells = e.cells;
      const kind = e.kind === 'low' ? 'low' : 'high';
      if (ref.role === 'm') {
        /* Middle: bound it against the known endpoint(s). */
        let lim = 0;
        const va = grid[cells[0]], vb = grid[cells[cells.length - 1]];
        if (kind === 'high') {
          if (va) lim = va;
          if (vb && (!lim || vb < lim)) lim = vb;        /* v < min(known ends) */
          if (lim) for (let x = lim; x <= N; x++) used |= ctx.bit(x);
        } else {
          if (va) lim = va;
          if (vb && vb > lim) lim = vb;                  /* v > max(known ends) */
          if (lim) for (let x = 1; x <= lim; x++) used |= ctx.bit(x);
        }
      } else {
        /* Endpoint: it must beat every known middle. */
        let maxMid = 0, minMid = N + 1;
        for (let k = 1; k < cells.length - 1; k++) {
          const mv = grid[cells[k]];
          if (!mv) continue;
          if (mv > maxMid) maxMid = mv;
          if (mv < minMid) minMid = mv;
        }
        if (kind === 'high') {
          for (let x = 1; x <= maxMid; x++) used |= ctx.bit(x);      /* v > maxMid */
        } else if (minMid <= N) {
          for (let x = minMid; x <= N; x++) used |= ctx.bit(x);      /* v < minMid */
        }
      }
    }
    return used;
  },
});
