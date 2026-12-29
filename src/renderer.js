// 2.5D Isometric Cyberpunk Canvas Renderer
import { hexToScreen, getHexPolygon, pointInPolygon, hexKey } from './hex.js';

const TEAM_COLORS = {
  blue: {
    main: '#00f0ff',
    glow: 'rgba(0, 240, 255, 0.55)',
    dark: '#0a3a52',
    body: '#1e354d',
    accent: '#48f7ff'
  },
  red: {
    main: '#ff2a85',
    glow: 'rgba(255, 42, 133, 0.55)',
    dark: '#4d1130',
    body: '#3e1e36',
    accent: '#ff6ab0'
  }
};

export class TacticalRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.layout = {
      hexRadius: 42,
      isoY: 0.62,
      elevStep: 18,
      originX: 120,
      originY: 120
    };
    this.effects = [];
    this.floatingTexts = [];
    this.time = 0;
    this.tilePolys = []; // sorted front-to-back for hit testing
    this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(320, rect.width);
    this.height = Math.max(260, rect.height);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  computeLayout(state) {
    const cols = state.cols;
    const rows = state.rows;
    const isoY = 0.6;
    const padX = Math.max(28, this.width * 0.06);
    const padTop = Math.max(66, this.height * 0.14);
    const padBot = Math.max(46, this.height * 0.12);

    const availW = this.width - padX * 2;
    const availH = this.height - padTop - padBot;

    const rFromW = availW / ((cols + 0.5) * Math.sqrt(3));
    const rFromH = availH / ((rows * 1.5 + 0.5) * isoY + 1.2);
    const hexRadius = Math.max(20, Math.min(54, Math.min(rFromW, rFromH)));
    const elevStep = Math.round(hexRadius * 0.42);

    const gridW = (cols + 0.5) * Math.sqrt(3) * hexRadius;
    const gridH = (rows * 1.5 + 0.5) * hexRadius * isoY;

    this.layout = {
      hexRadius,
      isoY,
      elevStep,
      originX: (this.width - gridW) / 2 + (Math.sqrt(3) * hexRadius) / 2,
      originY: (this.height - gridH) / 2 + hexRadius * isoY + elevStep * 0.7
    };
  }

  screenToHex(px, py) {
    // Hit test from front-most (highest row, highest elev) to back-most
    for (let i = this.tilePolys.length - 1; i >= 0; i--) {
      const item = this.tilePolys[i];
      if (pointInPolygon(px, py, item.pts)) {
        return { col: item.col, row: item.row };
      }
    }
    return null;
  }

  pushEvents(events, state) {
    for (const ev of events) {
      if (ev.type === 'fx_beam') {
        this.effects.push({ ...ev, t: 0, dur: 0.45 });
      } else if (ev.type === 'fx_arc') {
        this.effects.push({ ...ev, t: 0, dur: 0.65 });
      } else if (ev.type === 'fx_shield' || ev.type === 'fx_hack') {
        this.effects.push({ ...ev, t: 0, dur: 0.65 });
      } else if (ev.type === 'damage') {
        const elev = state.elevations[ev.row]?.[ev.col] ?? 0;
        const pos = hexToScreen(ev.col, ev.row, elev, this.layout);
        const label = ev.killed
          ? `-${ev.amount} ZNIČEN!`
          : `-${ev.amount}${ev.highGround ? ' ↑' : ''}${ev.emp ? ' EMP' : ''}`;
        this.floatingTexts.push({
          x: pos.x,
          y: pos.y - 34,
          text: label,
          color: ev.killed ? '#ff3b7f' : ev.emp ? '#ffe066' : '#ff9f43',
          t: 0,
          dur: 1.2
        });
      }
    }
  }

  render(dt, state, uiState) {
    this.time += dt;
    this.computeLayout(state);
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    this.drawBackdrop(ctx);

    const reachableSet = uiState.reachable || new Map();
    const targetSet = new Set(
      (uiState.validTargets || []).map((t) => hexKey(t.col, t.row))
    );
    const hovered = uiState.hoveredHex;
    const selectedUnit = uiState.selectedUnit;

    // 1. Draw network data tethers between nodes (underlay glow)
    this.drawNodeTethers(ctx, state);

    // 2. Draw hex pillars row by row (painter's algorithm)
    this.tilePolys = [];
    for (let r = 0; r < state.rows; r++) {
      for (let c = 0; c < state.cols; c++) {
        const elev = state.elevations[r][c];
        const center = hexToScreen(c, r, elev, this.layout);
        const pts = getHexPolygon(center.x, center.y, this.layout.hexRadius - 1.5, this.layout.isoY);
        this.tilePolys.push({ col: c, row: r, pts, center, elev });

        const key = hexKey(c, r);
        const isReachable = reachableSet.has(key);
        const isTarget = targetSet.has(key);
        const isHovered = hovered && hovered.col === c && hovered.row === r;
        const isSelectedTile = selectedUnit && selectedUnit.col === c && selectedUnit.row === r;

        this.drawHexPillar(ctx, pts, elev, {
          isReachable,
          isTarget,
          isHovered,
          isSelectedTile,
          abilityMode: !!uiState.activeAbility
        });

        // Node on this tile
        const node = state.nodes.find((n) => n.col === c && n.row === r);
        if (node) {
          this.drawNetworkNode(ctx, center, node);
        }

        // Barrier on this tile
        const barrier = state.barriers.find((b) => b.col === c && b.row === r);
        if (barrier) {
          this.drawBarrier(ctx, center);
        }

        // Unit on this tile
        const unit = state.units.find((u) => u.alive && u.col === c && u.row === r);
        if (unit) {
          const isSel = selectedUnit && selectedUnit.id === unit.id;
          this.drawUnit(ctx, center, unit, isSel, state.activeTeam);
        }
      }
    }

    // 3. Draw targeting preview line / parabolic arc
    if (selectedUnit && uiState.activeAbility && hovered) {
      const k = hexKey(hovered.col, hovered.row);
      if (targetSet.has(k)) {
        this.drawTargetPreview(ctx, state, selectedUnit, hovered, uiState.activeAbility);
      }
    }

    // 4. Draw active transient FX
    this.updateAndDrawEffects(ctx, dt, state);
    this.updateAndDrawFloatingTexts(ctx, dt);
  }

  drawBackdrop(ctx) {
    const grad = ctx.createRadialGradient(
      this.width * 0.5,
      this.height * 0.25,
      30,
      this.width * 0.5,
      this.height * 0.55,
      Math.max(this.width, this.height) * 0.75
    );
    grad.addColorStop(0, '#0f1c36');
    grad.addColorStop(0.55, '#080e1d');
    grad.addColorStop(1, '#040711');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.width, this.height);

    // Subtle cyberpunk wireframe monoliths in background
    ctx.save();
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.065)';
    ctx.lineWidth = 1;
    const count = 9;
    for (let i = 0; i < count; i++) {
      const bw = 36 + (i % 3) * 24;
      const bh = 80 + ((i * 37) % 130);
      const bx = (this.width / count) * i + 12;
      const by = 0;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.beginPath();
      ctx.moveTo(bx + bw * 0.5, by);
      ctx.lineTo(bx + bw * 0.5, by + bh);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawNodeTethers(ctx, state) {
    if (state.nodes.length < 2) return;
    ctx.save();
    for (let i = 0; i < state.nodes.length - 1; i++) {
      const a = state.nodes[i];
      const b = state.nodes[i + 1];
      const pa = hexToScreen(a.col, a.row, state.elevations[a.row][a.col], this.layout);
      const pb = hexToScreen(b.col, b.row, state.elevations[b.row][b.col], this.layout);
      const color =
        a.owner && a.owner === b.owner
          ? TEAM_COLORS[a.owner].main
          : 'rgba(255, 190, 70, 0.45)';
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 6]);
      ctx.lineDashOffset = -this.time * 24;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawHexPillar(ctx, pts, elev, flags) {
    const depth = 12 + elev * this.layout.elevStep;

    // Extruded front walls (indices 0->1, 1->2, 2->3)
    const wallPairs = [
      [0, 1, '#0d1629'],
      [1, 2, '#0a1222'],
      [2, 3, '#111d36']
    ];
    for (const [i1, i2, fill] of wallPairs) {
      ctx.beginPath();
      ctx.moveTo(pts[i1].x, pts[i1].y);
      ctx.lineTo(pts[i2].x, pts[i2].y);
      ctx.lineTo(pts[i2].x, pts[i2].y + depth);
      ctx.lineTo(pts[i1].x, pts[i1].y + depth);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0, 210, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Top face
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 6; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();

    const baseFill = elev === 2 ? '#1a2b4a' : elev === 1 ? '#132038' : '#0d172a';
    ctx.fillStyle = baseFill;
    ctx.fill();

    // Tactical highlight overlays
    if (flags.isReachable) {
      ctx.fillStyle = 'rgba(0, 240, 255, 0.22)';
      ctx.fill();
    }
    if (flags.isTarget) {
      ctx.fillStyle = flags.abilityMode
        ? 'rgba(255, 70, 130, 0.32)'
        : 'rgba(255, 190, 60, 0.26)';
      ctx.fill();
    }
    if (flags.isSelectedTile) {
      ctx.fillStyle = 'rgba(0, 240, 255, 0.34)';
      ctx.fill();
    }
    if (flags.isHovered) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.fill();
    }

    // Crisp hex border
    ctx.strokeStyle = flags.isTarget
      ? '#ff4d94'
      : flags.isReachable
      ? '#00f0ff'
      : flags.isHovered
      ? '#ffffff'
      : elev === 2
      ? 'rgba(0, 240, 255, 0.45)'
      : 'rgba(70, 145, 210, 0.32)';
    ctx.lineWidth = flags.isTarget || flags.isReachable || flags.isHovered ? 2 : 1;
    ctx.stroke();
  }

  drawNetworkNode(ctx, center, node) {
    const pulse = 0.75 + 0.25 * Math.sin(this.time * 4);
    const color = node.owner ? TEAM_COLORS[node.owner].main : '#ffbe3b';
    const r = this.layout.hexRadius * 0.34;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 14 * pulse;

    // Glowing diamond core
    ctx.beginPath();
    ctx.moveTo(center.x, center.y - r * 0.75);
    ctx.lineTo(center.x + r, center.y);
    ctx.lineTo(center.x, center.y + r * 0.75);
    ctx.lineTo(center.x - r, center.y);
    ctx.closePath();
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.globalAlpha = 0.32 * pulse;
    ctx.fill();

    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(5, 9, 20, 0.82)';
    ctx.fillRect(center.x - 24, center.y - r - 14, 48, 12);
    ctx.fillStyle = color;
    ctx.fillText(node.label, center.x, center.y - r - 5);
    ctx.restore();
  }

  drawBarrier(ctx, center) {
    const r = this.layout.hexRadius;
    const w = r * 0.95;
    const h = r * 0.56;
    ctx.save();
    ctx.fillStyle = 'rgba(255, 195, 75, 0.24)';
    ctx.strokeStyle = '#ffbe3b';
    ctx.lineWidth = 2;
    ctx.shadowColor = 'rgba(255, 190, 60, 0.65)';
    ctx.shadowBlur = 10;

    ctx.beginPath();
    ctx.roundRect(center.x - w / 2, center.y - h - 4, w, h, 4);
    ctx.fill();
    ctx.stroke();

    // Shield chevron icon inside barrier
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#ffe599';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(center.x - 6, center.y - h * 0.55 - 4);
    ctx.lineTo(center.x, center.y - h * 0.35 - 4);
    ctx.lineTo(center.x + 6, center.y - h * 0.55 - 4);
    ctx.stroke();
    ctx.restore();
  }

  drawUnit(ctx, center, unit, isSelected, activeTeam) {
    const pal = TEAM_COLORS[unit.team];
    const r = this.layout.hexRadius * 0.55 * (unit.scale || 1);
    const hoverBob = unit.flying ? Math.sin(this.time * 4 + unit.col) * 4 - 8 : 0;
    const x = center.x;
    const y = center.y - 6 + hoverBob;

    ctx.save();

    // Selection halo
    if (isSelected) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, r * 1.15, r * 0.62, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Ground shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.ellipse(center.x, center.y + 2, r * 0.78, r * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();

    // Mech silhouette by shape
    ctx.fillStyle = pal.body;
    ctx.strokeStyle = pal.main;
    ctx.lineWidth = 2;

    if (unit.shape === 'heavy') {
      // Bulky armored torso + shoulder pods
      ctx.beginPath();
      ctx.roundRect(x - r * 0.62, y - r * 1.15, r * 1.24, r * 0.95, 5);
      ctx.fill();
      ctx.stroke();
      // Legs
      ctx.fillRect(x - r * 0.45, y - r * 0.22, r * 0.3, r * 0.4);
      ctx.fillRect(x + r * 0.15, y - r * 0.22, r * 0.3, r * 0.4);
      // Glowing visor
      ctx.fillStyle = pal.accent;
      ctx.fillRect(x - r * 0.28, y - r * 0.85, r * 0.56, r * 0.18);
    } else if (unit.shape === 'spider') {
      // 4 spider legs + artillery turret
      ctx.beginPath();
      ctx.moveTo(x - r * 0.85, y + r * 0.15);
      ctx.lineTo(x - r * 0.3, y - r * 0.45);
      ctx.lineTo(x + r * 0.3, y - r * 0.45);
      ctx.lineTo(x + r * 0.85, y + r * 0.15);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(x, y - r * 0.55, r * 0.55, r * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Mortar cannon barrel
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x, y - r * 0.65);
      ctx.lineTo(x + (unit.team === 'blue' ? r * 0.65 : -r * 0.65), y - r * 1.22);
      ctx.stroke();
    } else if (unit.shape === 'recon') {
      // Sleek diamond agile mech + sniper rifle
      ctx.beginPath();
      ctx.moveTo(x, y - r * 1.25);
      ctx.lineTo(x + r * 0.48, y - r * 0.55);
      ctx.lineTo(x + r * 0.26, y + r * 0.12);
      ctx.lineTo(x - r * 0.26, y + r * 0.12);
      ctx.lineTo(x - r * 0.48, y - r * 0.55);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Long rail rifle
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(x, y - r * 0.72);
      ctx.lineTo(x + (unit.team === 'blue' ? r * 0.95 : -r * 0.95), y - r * 0.92);
      ctx.stroke();
    } else {
      // Hovering cyber-drone
      ctx.beginPath();
      ctx.ellipse(x, y - r * 0.65, r * 0.55, r * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.accent;
      ctx.beginPath();
      ctx.arc(x, y - r * 0.65, r * 0.16, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active energy shield dome
    if (unit.shield > 0) {
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.7)';
      ctx.fillStyle = 'rgba(0, 240, 255, 0.12)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y - r * 0.55, r * 0.98, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // HP & Shield bar above unit
    const barW = Math.max(36, this.layout.hexRadius * 0.95);
    const barX = x - barW / 2;
    const barY = y - r * 1.48 - 10;

    ctx.fillStyle = 'rgba(5, 10, 20, 0.85)';
    ctx.fillRect(barX - 1, barY - 1, barW + 2, 10);

    // HP fill
    const hpRatio = Math.max(0, unit.hp / unit.maxHp);
    ctx.fillStyle = unit.team === 'blue' ? '#00e5ff' : '#ff3b86';
    ctx.fillRect(barX, barY, barW * hpRatio, 5);

    // Shield fill
    if (unit.maxShield > 0 && unit.shield > 0) {
      const shRatio = Math.max(0, unit.shield / unit.maxShield);
      ctx.fillStyle = '#8ef9ff';
      ctx.fillRect(barX, barY + 6, barW * shRatio, 2.5);
    }

    // AP pips (for active team)
    if (unit.team === activeTeam) {
      for (let i = 0; i < unit.maxAp; i++) {
        ctx.fillStyle = i < unit.ap ? '#ffdf5e' : 'rgba(255,255,255,0.18)';
        ctx.beginPath();
        ctx.arc(barX + 5 + i * 9, barY - 5, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  drawTargetPreview(ctx, state, unit, targetHex, ability) {
    const p1 = hexToScreen(unit.col, unit.row, state.elevations[unit.row][unit.col], this.layout);
    const p2 = hexToScreen(
      targetHex.col,
      targetHex.row,
      state.elevations[targetHex.row][targetHex.col],
      this.layout
    );

    ctx.save();
    ctx.lineWidth = 2.5;
    if (ability.effect === 'mortar_arc') {
      ctx.strokeStyle = '#ffbe3b';
      ctx.setLineDash([7, 5]);
      const midX = (p1.x + p2.x) / 2;
      const midY = Math.min(p1.y, p2.y) - 85;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y - 24);
      ctx.quadraticCurveTo(midX, midY, p2.x, p2.y - 6);
      ctx.stroke();
    } else {
      ctx.strokeStyle = ability.effect === 'hack_node' ? '#ffdf5e' : '#ff2a85';
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y - 20);
      ctx.lineTo(p2.x, p2.y - 16);
      ctx.stroke();
    }
    ctx.restore();
  }

  updateAndDrawEffects(ctx, dt, state) {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.t += dt;
      const p = Math.min(1, fx.t / fx.dur);

      ctx.save();
      if (fx.type === 'fx_beam') {
        const a = hexToScreen(fx.from.col, fx.from.row, state.elevations[fx.from.row][fx.from.col], this.layout);
        const b = hexToScreen(fx.to.col, fx.to.row, state.elevations[fx.to.row][fx.to.col], this.layout);
        const col =
          fx.fx === 'magenta_beam' ? '#ff2a85' : fx.fx === 'emp_arc' ? '#ffe066' : '#00f0ff';
        ctx.strokeStyle = col;
        ctx.shadowColor = col;
        ctx.shadowBlur = 18;
        ctx.lineWidth = (1 - p) * 6 + 1;
        ctx.globalAlpha = 1 - p * 0.85;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y - 22);
        ctx.lineTo(b.x, b.y - 18);
        ctx.stroke();
      } else if (fx.type === 'fx_arc') {
        const a = hexToScreen(fx.from.col, fx.from.row, state.elevations[fx.from.row][fx.from.col], this.layout);
        const b = hexToScreen(fx.to.col, fx.to.row, state.elevations[fx.to.row][fx.to.col], this.layout);
        const midX = (a.x + b.x) / 2;
        const midY = Math.min(a.y, b.y) - 95;
        ctx.strokeStyle = '#ffbe3b';
        ctx.shadowColor = '#ffbe3b';
        ctx.shadowBlur = 16;
        ctx.lineWidth = 3;
        ctx.globalAlpha = 1 - p * 0.8;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y - 24);
        ctx.quadraticCurveTo(midX, midY, b.x, b.y - 6);
        ctx.stroke();

        // Impact shockwave
        if (p > 0.45) {
          const sp = (p - 0.45) / 0.55;
          ctx.beginPath();
          ctx.ellipse(b.x, b.y, sp * 68, sp * 40, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (fx.type === 'fx_shield' || fx.type === 'fx_hack') {
        const pos = hexToScreen(
          (fx.to || fx).col,
          (fx.to || fx).row,
          state.elevations[(fx.to || fx).row][(fx.to || fx).col],
          this.layout
        );
        ctx.strokeStyle = fx.type === 'fx_hack' ? '#ffdf5e' : '#00f0ff';
        ctx.lineWidth = 3;
        ctx.globalAlpha = 1 - p;
        ctx.beginPath();
        ctx.ellipse(pos.x, pos.y - 10, 12 + p * 46, 8 + p * 28, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();

      if (fx.t >= fx.dur) this.effects.splice(i, 1);
    }
  }

  updateAndDrawFloatingTexts(ctx, dt) {
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const ft = this.floatingTexts[i];
      ft.t += dt;
      const p = Math.min(1, ft.t / ft.dur);
      ctx.save();
      ctx.font = 'bold 14px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.globalAlpha = 1 - p;
      ctx.fillStyle = '#050914';
      ctx.fillText(ft.text, ft.x + 1, ft.y - p * 34 + 1);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, ft.x, ft.y - p * 34);
      ctx.restore();
      if (ft.t >= ft.dur) this.floatingTexts.splice(i, 1);
    }
  }
}
