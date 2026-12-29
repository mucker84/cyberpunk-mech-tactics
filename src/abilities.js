// Ability & Effect Registry — data-driven logic decoupled from JSON stats
import { hexDistance, getNeighbors } from './hex.js';

export function hasCoverAgainst(state, defender, attacker) {
  const distAD = hexDistance(attacker, defender);
  for (const b of state.barriers) {
    if (hexDistance(defender, b) === 1 && hexDistance(attacker, b) <= distAD) {
      return true;
    }
  }
  return false;
}

export function computeAttackPreview(state, attacker, targetUnit, ability) {
  const attackerElev = state.elevations[attacker.row][attacker.col];
  const targetElev = state.elevations[targetUnit.row][targetUnit.col];
  const highGround = attackerElev > targetElev;
  let inCover = hasCoverAgainst(state, targetUnit, attacker);

  if (ability.effect === 'mortar_arc') {
    inCover = false;
  } else if (ability.ignoreCoverOnHighGround && highGround) {
    inCover = false;
  }

  let dmg = ability.damage || 0;
  if (highGround) dmg = Math.round(dmg * 1.25);
  if (inCover) dmg = Math.round(dmg * 0.7);

  const shieldShred = ability.shieldShred || 0;
  return {
    damage: dmg,
    shieldShred,
    highGround,
    inCover,
    apDrain: ability.apDrain || 0
  };
}

function applyDamageToUnit(unit, rawDamage, shieldShred = 0) {
  let shredActual = 0;
  if (shieldShred > 0 && unit.shield > 0) {
    shredActual = Math.min(unit.shield, shieldShred);
    unit.shield -= shredActual;
  }

  const shieldAbsorbed = Math.min(unit.shield, rawDamage);
  unit.shield -= shieldAbsorbed;
  const hpDamage = rawDamage - shieldAbsorbed;
  unit.hp = Math.max(0, unit.hp - hpDamage);
  const killed = unit.hp <= 0;
  if (killed) {
    unit.alive = false;
    unit.ap = 0;
  }
  return { shieldAbsorbed: shieldAbsorbed + shredActual, hpDamage, killed };
}

export const ABILITY_EFFECTS = {
  direct_shot(state, attacker, target, ability, events) {
    const defender = state.units.find(
      (u) => u.alive && u.col === target.col && u.row === target.row && u.team !== attacker.team
    );
    if (!defender) return { ok: false, error: 'Žádný nepřátelský cíl.' };

    const preview = computeAttackPreview(state, attacker, defender, ability);
    const res = applyDamageToUnit(defender, preview.damage);
    events.push({
      type: 'fx_beam',
      fx: ability.fx,
      from: { col: attacker.col, row: attacker.row },
      to: { col: defender.col, row: defender.row }
    });
    events.push({
      type: 'damage',
      targetId: defender.id,
      col: defender.col,
      row: defender.row,
      amount: preview.damage,
      shieldAbsorbed: res.shieldAbsorbed,
      hpDamage: res.hpDamage,
      highGround: preview.highGround,
      inCover: preview.inCover,
      killed: res.killed
    });
    return {
      ok: true,
      log: `${attacker.name} → ${ability.name} na ${defender.name} (-${preview.damage}${preview.highGround ? ' VÝŠKA' : ''}${preview.inCover ? ' KRYT' : ''})${res.killed ? ' [ZNIČEN]' : ''}`
    };
  },

  sniper_beam(state, attacker, target, ability, events) {
    return ABILITY_EFFECTS.direct_shot(state, attacker, target, ability, events);
  },

  self_shield(state, attacker, _target, ability, events) {
    const before = attacker.shield;
    attacker.shield = Math.min(attacker.maxShield, attacker.shield + (ability.shieldGain || 30));
    const gained = attacker.shield - before;
    events.push({
      type: 'fx_shield',
      unitId: attacker.id,
      col: attacker.col,
      row: attacker.row,
      amount: gained
    });
    return {
      ok: true,
      log: `${attacker.name} aktivoval ${ability.name} (+${gained} štít)`
    };
  },

  mortar_arc(state, attacker, target, ability, events) {
    const attackerElev = state.elevations[attacker.row][attacker.col];
    const targetElev = state.elevations[target.row][target.col];
    const highGround = attackerElev > targetElev;

    events.push({
      type: 'fx_arc',
      fx: ability.fx,
      from: { col: attacker.col, row: attacker.row },
      to: { col: target.col, row: target.row }
    });

    const hitLogs = [];
    const centerUnit = state.units.find(
      (u) => u.alive && u.col === target.col && u.row === target.row
    );
    if (centerUnit) {
      const dmg = highGround ? Math.round(ability.damage * 1.25) : ability.damage;
      const res = applyDamageToUnit(centerUnit, dmg);
      events.push({
        type: 'damage',
        targetId: centerUnit.id,
        col: centerUnit.col,
        row: centerUnit.row,
        amount: dmg,
        shieldAbsorbed: res.shieldAbsorbed,
        hpDamage: res.hpDamage,
        highGround,
        inCover: false,
        killed: res.killed
      });
      hitLogs.push(`${centerUnit.name} (-${dmg}${res.killed ? ' ZNIČEN' : ''})`);
    }

    const neighbors = getNeighbors(target.col, target.row, state.cols, state.rows);
    for (const nb of neighbors) {
      const u = state.units.find((x) => x.alive && x.col === nb.col && x.row === nb.row);
      if (u && u.id !== attacker.id) {
        const splash = ability.splashDamage || 15;
        const res = applyDamageToUnit(u, splash);
        events.push({
          type: 'damage',
          targetId: u.id,
          col: u.col,
          row: u.row,
          amount: splash,
          shieldAbsorbed: res.shieldAbsorbed,
          hpDamage: res.hpDamage,
          highGround: false,
          inCover: false,
          killed: res.killed
        });
        hitLogs.push(`${u.name} (-${splash} splash)`);
      }
    }

    return {
      ok: true,
      log:
        hitLogs.length > 0
          ? `${attacker.name} vypálil ${ability.name}: ${hitLogs.join(', ')}`
          : `${attacker.name} vypálil ${ability.name} na [${target.col},${target.row}] (mimo cíl)`
    };
  },

  emp_strike(state, attacker, target, ability, events) {
    const defender = state.units.find(
      (u) => u.alive && u.col === target.col && u.row === target.row && u.team !== attacker.team
    );
    if (!defender) return { ok: false, error: 'Žádný nepřátelský cíl.' };

    const preview = computeAttackPreview(state, attacker, defender, ability);
    const res = applyDamageToUnit(defender, preview.damage, preview.shieldShred);
    if (defender.alive && ability.apDrain) {
      defender.apPenalty = (defender.apPenalty || 0) + ability.apDrain;
    }
    events.push({
      type: 'fx_beam',
      fx: ability.fx,
      from: { col: attacker.col, row: attacker.row },
      to: { col: defender.col, row: defender.row }
    });
    events.push({
      type: 'damage',
      targetId: defender.id,
      col: defender.col,
      row: defender.row,
      amount: preview.damage,
      shieldAbsorbed: res.shieldAbsorbed,
      hpDamage: res.hpDamage,
      emp: true,
      killed: res.killed
    });
    return {
      ok: true,
      log: `${attacker.name} → EMP na ${defender.name} (-${preview.damage} HP, -${res.shieldAbsorbed} štít, -1 AP)`
    };
  },

  teleport_move(state, attacker, target, ability, events) {
    const occupied =
      state.barriers.some((b) => b.col === target.col && b.row === target.row) ||
      state.units.some((u) => u.alive && u.col === target.col && u.row === target.row);
    if (occupied) return { ok: false, error: 'Pole je obsazené.' };

    const from = { col: attacker.col, row: attacker.row };
    attacker.col = target.col;
    attacker.row = target.row;
    events.push({
      type: 'fx_move',
      unitId: attacker.id,
      from,
      to: { col: target.col, row: target.row },
      teleport: true
    });
    return {
      ok: true,
      log: `${attacker.name} provedl ${ability.name} na [${target.col},${target.row}]`
    };
  },

  hack_node(state, attacker, target, _ability, events) {
    const node = state.nodes.find((n) => n.col === target.col && n.row === target.row);
    if (!node) return { ok: false, error: 'Na tomto poli není datový uzel.' };
    if (node.owner === attacker.team) {
      return { ok: false, error: 'Tento uzel už ovládáš.' };
    }

    node.owner = attacker.team;
    events.push({
      type: 'fx_hack',
      from: { col: attacker.col, row: attacker.row },
      to: { col: node.col, row: node.row },
      team: attacker.team,
      nodeId: node.id
    });
    return {
      ok: true,
      log: `${attacker.name} hacknul ${node.label} pro tým ${attacker.team === 'blue' ? 'MODRÝ' : 'ČERVENÝ'}!`
    };
  }
};
