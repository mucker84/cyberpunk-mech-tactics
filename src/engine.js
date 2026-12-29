// Pure deterministic game state engine (shared by Solo AI, Hot-Seat, and Online MP)
import { hexDistance, getReachableHexes, hexKey } from './hex.js';
import { ABILITY_EFFECTS } from './abilities.js';

export const RULESET_VERSION = 1;

export function createInitialState(gameData, mapId = 'obsidian_spire') {
  const map = gameData.maps[mapId];
  const units = [];

  for (const team of ['blue', 'red']) {
    map.spawns[team].forEach((spawn, idx) => {
      const def = gameData.units[spawn.unitId];
      units.push({
        id: `${team}_${def.id}_${idx}`,
        defId: def.id,
        team,
        name: def.name,
        role: def.role,
        shape: def.shape,
        scale: def.scale,
        flying: !!def.flying,
        col: spawn.col,
        row: spawn.row,
        hp: def.maxHp,
        maxHp: def.maxHp,
        shield: def.startShield,
        maxShield: def.maxShield,
        moveRange: def.moveRange,
        ap: def.maxAp,
        maxAp: def.maxAp,
        apPenalty: 0,
        abilities: [...def.abilities],
        cooldowns: {},
        alive: true
      });
    });
  }

  return {
    rulesetVersion: RULESET_VERSION,
    revision: 1,
    mapId: map.id,
    mapName: map.name,
    cols: map.cols,
    rows: map.rows,
    dataPointsToWin: map.dataPointsToWin,
    elevations: map.elevations.map((r) => [...r]),
    barriers: map.barriers.map((b) => ({ ...b })),
    nodes: map.nodes.map((n) => ({ ...n, owner: null })),
    units,
    activeTeam: 'blue',
    turn: 1,
    scores: { blue: 0, red: 0 },
    winner: null,
    winReason: null,
    appliedActionIds: [],
    log: [
      `Bitva v aréně ${map.name} zahájena. Ovládni datové uzly (${map.dataPointsToWin} b.) nebo znič nepřátelské mechy.`
    ]
  };
}

export function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

export function getValidTargetsForAbility(state, unit, ability) {
  const targets = [];
  if (!unit.alive || unit.ap < ability.apCost) return targets;
  if ((unit.cooldowns[ability.id] || 0) > 0) return targets;

  if (ability.targetType === 'self') {
    return [{ col: unit.col, row: unit.row, kind: 'self' }];
  }

  if (ability.targetType === 'node') {
    for (const n of state.nodes) {
      const d = hexDistance(unit, n);
      if (d >= ability.minRange && d <= ability.maxRange && n.owner !== unit.team) {
        targets.push({ col: n.col, row: n.row, kind: 'node', node: n });
      }
    }
    return targets;
  }

  if (ability.targetType === 'enemy') {
    for (const u of state.units) {
      if (!u.alive || u.team === unit.team) continue;
      const d = hexDistance(unit, u);
      if (d >= ability.minRange && d <= ability.maxRange) {
        targets.push({ col: u.col, row: u.row, kind: 'enemy', unit: u });
      }
    }
    return targets;
  }

  if (ability.targetType === 'empty_tile') {
    const blocked = new Set();
    for (const b of state.barriers) blocked.add(hexKey(b.col, b.row));
    for (const u of state.units) if (u.alive) blocked.add(hexKey(u.col, u.row));
    for (let r = 0; r < state.rows; r++) {
      for (let c = 0; c < state.cols; c++) {
        const d = hexDistance(unit, { col: c, row: r });
        if (d >= ability.minRange && d <= ability.maxRange && !blocked.has(hexKey(c, r))) {
          targets.push({ col: c, row: r, kind: 'tile' });
        }
      }
    }
    return targets;
  }

  if (ability.targetType === 'tile_or_enemy') {
    for (let r = 0; r < state.rows; r++) {
      for (let c = 0; c < state.cols; c++) {
        const d = hexDistance(unit, { col: c, row: r });
        if (d >= ability.minRange && d <= ability.maxRange) {
          targets.push({ col: c, row: r, kind: 'aoe' });
        }
      }
    }
    return targets;
  }

  return targets;
}

function checkVictory(next, events) {
  const blueAlive = next.units.some((u) => u.alive && u.team === 'blue');
  const redAlive = next.units.some((u) => u.alive && u.team === 'red');

  if (!blueAlive && !redAlive) {
    next.winner = 'draw';
    next.winReason = 'Obě jednotky byly zničeny.';
  } else if (!redAlive) {
    next.winner = 'blue';
    next.winReason = 'Všichni červení mechi zničeni!';
  } else if (!blueAlive) {
    next.winner = 'red';
    next.winReason = 'Všichni modří mechi zničeni!';
  } else if (next.scores.blue >= next.dataPointsToWin) {
    next.winner = 'blue';
    next.winReason = `Modrý tým ovládl síť (${next.scores.blue}/${next.dataPointsToWin} Data bodů)!`;
  } else if (next.scores.red >= next.dataPointsToWin) {
    next.winner = 'red';
    next.winReason = `Červený tým ovládl síť (${next.scores.red}/${next.dataPointsToWin} Data bodů)!`;
  }

  if (next.winner) {
    next.log.unshift(`VÍTĚZSTVÍ: ${next.winReason}`);
    events.push({ type: 'victory', winner: next.winner, reason: next.winReason });
  }
}

export function applyAction(state, action, gameData) {
  if (!action || !action.type) {
    return { ok: false, error: 'Neplatná akce.' };
  }

  // Idempotency: ignore already applied actionId
  if (action.actionId && state.appliedActionIds.includes(action.actionId)) {
    return { ok: true, duplicate: true, state, events: [] };
  }

  if (
    typeof action.expectedRevision === 'number' &&
    action.expectedRevision !== state.revision
  ) {
    return { ok: false, error: 'Zastaralá revize stavu.', conflict: true };
  }

  if (state.winner) {
    return { ok: false, error: 'Partie už skončila.' };
  }

  if (action.team && action.team !== state.activeTeam) {
    return { ok: false, error: 'Nejsi na tahu.' };
  }

  const next = cloneState(state);
  const events = [];

  if (action.type === 'MOVE') {
    const unit = next.units.find((u) => u.id === action.unitId && u.alive);
    if (!unit || unit.team !== next.activeTeam) {
      return { ok: false, error: 'Neplatná jednotka.' };
    }
    if (unit.ap < 1) {
      return { ok: false, error: 'Jednotka nemá dostatek AP na pohyb.' };
    }
    const reachable = getReachableHexes(next, unit);
    const key = hexKey(action.to.col, action.to.row);
    if (!reachable.has(key)) {
      return { ok: false, error: 'Cílové pole není v dosahu pohybu.' };
    }

    const from = { col: unit.col, row: unit.row };
    unit.col = action.to.col;
    unit.row = action.to.row;
    unit.ap -= 1;

    events.push({
      type: 'fx_move',
      unitId: unit.id,
      from,
      to: { col: unit.col, row: unit.row },
      teleport: false
    });
    next.log.unshift(`${unit.name} se přesunul na [${unit.col},${unit.row}].`);
  } else if (action.type === 'ABILITY') {
    const unit = next.units.find((u) => u.id === action.unitId && u.alive);
    if (!unit || unit.team !== next.activeTeam) {
      return { ok: false, error: 'Neplatná jednotka.' };
    }
    if (!unit.abilities.includes(action.abilityId)) {
      return { ok: false, error: 'Jednotka tuto schopnost nemá.' };
    }
    const ability = gameData.abilities[action.abilityId];
    if (!ability) return { ok: false, error: 'Neznámá schopnost.' };
    if (unit.ap < ability.apCost) {
      return { ok: false, error: 'Nedostatek AP.' };
    }
    if ((unit.cooldowns[ability.id] || 0) > 0) {
      return { ok: false, error: 'Schopnost se dobíjí.' };
    }

    const validTargets = getValidTargetsForAbility(next, unit, ability);
    const isValidTarget = validTargets.some(
      (t) => t.col === action.target.col && t.row === action.target.row
    );
    if (!isValidTarget) {
      return { ok: false, error: 'Neplatný cíl schopnosti.' };
    }

    const effectFn = ABILITY_EFFECTS[ability.effect];
    if (!effectFn) return { ok: false, error: 'Chybí efekt schopnosti.' };

    const result = effectFn(next, unit, action.target, ability, events);
    if (!result.ok) return result;

    unit.ap -= ability.apCost;
    if (ability.cooldown > 0) {
      unit.cooldowns[ability.id] = ability.cooldown;
    }
    if (result.log) next.log.unshift(result.log);
  } else if (action.type === 'END_TURN') {
    const nextTeam = next.activeTeam === 'blue' ? 'red' : 'blue';
    next.activeTeam = nextTeam;
    if (nextTeam === 'blue') {
      next.turn += 1;
    }

    // Score controlled network nodes at start of the new active team's turn
    const ownedNodes = next.nodes.filter((n) => n.owner === nextTeam).length;
    if (ownedNodes > 0) {
      next.scores[nextTeam] += ownedNodes;
      next.log.unshift(
        `${nextTeam === 'blue' ? 'Modrý' : 'Červený'} tým získal +${ownedNodes} Data bodů z ovládaných uzlů.`
      );
      events.push({ type: 'score_gain', team: nextTeam, amount: ownedNodes });
    }

    // Refresh AP & tick cooldowns for the new active team
    for (const u of next.units) {
      if (!u.alive || u.team !== nextTeam) continue;
      u.ap = Math.max(0, u.maxAp - (u.apPenalty || 0));
      u.apPenalty = 0;
      for (const abId of Object.keys(u.cooldowns)) {
        if (u.cooldowns[abId] > 0) u.cooldowns[abId] -= 1;
      }
    }

    events.push({ type: 'turn_start', team: nextTeam, turn: next.turn });
    next.log.unshift(
      `--- Tah ${next.turn}: na řadě je ${nextTeam === 'blue' ? 'MODRÝ TÝM' : 'ČERVENÝ TÝM'} ---`
    );
  } else {
    return { ok: false, error: `Neznámý typ akce: ${action.type}` };
  }

  checkVictory(next, events);

  next.revision += 1;
  if (action.actionId) {
    next.appliedActionIds.push(action.actionId);
    if (next.appliedActionIds.length > 64) {
      next.appliedActionIds.shift();
    }
  }
  if (next.log.length > 30) {
    next.log.length = 30;
  }

  return { ok: true, state: next, events };
}
