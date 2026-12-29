// Odd-r offset hex grid utilities + isometric projection

export function offsetToCube(col, row) {
  const x = col - ((row - (row & 1)) >> 1);
  const z = row;
  const y = -x - z;
  return { x, y, z };
}

export function hexDistance(a, b) {
  const ca = offsetToCube(a.col, a.row);
  const cb = offsetToCube(b.col, b.row);
  return Math.max(
    Math.abs(ca.x - cb.x),
    Math.abs(ca.y - cb.y),
    Math.abs(ca.z - cb.z)
  );
}

export function hexKey(col, row) {
  return `${col},${row}`;
}

export function getNeighbors(col, row, cols, rows) {
  const evenDirs = [
    [1, 0],
    [0, -1],
    [-1, -1],
    [-1, 0],
    [-1, 1],
    [0, 1]
  ];
  const oddDirs = [
    [1, 0],
    [1, -1],
    [0, -1],
    [-1, 0],
    [0, 1],
    [1, 1]
  ];
  const dirs = (row & 1) === 0 ? evenDirs : oddDirs;
  const result = [];
  for (const [dc, dr] of dirs) {
    const nc = col + dc;
    const nr = row + dr;
    if (nc >= 0 && nc < cols && nr >= 0 && nr < rows) {
      result.push({ col: nc, row: nr });
    }
  }
  return result;
}

export function getReachableHexes(state, unit) {
  const { cols, rows, elevations, barriers, units } = state;
  const maxSteps = unit.moveRange;
  const blocked = new Set();
  for (const b of barriers) blocked.add(hexKey(b.col, b.row));
  for (const u of units) {
    if (u.alive && u.id !== unit.id) {
      blocked.add(hexKey(u.col, u.row));
    }
  }

  const startKey = hexKey(unit.col, unit.row);
  const visited = new Map();
  visited.set(startKey, { col: unit.col, row: unit.row, dist: 0, parent: null });
  const queue = [{ col: unit.col, row: unit.row, dist: 0 }];

  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur.dist >= maxSteps) continue;
    const curElev = elevations[cur.row][cur.col];

    for (const nb of getNeighbors(cur.col, cur.row, cols, rows)) {
      const k = hexKey(nb.col, nb.row);
      if (visited.has(k) || blocked.has(k)) continue;
      const nbElev = elevations[nb.row][nb.col];
      if (!unit.flying && Math.abs(nbElev - curElev) > 1) continue;

      const nextNode = { col: nb.col, row: nb.row, dist: cur.dist + 1, parent: cur };
      visited.set(k, nextNode);
      queue.push(nextNode);
    }
  }

  visited.delete(startKey);
  return visited;
}

// Isometric-squashed pointy-top hex projection for 2.5D tactical view
export function hexToScreen(col, row, elev, layout) {
  const { hexRadius, isoY, elevStep, originX, originY } = layout;
  const hexW = Math.sqrt(3) * hexRadius;
  const hexH = 1.5 * hexRadius * isoY;
  const x = originX + col * hexW + (row & 1 ? hexW / 2 : 0);
  const y = originY + row * hexH - elev * elevStep;
  return { x, y };
}

export function getHexPolygon(cx, cy, hexRadius, isoY) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    pts.push({
      x: cx + hexRadius * Math.cos(angle),
      y: cy + hexRadius * Math.sin(angle) * isoY
    });
  }
  return pts;
}

export function pointInPolygon(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y;
    const xj = pts[j].x, yj = pts[j].y;
    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
