// Rectangular Hungarian assignment: each target needs a distinct candidate.
function findBestTargetAssignment(candidates, targetCount) {
  const count = candidates.length;
  if (!targetCount || count < targetCount) return null;

  function solve(excludedTarget = -1, excludedBox = -1) {
    // Row/column zero is a sentinel for the start of each augmenting path.
    const rowCost = new Float64Array(targetCount + 1);
    const colCost = new Float64Array(count + 1);
    const owner = new Int32Array(count + 1);
    const previous = new Int32Array(count + 1);
    for (let row = 1; row <= targetCount; row++) {
      owner[0] = row;
      const slack = new Float64Array(count + 1).fill(Infinity);
      const used = new Uint8Array(count + 1);
      let col = 0;
      do {
        used[col] = 1;
        const current = owner[col];
        let delta = Infinity;
        let next = 0;
        for (let j = 1; j <= count; j++) {
          if (used[j]) continue;
          const score = candidates[j - 1].scores[current - 1];
          if (Number.isFinite(score) && !(current - 1 === excludedTarget && j - 1 === excludedBox)) {
            const cost = -score - rowCost[current] - colCost[j];
            if (cost < slack[j]) {
              slack[j] = cost;
              previous[j] = col;
            }
          }
          if (slack[j] < delta) {
            delta = slack[j];
            next = j;
          }
        }
        if (!Number.isFinite(delta)) return null;
        for (let j = 0; j <= count; j++) {
          if (used[j]) {
            rowCost[owner[j]] += delta;
            colCost[j] -= delta;
          } else {
            slack[j] -= delta;
          }
        }
        col = next;
      } while (owner[col]);

      while (col) {
        owner[col] = owner[previous[col]];
        col = previous[col];
      }
    }
    const assignments = new Array(targetCount);
    for (let j = 1; j <= count; j++) {
      if (owner[j]) assignments[owner[j] - 1] = j - 1;
    }
    const score = assignments.reduce((sum, box, target) => sum + candidates[box].scores[target], 0);
    return { assignments, score };
  }

  const best = solve();
  if (!best) return null;
  // Every other assignment omits at least one edge of the best assignment.
  let second = -Infinity;
  for (const [target, box] of best.assignments.entries()) {
    const alternative = solve(target, box);
    if (alternative) second = Math.max(second, alternative.score);
  }
  return { ...best, margin: best.score - second };
}
