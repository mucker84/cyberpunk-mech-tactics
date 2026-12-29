import { createInitialState, applyAction, getValidTargetsForAbility } from './engine.js';
import { getReachableHexes, hexKey } from './hex.js';
import { computeAttackPreview } from './abilities.js';
import { chooseBestAiAction } from './ai.js';
import { TacticalRenderer } from './renderer.js';
import { RoomClient } from './net.js';
import { sfx } from './sfx.js';

const canvas = document.getElementById('gameCanvas');
const turnPill = document.getElementById('turnPill');
const scoreBlueEl = document.getElementById('scoreBlue');
const scoreRedEl = document.getElementById('scoreRed');
const netBadge = document.getElementById('netBadge');
const muteBtn = document.getElementById('muteBtn');
const menuBtn = document.getElementById('menuBtn');
const previewBanner = document.getElementById('previewBanner');
const logBox = document.getElementById('logBox');
const unitTitle = document.getElementById('unitTitle');
const unitStats = document.getElementById('unitStats');
const abilitiesBar = document.getElementById('abilitiesBar');
const endTurnBtn = document.getElementById('endTurnBtn');

const lobbyModal = document.getElementById('lobbyModal');
const btnSolo = document.getElementById('btnSolo');
const btnHotseat = document.getElementById('btnHotseat');
const btnCreateRoom = document.getElementById('btnCreateRoom');
const btnJoinRoom = document.getElementById('btnJoinRoom');
const roomCodeInput = document.getElementById('roomCodeInput');
const roomStatus = document.getElementById('roomStatus');

const victoryModal = document.getElementById('victoryModal');
const victoryTitle = document.getElementById('victoryTitle');
const victoryReason = document.getElementById('victoryReason');
const btnRematch = document.getElementById('btnRematch');

let gameData = null;
let state = null;
let mode = 'solo'; // 'solo' | 'hotseat' | 'online'
let localTeam = 'blue'; // in solo: 'blue', in online: 'blue'|'red', in hotseat: null (both)
let selectedUnitId = null;
let activeAbilityId = null;
let hoveredHex = null;
let aiRunning = false;
let busy = false;

const renderer = new TacticalRenderer(canvas);

const roomClient = new RoomClient({
  onStateUpdate(newState, events) {
    state = newState;
    if (events.length) {
      renderer.pushEvents(events, state);
      playEventSounds(events);
    }
    selectedUnitId = null;
    activeAbilityId = null;
    updateHud();
  },
  onStatusChange({ online, label }) {
    netBadge.textContent = label;
    netBadge.classList.toggle('online', !!online);
  }
});

function makeActionId() {
  return `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function canControlCurrentTurn() {
  if (!state || state.winner || aiRunning || busy) return false;
  if (mode === 'hotseat') return true;
  if (mode === 'solo') return state.activeTeam === 'blue';
  if (mode === 'online') return state.activeTeam === localTeam;
  return false;
}

function getSelectedUnit() {
  if (!state || !selectedUnitId) return null;
  return state.units.find((u) => u.id === selectedUnitId && u.alive) || null;
}

function playEventSounds(events) {
  for (const ev of events) {
    if (ev.type === 'fx_move') sfx.move();
    else if (ev.type === 'fx_beam') {
      if (ev.fx === 'emp_arc') sfx.emp();
      else sfx.laser();
    } else if (ev.type === 'fx_arc') sfx.mortar();
    else if (ev.type === 'fx_shield') sfx.shield();
    else if (ev.type === 'fx_hack') sfx.hack();
    else if (ev.type === 'damage') sfx.hit();
    else if (ev.type === 'turn_start') sfx.turn();
  }
}

async function dispatchAction(action) {
  if (!state || busy) return false;
  const expectedRevision = state.revision;
  const res = applyAction(state, { ...action, expectedRevision }, gameData);
  if (!res.ok) {
    showBanner(res.error || 'Akci nelze provést.');
    return false;
  }

  if (mode === 'online') {
    busy = true;
    try {
      const netRes = await roomClient.commitState(
        res.state,
        expectedRevision,
        action.actionId,
        res.events
      );
      if (!netRes.ok) {
        if (netRes.conflict && netRes.state) {
          state = netRes.state;
          showBanner('Stav byl aktualizován ze serveru.');
        } else {
          showBanner(netRes.error || 'Chyba synchronizace.');
        }
        updateHud();
        return false;
      }
      state = netRes.state;
    } finally {
      busy = false;
    }
  } else {
    state = res.state;
  }

  renderer.pushEvents(res.events, state);
  playEventSounds(res.events);

  if (action.type === 'ABILITY' || action.type === 'END_TURN') {
    activeAbilityId = null;
  }
  const sel = getSelectedUnit();
  if (!sel || sel.team !== state.activeTeam) {
    selectedUnitId = null;
    activeAbilityId = null;
  }

  updateHud();

  if (mode === 'solo' && !state.winner && state.activeTeam === 'red') {
    runAiTurn();
  }
  return true;
}

async function runAiTurn() {
  if (aiRunning) return;
  aiRunning = true;
  updateHud();

  try {
    let safety = 18;
    while (state && !state.winner && state.activeTeam === 'red' && safety-- > 0) {
      await new Promise((r) => setTimeout(r, 480));
      const action = chooseBestAiAction(state, gameData, 'red');
      if (!action) break;
      const res = applyAction(state, action, gameData);
      if (!res.ok) break;
      state = res.state;
      renderer.pushEvents(res.events, state);
      playEventSounds(res.events);
      updateHud();
      if (action.type === 'END_TURN') break;
    }
  } finally {
    aiRunning = false;
    updateHud();
  }
}

function showBanner(text) {
  if (!text) {
    previewBanner.classList.add('hidden');
    previewBanner.textContent = '';
    return;
  }
  previewBanner.textContent = text;
  previewBanner.classList.remove('hidden');
}

function updatePreviewBanner() {
  if (!state || !hoveredHex) {
    showBanner('');
    return;
  }
  const sel = getSelectedUnit();
  if (sel && activeAbilityId) {
    const ab = gameData.abilities[activeAbilityId];
    const valid = getValidTargetsForAbility(state, sel, ab);
    const hit = valid.find((t) => t.col === hoveredHex.col && t.row === hoveredHex.row);
    if (hit) {
      if (hit.unit && (ab.effect === 'direct_shot' || ab.effect === 'sniper_beam' || ab.effect === 'emp_strike')) {
        const p = computeAttackPreview(state, sel, hit.unit, ab);
        const tags = [];
        if (p.highGround) tags.push('+25 % VÝŠKA');
        if (p.inCover) tags.push('-30 % KRYT');
        if (p.apDrain) tags.push('-1 AP');
        showBanner(
          `${ab.name} → ${hit.unit.name}: ${p.damage} DMG${p.shieldShred ? ` + ${p.shieldShred} EMP štít` : ''}${tags.length ? ` (${tags.join(', ')})` : ''}`
        );
        return;
      }
      if (ab.effect === 'mortar_arc') {
        showBanner(`${ab.name} → [${hoveredHex.col},${hoveredHex.row}]: ${ab.damage} DMG střed + ${ab.splashDamage} DMG okolí (ignoruje krytí)`);
        return;
      }
      if (ab.effect === 'hack_node' && hit.node) {
        showBanner(`Hacknout ${hit.node.label} (1 AP) → +1 Data bod každé kolo`);
        return;
      }
      if (ab.effect === 'teleport_move') {
        showBanner(`${ab.name} → přesun na [${hoveredHex.col},${hoveredHex.row}] (${ab.apCost} AP)`);
        return;
      }
    }
  }

  const hoveredUnit = state.units.find(
    (u) => u.alive && u.col === hoveredHex.col && u.row === hoveredHex.row
  );
  if (hoveredUnit) {
    const elev = state.elevations[hoveredUnit.row][hoveredUnit.col];
    showBanner(
      `${hoveredUnit.name} (${hoveredUnit.team === 'blue' ? 'MODRÝ' : 'ČERVENÝ'}) · HP ${hoveredUnit.hp}/${hoveredUnit.maxHp} · Štít ${hoveredUnit.shield} · Výška ${elev}`
    );
    return;
  }
  showBanner('');
}

function updateHud() {
  if (!state) return;

  turnPill.textContent = `Tah ${state.turn} · ${state.activeTeam === 'blue' ? 'MODRÝ' : 'ČERVENÝ'}${aiRunning ? ' (AI...)' : ''}`;
  turnPill.className = `turn-pill ${state.activeTeam}`;

  scoreBlueEl.textContent = String(state.scores.blue);
  scoreRedEl.textContent = String(state.scores.red);

  endTurnBtn.disabled = !canControlCurrentTurn();

  const sel = getSelectedUnit();
  if (!sel) {
    unitTitle.textContent = canControlCurrentTurn()
      ? 'Vyber svého mecha'
      : mode === 'online'
      ? 'Čekání na tah soupeře…'
      : 'Tah AI…';
    unitTitle.className = `unit-title ${state.activeTeam}`;
    unitStats.textContent = canControlCurrentTurn()
      ? 'Klikni na jednotku, pak na azurové pole (pohyb) nebo zvol schopnost.'
      : 'Můžeš prohlížet jednotky a pole na mapě.';
    abilitiesBar.innerHTML = '';
  } else {
    const elev = state.elevations[sel.row][sel.col];
    unitTitle.textContent = `${sel.name} — ${sel.role}`;
    unitTitle.className = `unit-title ${sel.team}`;
    unitStats.innerHTML = `
      <span>❤️ HP <strong>${sel.hp}/${sel.maxHp}</strong></span>
      <span>🛡️ Štít <strong>${sel.shield}/${sel.maxShield}</strong></span>
      <span>⚡ AP <strong>${sel.ap}/${sel.maxAp}</strong></span>
      <span>⛰️ Výška <strong>${elev}</strong></span>
    `;

    abilitiesBar.innerHTML = '';
    const controllable = canControlCurrentTurn() && sel.team === state.activeTeam;
    for (const abId of sel.abilities) {
      const ab = gameData.abilities[abId];
      const cd = sel.cooldowns[abId] || 0;
      const validTargets = getValidTargetsForAbility(state, sel, ab);
      const disabled = !controllable || sel.ap < ab.apCost || cd > 0 || validTargets.length === 0;

      const btn = document.createElement('button');
      btn.className = `ability-btn${activeAbilityId === abId ? ' active' : ''}`;
      btn.disabled = disabled;
      btn.title = ab.desc;
      btn.innerHTML = `
        <span class="ab-name">${ab.icon} ${ab.name}</span>
        <span class="ab-meta">${cd > 0 ? `CD ${cd}t` : `${ab.apCost} AP`}${ab.damage ? ` · ${ab.damage} DMG` : ''}</span>
      `;
      btn.addEventListener('click', () => {
        if (ab.targetType === 'self') {
          dispatchAction({
            type: 'ABILITY',
            team: state.activeTeam,
            unitId: sel.id,
            abilityId: abId,
            target: { col: sel.col, row: sel.row },
            actionId: makeActionId()
          });
        } else {
          activeAbilityId = activeAbilityId === abId ? null : abId;
          sfx.select();
          updateHud();
        }
      });
      abilitiesBar.appendChild(btn);
    }
  }

  // Battle log
  logBox.innerHTML = state.log
    .slice(0, 8)
    .map((line) => `<div>${line}</div>`)
    .join('');

  // Victory overlay
  if (state.winner) {
    victoryTitle.textContent =
      state.winner === 'blue'
        ? '🏆 VÍTĚZSTVÍ MODRÉHO TÝMU'
        : state.winner === 'red'
        ? '🏆 VÍTĚZSTVÍ ČERVENÉHO TÝMU'
        : 'REMÍZA';
    victoryReason.textContent = state.winReason || '';
    victoryModal.classList.remove('hidden');
  } else {
    victoryModal.classList.add('hidden');
  }
}

function handleHexClick(hex) {
  if (!state || !hex) return;

  const clickedUnit = state.units.find(
    (u) => u.alive && u.col === hex.col && u.row === hex.row
  );
  const sel = getSelectedUnit();

  // 1. If ability targeting mode is active and user clicked a valid target -> commit ability
  if (sel && activeAbilityId && canControlCurrentTurn() && sel.team === state.activeTeam) {
    const ab = gameData.abilities[activeAbilityId];
    const valid = getValidTargetsForAbility(state, sel, ab);
    if (valid.some((t) => t.col === hex.col && t.row === hex.row)) {
      dispatchAction({
        type: 'ABILITY',
        team: state.activeTeam,
        unitId: sel.id,
        abilityId: activeAbilityId,
        target: { col: hex.col, row: hex.row },
        actionId: makeActionId()
      });
      return;
    }
  }

  // 2. Clicking own controllable unit -> select it
  if (clickedUnit && canControlCurrentTurn() && clickedUnit.team === state.activeTeam) {
    selectedUnitId = clickedUnit.id;
    activeAbilityId = null;
    sfx.select();
    updateHud();
    return;
  }

  // 3. If a unit is selected and user clicks a reachable empty hex -> move
  if (sel && !activeAbilityId && canControlCurrentTurn() && sel.team === state.activeTeam && sel.ap >= 1) {
    const reachable = getReachableHexes(state, sel);
    if (reachable.has(hexKey(hex.col, hex.row))) {
      dispatchAction({
        type: 'MOVE',
        team: state.activeTeam,
        unitId: sel.id,
        to: { col: hex.col, row: hex.row },
        actionId: makeActionId()
      });
      return;
    }
  }

  // 4. Otherwise inspect unit or deselect
  if (clickedUnit) {
    selectedUnitId = clickedUnit.id;
    activeAbilityId = null;
    sfx.select();
  } else {
    selectedUnitId = null;
    activeAbilityId = null;
  }
  updateHud();
}

function getCanvasPointer(ev) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ev.clientX - rect.left,
    y: ev.clientY - rect.top
  };
}

canvas.addEventListener('pointermove', (ev) => {
  const pt = getCanvasPointer(ev);
  hoveredHex = renderer.screenToHex(pt.x, pt.y);
  updatePreviewBanner();
});

canvas.addEventListener('pointerleave', () => {
  hoveredHex = null;
  showBanner('');
});

canvas.addEventListener('click', (ev) => {
  const pt = getCanvasPointer(ev);
  const hex = renderer.screenToHex(pt.x, pt.y);
  handleHexClick(hex);
});

endTurnBtn.addEventListener('click', () => {
  if (!canControlCurrentTurn()) return;
  dispatchAction({
    type: 'END_TURN',
    team: state.activeTeam,
    actionId: makeActionId()
  });
});

muteBtn.addEventListener('click', () => {
  sfx.muted = !sfx.muted;
  muteBtn.textContent = sfx.muted ? '🔇' : '🔊';
});

menuBtn.addEventListener('click', () => {
  lobbyModal.classList.remove('hidden');
});

btnRematch.addEventListener('click', () => {
  victoryModal.classList.add('hidden');
  lobbyModal.classList.remove('hidden');
});

function startNewLocalGame(selectedMode) {
  roomClient.disconnect();
  mode = selectedMode;
  localTeam = selectedMode === 'solo' ? 'blue' : null;
  state = createInitialState(gameData, 'obsidian_spire');
  selectedUnitId = state.units.find((u) => u.team === 'blue')?.id || null;
  activeAbilityId = null;
  aiRunning = false;
  netBadge.textContent = selectedMode === 'solo' ? 'Solo vs. AI' : 'Lokální 1v1';
  netBadge.classList.remove('online');
  lobbyModal.classList.add('hidden');
  updateHud();
}

btnSolo.addEventListener('click', () => startNewLocalGame('solo'));
btnHotseat.addEventListener('click', () => startNewLocalGame('hotseat'));

btnCreateRoom.addEventListener('click', async () => {
  roomStatus.textContent = 'Zakládám místnost…';
  try {
    const initial = createInitialState(gameData, 'obsidian_spire');
    const res = await roomClient.createRoom(initial);
    mode = 'online';
    localTeam = res.team;
    state = res.state;
    selectedUnitId = state.units.find((u) => u.team === 'blue')?.id || null;
    activeAbilityId = null;
    const shareUrl = `${window.location.origin}${window.location.pathname}?room=${res.roomCode}`;
    roomStatus.innerHTML = `Místnost <strong>${res.roomCode}</strong> založena! ${
      res.localFallback ? '(Lokální multi-tab režim — otevři odkaz v 2. záložce)' : ''
    }<br/><a href="${shareUrl}" target="_blank" style="color:var(--cyan)">${shareUrl}</a>`;
    updateHud();
    setTimeout(() => lobbyModal.classList.add('hidden'), 1400);
  } catch (err) {
    roomStatus.textContent = `Chyba: ${err.message}`;
  }
});

btnJoinRoom.addEventListener('click', async () => {
  const code = roomCodeInput.value.trim().toUpperCase();
  if (!code) {
    roomStatus.textContent = 'Zadej kód místnosti.';
    return;
  }
  roomStatus.textContent = `Připojuji se do ${code}…`;
  try {
    const res = await roomClient.joinRoom(code);
    mode = 'online';
    localTeam = res.team;
    state = res.state;
    selectedUnitId = state.units.find((u) => u.team === localTeam)?.id || null;
    activeAbilityId = null;
    roomStatus.textContent = '';
    lobbyModal.classList.add('hidden');
    updateHud();
  } catch (err) {
    roomStatus.textContent = `Chyba: ${err.message}`;
  }
});

window.addEventListener('resize', () => renderer.resize());

window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    activeAbilityId = null;
    updateHud();
  }
});

async function boot() {
  const [units, abilities, maps] = await Promise.all([
    fetch('./data/units.json').then((r) => r.json()),
    fetch('./data/abilities.json').then((r) => r.json()),
    fetch('./data/maps.json').then((r) => r.json())
  ]);
  gameData = { units, abilities, maps };
  state = createInitialState(gameData, 'obsidian_spire');
  updateHud();

  // Auto-fill ?room=XXXX invite link
  const params = new URLSearchParams(window.location.search);
  const inviteCode = params.get('room');
  if (inviteCode) {
    roomCodeInput.value = inviteCode.toUpperCase();
    roomStatus.textContent = `Pozvánka do místnosti ${inviteCode.toUpperCase()} — klikni na Připojit.`;
  }

  let lastTs = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;

    if (state) {
      const sel = getSelectedUnit();
      const canAct = canControlCurrentTurn() && sel && sel.team === state.activeTeam;
      const reachable =
        canAct && !activeAbilityId && sel.ap >= 1 ? getReachableHexes(state, sel) : new Map();
      const activeAbility =
        canAct && activeAbilityId ? gameData.abilities[activeAbilityId] : null;
      const validTargets =
        activeAbility ? getValidTargetsForAbility(state, sel, activeAbility) : [];

      renderer.render(dt, state, {
        selectedUnit: sel,
        reachable,
        activeAbility,
        validTargets,
        hoveredHex
      });
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

boot();
