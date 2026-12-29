// Tactical AI for Solo vs. AI mode — scores hacking, high ground, focus fire, and cover
import { hexDistance, getReachableHexes } from './hex.js';
import { getValidTargetsForAbility } from './engine.js';
import { computeAttackPreview } from './abilities.js';

function makeActionId() {
  return `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function chooseBestAiAction(state, gameData, aiTeam = 'red') {
  if (state.winner || state.activeTeam !== aiTeam) return null;

  const myUnits = state.units.filter((u) => u.alive && u.team === aiTeam && u.ap > 0);
  const enemies = state.units.filter((u) => u.alive && u.team !== aiTeam);
  if (myUnits.length === 0 || enemies.length === 0) {
    return {
      type: 'END_TURN',
      team: aiTeam,
      expectedRevision: state.revision,
      actionId: makeActionId()
    };
  }

  let bestScore = 0;
  let bestAction = null;

  for (const unit of myUnits) {
    // 1. Evaluate abilities
    for (const abId of unit.abilities) {
      const ability = gameData.abilities[abId];
      if (!ability || unit.ap < ability.apCost || (unit.cooldowns[abId] || 0) > 0) continue;
      const targets = getValidTargetsForAbility(state, unit, ability);

      for (const t of targets) {
        let score = 0;
        if (ability.effect === 'hack_node') {
          score = 88 + (t.node && t.node.owner && t.node.owner !== aiTeam ? 25 : 0);
        } else if (ability.effect === 'self_shield') {
          if (unit.shield <= 10 && unit.hp < unit.maxHp * 0.85) {
            score = 45;
          }
        } else if (ability.effect === 'direct_shot' || ability.effect === 'sniper_beam') {
          const preview = computeAttackPreview(state, unit, t.unit, ability);
          score = preview.damage * 1.9;
          if (preview.damage >= t.unit.hp + t.unit.shield) score += 75; // Finish off!
          if (preview.highGround) score += 12;
          if (!preview.inCover) score += 8;
        } else if (ability.effect === 'emp_strike') {
          const preview = computeAttackPreview(state, unit, t.unit, ability);
          score = preview.damage * 1.5 + Math.min(t.unit.shield, 35) * 1.2 + 28;
          if (preview.damage >= t.unit.hp + Math.max(0, t.unit.shield - 35)) score += 60;
        } else if (ability.effect === 'mortar_arc') {
          let totalDmg = 0;
          let kills = 0;
          for (const e of enemies) {
            const d = hexDistance(t, e);
            if (d === 0) {
              totalDmg += ability.damage;
              if (ability.damage >= e.hp + e.shield) kills++;
            } else if (d === 1) {
              totalDmg += ability.splashDamage || 18;
              if ((ability.splashDamage || 18) >= e.hp + e.shield) kills++;
            }
          }
          // Avoid friendly fire
          for (const ally of state.units) {
            if (ally.alive && ally.team === aiTeam && hexDistance(t, ally) <= 1) {
              totalDmg -= 40;
            }
          }
          score = totalDmg * 1.6 + kills * 65;
        }

        if (score > bestScore) {
          bestScore = score;
          bestAction = {
            type: 'ABILITY',
            team: aiTeam,
            unitId: unit.id,
            abilityId: abId,
            target: { col: t.col, row: t.row },
            expectedRevision: state.revision,
            actionId: makeActionId()
          };
        }
      }
    }

    // 2. Evaluate tactical movement
    const reachable = getReachableHexes(state, unit);
    const curElev = state.elevations[unit.row][unit.col];
    const unownedNodes = state.nodes.filter((n) => n.owner !== aiTeam);

    for (const tile of reachable.values()) {
      let score = 0;
      const elev = state.elevations[tile.row][tile.col];

      // Move toward nearest unowned node (especially drones & recon)
      if (unownedNodes.length > 0) {
        const curNodeDist = Math.min(...unownedNodes.map((n) => hexDistance(unit, n)));
        const nextNodeDist = Math.min(...unownedNodes.map((n) => hexDistance(tile, n)));
        const nodeWeight = unit.defId === 'vector' ? 24 : 14;
        score += (curNodeDist - nextNodeDist) * nodeWeight;
      }

      // Move toward preferred combat range of nearest enemy
      const curEnemyDist = Math.min(...enemies.map((e) => hexDistance(unit, e)));
      const nextEnemyDist = Math.min(...enemies.map((e) => hexDistance(tile, e)));
      const idealRange = unit.defId === 'aegis' ? 2 : unit.defId === 'arachnid' ? 4 : 3;
      const curDiff = Math.abs(curEnemyDist - idealRange);
      const nextDiff = Math.abs(nextEnemyDist - idealRange);
      score += (curDiff - nextDiff) * 16;

      // High ground bonus
      score += (elev - curElev) * 15;

      // Cover bonus (adjacent to barrier)
      const hasCover = state.barriers.some((b) => hexDistance(tile, b) === 1);
      if (hasCover) score += 11;

      if (score > bestScore && score > 12) {
        bestScore = score;
        bestAction = {
          type: 'MOVE',
          team: aiTeam,
          unitId: unit.id,
          to: { col: tile.col, row: tile.row },
          expectedRevision: state.revision,
          actionId: makeActionId()
        };
      }
    }
  }

  if (!bestAction) {
    return {
      type: 'END_TURN',
      team: aiTeam,
      expectedRevision: state.revision,
      actionId: makeActionId()
    };
  }
  return bestAction;
}
