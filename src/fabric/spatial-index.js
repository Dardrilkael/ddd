/**
 * Exact 3D k-nearest-neighbour lookup over a flat XYZ position buffer.
 *
 * A balanced kd-tree keeps preprocessing near O(n log n) and prunes the
 * search to nearby branches. Results are sorted by squared distance, with
 * original candidate order used as a stable tie-breaker.
 */
export function createNearestVertexIndex(positions, candidates) {
  if (!positions || typeof positions.length !== 'number' || positions.length % 3 !== 0) {
    throw new TypeError('positions must be a flat XYZ array');
  }
  const pointCount = positions.length / 3;
  const ids = Array.from(candidates);
  const order = new Map();
  ids.forEach((id, rank) => {
    if (!Number.isInteger(id) || id < 0 || id >= pointCount) {
      throw new RangeError('candidate vertex index is out of range: ' + id);
    }
    if (order.has(id)) throw new Error('candidate vertex indices must be unique');
    const offset = id * 3;
    if (![positions[offset], positions[offset + 1], positions[offset + 2]].every(Number.isFinite)) {
      throw new TypeError('candidate vertex coordinates must be finite');
    }
    order.set(id, rank);
  });
  const compare = (a, b, axis) => {
    const delta = positions[a * 3 + axis] - positions[b * 3 + axis];
    return delta || a - b;
  };
  const swap = (a, b) => {
    const value = ids[a];
    ids[a] = ids[b];
    ids[b] = value;
  };
  const select = (middle, start, end, axis) => {
    let left = start, right = end - 1;
    while (left < right) {
      const pivot = ids[(left + right) >>> 1];
      let i = left, j = right;
      while (i <= j) {
        while (compare(ids[i], pivot, axis) < 0) i++;
        while (compare(ids[j], pivot, axis) > 0) j--;
        if (i <= j) {
          swap(i, j);
          i++;
          j--;
        }
      }
      if (middle <= j) right = j;
      else if (middle >= i) left = i;
      else break;
    }
  };
  const build = (start, end, depth) => {
    if (start >= end) return null;
    const axis = depth % 3;
    const middle = (start + end) >>> 1;
    select(middle, start, end, axis);
    return {
      id: ids[middle],
      axis,
      left: build(start, middle, depth + 1),
      right: build(middle + 1, end, depth + 1)
    };
  };
  const root = build(0, ids.length, 0);
  function nearest(x, y, z, count = 12) {
    if (![x, y, z].every(Number.isFinite)) throw new TypeError('query point must be finite');
    if (!Number.isInteger(count) || count < 1) throw new RangeError('count must be a positive integer');
    const result = [];
    const visit = node => {
      if (!node) return;
      const offset = node.id * 3;
      const dx = positions[offset] - x;
      const dy = positions[offset + 1] - y;
      const dz = positions[offset + 2] - z;
      const distanceSquared = dx * dx + dy * dy + dz * dz;
      let at = result.length;
      while (at > 0) {
        const previous = result[at - 1];
        if (previous.distanceSquared < distanceSquared
            || (previous.distanceSquared === distanceSquared
              && order.get(previous.index) < order.get(node.id))) break;
        at--;
      }
      if (at < count) {
        result.splice(at, 0, {index: node.id, distanceSquared});
        if (result.length > count) result.pop();
      }
      const delta = (node.axis === 0 ? x : node.axis === 1 ? y : z)
        - positions[offset + node.axis];
      const near = delta < 0 ? node.left : node.right;
      const far = delta < 0 ? node.right : node.left;
      visit(near);
      const limit = result.length < count ? Infinity : result[result.length - 1].distanceSquared;
      if (delta * delta <= limit) visit(far);
    };
    visit(root);
    return result;
  }
  return {size: ids.length, nearest};
}
