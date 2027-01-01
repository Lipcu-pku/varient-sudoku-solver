/*
 * solver-worker.js — background thread for the sudoku solver.
 *
 * Loads sudoku-core.js into a Worker context so a `findSolutions` call can
 * grind on the CPU without blocking the UI. sudoku.js posts one message per
 * solve request (tagged with an incrementing id) and expects one response
 * back. To cancel an in-flight solve, the main thread terminates this
 * worker and spawns a new one — that's the only way to preempt a running
 * JS turn since Workers are single-threaded internally.
 *
 * Two request modes:
 *   mode 'all' (default) — SudokuCore.findSolutions: enumerate up to 200
 *                          solutions for the Solve / Pencilmarks views.
 *   mode 'determined'    — SudokuCore.findDetermined: which cells are forced
 *                          in every solution. Emits progress messages
 *                          ({ id, mode, progress }) before the final result.
 *   The final response always carries the request's `mode`, so the main
 *   thread can ignore a result whose mode no longer matches the UI.
 */
/* Keep this list in sync with index.html — every constraint plugin the UI
   knows about must load here too, otherwise the solver runs on this thread
   without the constraint and returns "solutions" that violate it (silent
   correctness bug). */
importScripts(
  'constraints/registry.js',
  'constraints/renban.js',
  'constraints/palindrome.js',
  'constraints/entropic.js',
  'constraints/parity-line.js',
  'constraints/arrow.js',
  'constraints/quadruple.js',
  'constraints/little-killer.js',
  'constraints/index-cells.js',
  'constraints/hitpoint-arrow.js',
  'constraints/same-arrow.js',
  'constraints/extra-region.js',
  'constraints/disjoint.js',
  'constraints/slow-thermo.js',
  'constraints/between.js',
  'constraints/lockout.js',
  'constraints/sequence.js',
  'constraints/extreme-ends.js',
  'constraints/xsums.js',
  'constraints/count-circle.js',
  'sudoku-core.js'
);

/* The determined-cell analysis has NO time budget: it runs until every cell
   is classified. While it runs it streams progress snapshots (the cells that
   agree across the solutions found so far, search nodes, phase, verification
   progress); the main thread draws them live. Cancelling is done by
   terminating the worker (any edit or mode change does that), like the normal
   solver. */
self.onmessage = function (e) {
  const { id, puzzle, mode } = e.data;
  const t0 = performance.now();
  const reqMode = mode === 'determined' ? 'determined' : 'all';
  try {
    if (reqMode === 'determined') {
      const result = self.SudokuCore.findDetermined(puzzle, {
        onProgress: (p) => {
          try { self.postMessage({ id, mode: 'determined', progress: p }); } catch (_) {}
        },
      });
      const dt = (performance.now() - t0) | 0;
      self.postMessage({ id, mode: 'determined', dt, result });
    } else {
      const found = self.SudokuCore.findSolutions(puzzle);
      const dt = (performance.now() - t0) | 0;
      self.postMessage({
        id,
        mode: 'all',
        dt,
        solutions:      found.solutions,
        reachedCap:     !!found.reachedCap,
        invalidRegions: !!found.invalidRegions,
        customTimeout:  !!found.customTimeout,
      });
    }
  } catch (err) {
    self.postMessage({ id, mode: reqMode, error: String(err && err.stack || err) });
  }
};
