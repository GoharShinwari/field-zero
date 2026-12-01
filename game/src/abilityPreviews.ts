import { ActiveAbility } from './config';

export interface PreviewTechniqueOption {
  id: string;
  label: string;
}

export interface AbilityPreviewContext {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  t: number;
  accent: string;
  techniqueId?: string;
  reducedMotion: boolean;
}

export interface AbilityPreviewSpec {
  caption: string;
  techniques?: PreviewTechniqueOption[];
  render: (context: AbilityPreviewContext) => void;
}

const previewRegistry = new Map<string, AbilityPreviewSpec>();

export function registerAbilityPreview(id: string, spec: AbilityPreviewSpec): void {
  previewRegistry.set(id, spec);
}

export function getAbilityPreviewSpec(id: string): AbilityPreviewSpec | undefined {
  return previewRegistry.get(id);
}

export function rgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return `rgba(236, 174, 104, ${alpha})`;
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${alpha})`;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(a: number, b: number, x: number): number {
  const u = clamp01((x - a) / Math.max(1e-5, b - a));
  return u * u * (3 - 2 * u);
}

function easeOutCubic(t: number): number {
  const inv = 1 - clamp01(t);
  return 1 - inv * inv * inv;
}

function drawStageBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  accent: string,
  floorY: number
): void {
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#091117');
  bg.addColorStop(0.54, '#0f1c25');
  bg.addColorStop(1, '#081016');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Atmospheric accent dome glow behind stage
  const amb = ctx.createRadialGradient(w * 0.5, floorY - 26, 6, w * 0.5, floorY - 12, w * 0.52);
  amb.addColorStop(0, rgba(accent, 0.14));
  amb.addColorStop(1, 'transparent');
  ctx.fillStyle = amb;
  ctx.fillRect(0, 0, w, h);

  // Subtle distant silhouette skyline
  ctx.fillStyle = 'rgba(18, 32, 42, 0.92)';
  const towers: readonly [number, number, number][] = [
    [0.04, 0.09, 0.20], [0.15, 0.07, 0.14], [0.24, 0.10, 0.25], [0.39, 0.06, 0.12],
    [0.54, 0.11, 0.19], [0.69, 0.08, 0.24], [0.80, 0.09, 0.16], [0.91, 0.06, 0.13],
  ];
  for (const [tx, tw, th] of towers) {
    ctx.fillRect(w * tx, floorY - h * th, w * tw, h * th);
  }

  // Perspective floor plane
  const floorGrad = ctx.createLinearGradient(0, floorY, 0, h);
  floorGrad.addColorStop(0, '#0d1821');
  floorGrad.addColorStop(1, '#070e14');
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, floorY, w, h - floorY);

  // Perspective grid lines
  ctx.strokeStyle = 'rgba(138, 178, 198, 0.13)';
  ctx.lineWidth = 1;
  for (let i = -6; i <= 6; i++) {
    ctx.beginPath();
    ctx.moveTo(w * 0.5 + i * 24, floorY);
    ctx.lineTo(w * 0.5 + i * 74, h);
    ctx.stroke();
  }
  for (let r = 0; r < 4; r++) {
    const ry = floorY + Math.pow((r + 1) / 4, 1.55) * (h - floorY);
    ctx.beginPath();
    ctx.moveTo(0, ry);
    ctx.lineTo(w, ry);
    ctx.stroke();
  }

  // Crisp horizon rim highlighted in ability accent
  const horiz = ctx.createLinearGradient(0, floorY, w, floorY);
  horiz.addColorStop(0, 'transparent');
  horiz.addColorStop(0.25, rgba(accent, 0.35));
  horiz.addColorStop(0.5, rgba(accent, 0.55));
  horiz.addColorStop(0.75, rgba(accent, 0.35));
  horiz.addColorStop(1, 'transparent');
  ctx.fillStyle = horiz;
  ctx.fillRect(0, floorY, w, 1.5);
}

function drawFloorShadow(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, alpha = 0.38): void {
  ctx.save();
  ctx.fillStyle = `rgba(3, 7, 10, ${alpha})`;
  ctx.beginPath();
  ctx.ellipse(x, y, Math.max(2, rx), Math.max(1.5, rx * 0.32), 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBlock(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  bw: number,
  bh: number,
  rot = 0,
  fill = '#9eb1be',
  edge = '#dce8ee',
  alpha = 1
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(rot);
  // Subtle depth face
  ctx.fillStyle = fill;
  ctx.fillRect(-bw * 0.5, -bh * 0.5, bw, bh);
  // Top highlight facet
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(-bw * 0.5, -bh * 0.5, bw, Math.max(2, bh * 0.22));
  ctx.strokeStyle = edge;
  ctx.lineWidth = 1.25;
  ctx.strokeRect(-bw * 0.5, -bh * 0.5, bw, bh);
  ctx.restore();
}

interface HumanoidPose {
  lean?: number;
  armRaise?: number; // 0..1 forward/up reach
  stride?: number;   // -1..1 leg swing
  alpha?: number;
  spectral?: boolean;
}

function drawMiniatureHumanoid(
  ctx: CanvasRenderingContext2D,
  x: number,
  footY: number,
  scale: number,
  pose: HumanoidPose,
  bodyColor = '#e6ecf0',
  rimColor = '#ffffff'
): void {
  ctx.save();
  ctx.globalAlpha = pose.alpha ?? 1;
  ctx.translate(x, footY);
  ctx.scale(scale, scale);
  ctx.rotate(pose.lean ?? 0);

  const stride = pose.stride ?? 0;
  const raise = pose.armRaise ?? 0.2;

  ctx.strokeStyle = pose.spectral ? rimColor : bodyColor;
  ctx.fillStyle = pose.spectral ? rgba(rimColor, 0.36) : bodyColor;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Legs
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(-2, -16);
  ctx.lineTo(-4 - stride * 7, -1);
  ctx.moveTo(2, -16);
  ctx.lineTo(4 + stride * 7, -1);
  ctx.stroke();

  // Torso jacket
  ctx.beginPath();
  ctx.roundRect(-5.5, -31, 11, 16, 3);
  ctx.fill();
  if (pose.spectral) {
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = rimColor;
    ctx.stroke();
  }

  // Forward cast arm
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.moveTo(3, -28);
  ctx.lineTo(7 + raise * 9, -24 - raise * 8);
  ctx.stroke();

  // Head
  ctx.beginPath();
  ctx.arc(0, -37.5, 4.6, 0, Math.PI * 2);
  ctx.fill();
  if (pose.spectral) {
    ctx.lineWidth = 1.3;
    ctx.stroke();
  }
  ctx.restore();
}

function drawJaggedBolt(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  seed: number,
  jitter: number,
  color: string,
  width = 2.4
): void {
  const segs = 6;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;

  const pts: [number, number][] = [[x0, y0]];
  for (let i = 1; i < segs; i++) {
    const f = i / segs;
    const wv = Math.sin(seed * 17.3 + i * 9.7) * Math.cos(seed * 7.1 - i * 4.3);
    const off = wv * jitter * Math.sin(f * Math.PI);
    pts.push([lerp(x0, x1, f) + nx * off, lerp(y0, y1, f) + ny * off]);
  }
  pts.push([x1, y1]);

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Outer bloom hull
  ctx.strokeStyle = rgba(color, 0.55);
  ctx.lineWidth = width * 2.6;
  ctx.beginPath();
  pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
  ctx.stroke();
  // Razor white core
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = width * 0.85;
  ctx.beginPath();
  pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
  ctx.stroke();
  ctx.restore();
}

// --- Register all 18 Ability Demonstrations ---

registerAbilityPreview('dismantle', {
  caption: 'Real convex slicing along arbitrary planes',
  techniques: [
    { id: 'quick', label: 'Quick Slash' },
    { id: 'focus', label: 'Focus Queue' },
  ],
  render: ({ ctx, w, h, t, accent, techniqueId }) => {
    const cx = w * 0.52;
    const floorY = h * 0.78;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const focusMode = techniqueId === 'focus';
    const loop = (t * (focusMode ? 0.34 : 0.44)) % 1;
    const isSlice = loop > 0.26;
    const slide = isSlice ? easeOutCubic(clamp01((loop - 0.26) / 0.52)) : 0;

    // Intact vs separated halves along 34° plane
    const bh = 50;
    const baseY = floorY - bh * 0.5 - 1;
    drawFloorShadow(ctx, cx - slide * 6, floorY + 2, 26);

    ctx.save();
    // Bottom-left piece rests steady with slight settle tilt
    ctx.beginPath();
    ctx.moveTo(cx - 26, baseY + 26);
    ctx.lineTo(cx - 26, baseY - 6);
    ctx.lineTo(cx + 26, baseY + 18);
    ctx.lineTo(cx + 26, baseY + 26);
    ctx.closePath();
    ctx.fillStyle = '#4e6372';
    ctx.fill();
    ctx.strokeStyle = '#b9cdd8';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Upper-right piece slides off along the cut plane & drops
    const ox = slide * 22;
    const oy = slide * 13 + slide * slide * 9;
    ctx.translate(ox, oy);
    ctx.rotate(slide * 0.22);
    ctx.beginPath();
    ctx.moveTo(cx - 26, baseY - 26);
    ctx.lineTo(cx + 26, baseY - 26);
    ctx.lineTo(cx + 26, baseY + 16);
    ctx.lineTo(cx - 26, baseY - 8);
    ctx.closePath();
    ctx.fillStyle = '#6a8293';
    ctx.fill();
    ctx.strokeStyle = '#d4e4ed';
    ctx.stroke();
    ctx.restore();

    if (focusMode && loop < 0.32) {
      // Focus queue dotted telemetry guides
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = rgba('#ff425b', 0.85);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx - 62, baseY - 24);
      ctx.lineTo(cx + 64, baseY + 34);
      ctx.moveTo(cx - 48, baseY + 14);
      ctx.lineTo(cx + 52, baseY - 32);
      ctx.stroke();
      ctx.restore();
    }

    // Incision slash flash & sparks across the cut seam
    const flash = clamp01(1 - Math.abs(loop - 0.27) * 9.5);
    if (flash > 0.02) {
      ctx.save();
      ctx.strokeStyle = `rgba(255, 58, 86, ${flash * 0.9})`;
      ctx.lineWidth = 6 * flash;
      ctx.beginPath();
      ctx.moveTo(cx - 58, baseY - 22);
      ctx.lineTo(cx + 62, baseY + 32);
      ctx.stroke();

      ctx.strokeStyle = `rgba(255, 245, 246, ${flash})`;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(cx - 72, baseY - 29);
      ctx.lineTo(cx + 76, baseY + 38);
      ctx.stroke();

      // Hot blade sparks
      for (let i = 0; i < 7; i++) {
        const p = lerp(-0.8, 0.85, i / 6);
        const sx = cx + p * 34 + slide * (i % 2 === 0 ? 18 : -14);
        const sy = baseY + p * 15 - flash * 8 + i * 2;
        ctx.fillStyle = i % 2 === 0 ? '#ffffff' : '#ff526b';
        ctx.fillRect(sx - 1.5, sy - 1.5, 3, 3);
      }
      ctx.restore();
    }
  },
});

registerAbilityPreview('flight', {
  caption: 'High-speed aerial banking & supersonic boost',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.80;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    // Two sleek mid-ground architectural towers to fly between
    const b1x = w * 0.34, b2x = w * 0.68;
    ctx.fillStyle = '#1b2c38';
    ctx.fillRect(b1x - 16, floorY - 56, 32, 56);
    ctx.fillRect(b2x - 18, floorY - 68, 36, 68);
    ctx.strokeStyle = 'rgba(130, 178, 204, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(b1x - 16, floorY - 56, 32, 56);
    ctx.strokeRect(b2x - 18, floorY - 68, 36, 68);

    const loop = (t * 0.38) % 1;
    let fx: number;
    let fy: number;
    let lean = 0;

    if (loop < 0.22) {
      // Launch upward from left pad
      const u = easeOutCubic(loop / 0.22);
      fx = lerp(w * 0.16, w * 0.26, u);
      fy = lerp(floorY, h * 0.36, u);
      lean = 0.25 * u;
    } else if (loop < 0.72) {
      // Weaving fast flight between towers
      const u = (loop - 0.22) / 0.50;
      fx = lerp(w * 0.26, w * 0.84, u);
      fy = h * 0.34 + Math.sin(u * Math.PI * 2.1) * 14;
      lean = Math.PI * 0.32;
    } else {
      // Return arc & settle
      const u = smoothstep(0.72, 1.0, loop);
      fx = lerp(w * 0.84, w * 0.16, u);
      fy = lerp(h * 0.36, floorY, u) - Math.sin(u * Math.PI) * 18;
      lean = lerp(0.15, 0, u);
    }

    // Slipstream wake ribbons behind flyer
    if (loop > 0.15 && loop < 0.82) {
      ctx.save();
      for (let i = 0; i < 3; i++) {
        const wy = fy - 12 + (i - 1) * 6;
        ctx.strokeStyle = rgba(i === 1 ? '#ffffff' : accent, 0.55 - i * 0.1);
        ctx.lineWidth = i === 1 ? 2.2 : 1.4;
        ctx.beginPath();
        ctx.moveTo(fx - 46 + i * 8, wy);
        ctx.lineTo(fx - 6, wy);
        ctx.stroke();
      }
      ctx.restore();
    }
    // Launch sonic ring
    if (loop > 0.08 && loop < 0.34) {
      const rU = (loop - 0.08) / 0.26;
      ctx.strokeStyle = rgba(accent, (1 - rU) * 0.85);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(w * 0.21, floorY - 6, 8 + rU * 24, 3 + rU * 7, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    drawFloorShadow(ctx, fx, floorY + 2, Math.max(4, 13 - (floorY - fy) * 0.1));
    drawMiniatureHumanoid(ctx, fx, fy, 0.72, { lean, armRaise: 0.7 }, '#e4f3fa', accent);
  },
});

registerAbilityPreview('super-speed', {
  caption: 'Perception sprint slows the external world',
  techniques: [
    { id: 'sprint', label: 'Supersonic Dash' },
    { id: 'perception', label: 'Perception Mode' },
  ],
  render: ({ ctx, w, h, t, accent, techniqueId }) => {
    const floorY = h * 0.78;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const perception = techniqueId === 'perception';
    if (perception) {
      // Cool silver-blue perception edge tint
      const vig = ctx.createRadialGradient(w * 0.5, h * 0.5, w * 0.22, w * 0.5, h * 0.5, w * 0.56);
      vig.addColorStop(0, 'transparent');
      vig.addColorStop(1, 'rgba(64, 128, 178, 0.24)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);
    }

    // Slow-moving external floating crates/debris drifting imperceptibly
    const slowPhase = t * (perception ? 0.08 : 0.25);
    const props = [
      [w * 0.32, floorY - 34, 14, 14, 0.22],
      [w * 0.54, floorY - 46, 12, 12, -0.35],
      [w * 0.72, floorY - 28, 15, 11, 0.14],
    ];
    for (let i = 0; i < props.length; i++) {
      const [px, py, pw, ph, rot] = props[i];
      const dy = Math.sin(slowPhase + i * 2) * 3;
      drawBlock(ctx, px, py + dy, pw, ph, rot + slowPhase * 0.2, '#415564', '#86a2b4', 0.85);
    }

    // Horizontal supersonic streaks
    for (let i = 0; i < 6; i++) {
      const sy = h * 0.26 + i * 13;
      const sx = ((t * 280 + i * 58) % (w + 90)) - 45;
      ctx.strokeStyle = rgba(i % 2 === 0 ? '#ffffff' : accent, 0.42);
      ctx.lineWidth = i % 2 === 0 ? 2 : 1.2;
      ctx.beginPath();
      ctx.moveTo(sx - 54, sy);
      ctx.lineTo(sx + 10, sy);
      ctx.stroke();
    }

    const cycle = (t * 0.88) % 1;
    const runX = lerp(w * 0.10, w * 0.90, cycle);
    // Crisp fading afterimages
    for (let g = 4; g >= 1; g--) {
      const gx = runX - g * 18;
      if (gx < w * 0.04) continue;
      drawMiniatureHumanoid(ctx, gx, floorY, 0.76, { lean: 0.44, stride: Math.sin(t * 22 - g), alpha: (5 - g) * 0.13, spectral: true }, accent, accent);
    }
    drawFloorShadow(ctx, runX, floorY + 2, 12);
    drawMiniatureHumanoid(ctx, runX, floorY, 0.78, { lean: 0.46, stride: Math.sin(t * 22), armRaise: 0.4 }, '#f0f7fc', accent);
  },
});

registerAbilityPreview('teleport', {
  caption: 'Instantaneous spatial fold relocation',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.79;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const leftX = w * 0.24;
    const rightX = w * 0.76;
    const padY = floorY;
    const elevY = floorY - 22;

    // Elevated platform at destination B
    ctx.fillStyle = '#1b2d3a';
    ctx.fillRect(rightX - 30, elevY, 60, 22);
    ctx.strokeStyle = rgba(accent, 0.45);
    ctx.strokeRect(rightX - 30, elevY, 60, 22);

    const loop = (t * 0.48) % 1;
    if (loop < 0.42) {
      // Charge & pinch at pad A
      const u = clamp01((loop - 0.18) / 0.24);
      const shrink = 1 - u * 0.65;
      drawFloorShadow(ctx, leftX, padY + 2, 12 * shrink);
      drawMiniatureHumanoid(ctx, leftX, padY, 0.78 * shrink, { armRaise: 0.5, alpha: 1 - u * 0.8 }, '#ece8ff', accent);
      if (u > 0.02) {
        ctx.strokeStyle = rgba(accent, (1 - u) * 0.9);
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.ellipse(leftX, padY - 16, (1 - u) * 20 + 4, (1 - u) * 26 + 6, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (loop < 0.54) {
      // Spatial warp bridge line between origin & target
      const u = (loop - 0.42) / 0.12;
      ctx.strokeStyle = rgba('#ffffff', Math.sin(u * Math.PI));
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(leftX, padY - 18);
      ctx.lineTo(rightX, elevY - 18);
      ctx.stroke();
      // Echo ghost left behind
      drawMiniatureHumanoid(ctx, leftX, padY, 0.78, { alpha: (1 - u) * 0.45, spectral: true }, accent, accent);
    } else {
      // Materialize & arrival ripple at elevated pad B
      const u = clamp01((loop - 0.54) / 0.22);
      const ringR = u * 30;
      if (u < 0.98) {
        ctx.strokeStyle = rgba(accent, (1 - u) * 0.9);
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.ellipse(rightX, elevY - 14, 6 + ringR, 8 + ringR * 0.45, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      drawFloorShadow(ctx, rightX, elevY + 2, 12);
      drawMiniatureHumanoid(ctx, rightX, elevY, 0.78, { armRaise: (1 - u) * 0.6, alpha: clamp01(u * 2.2) }, '#ece8ff', accent);
    }
  },
});

registerAbilityPreview('swap', {
  caption: 'Paired spatial exchange & Repeat Pair tether',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.78;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const ax = w * 0.27;
    const bx = w * 0.73;
    const objY = floorY - 18;
    const loop = (t * 0.45) % 1;
    const swapped = loop >= 0.48;
    const flash = clamp01(1 - Math.abs(loop - 0.48) * 9);

    // Paired brass & teal swap arc tether
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = rgba(accent, 0.52 + flash * 0.45);
    ctx.lineWidth = 1.8 + flash * 1.4;
    ctx.beginPath();
    ctx.moveTo(ax, objY - 10);
    ctx.bezierCurveTo(w * 0.5, objY - 46, w * 0.5, objY - 46, bx, objY - 10);
    ctx.stroke();
    ctx.strokeStyle = rgba('#6ae2ef', 0.48 + flash * 0.45);
    ctx.beginPath();
    ctx.moveTo(bx, objY + 10);
    ctx.bezierCurveTo(w * 0.5, objY + 34, w * 0.5, objY + 34, ax, objY + 10);
    ctx.stroke();
    ctx.restore();

    const posA = swapped ? bx : ax;
    const posB = swapped ? ax : bx;
    const pop = 1 + flash * 0.25;

    // Entity A: Brass/Gold Orb
    drawFloorShadow(ctx, posA, floorY + 2, 12);
    ctx.fillStyle = '#f5ca74';
    ctx.beginPath();
    ctx.arc(posA, objY, 12 * pop, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fff3d2';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Entity B: Teal Faceted Block
    drawFloorShadow(ctx, posB, floorY + 2, 14);
    drawBlock(ctx, posB, objY, 24 * pop, 24 * pop, 0.08, '#4cb8c9', '#beffff', 1);

    if (flash > 0.05) {
      for (const px of [ax, bx]) {
        ctx.strokeStyle = `rgba(255, 244, 214, ${flash})`;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(px, objY, 16 + (1 - flash) * 16, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
});

registerAbilityPreview('intangibility', {
  caption: 'Phase cleanly through walls and projectiles',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.79;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const wallX = w * 0.52;
    const loop = (t * 0.36) % 1;
    const px = lerp(w * 0.16, w * 0.84, loop);
    const inWall = Math.abs(px - wallX) < 34;
    const phaseMix = smoothstep(38, 16, Math.abs(px - wallX));

    // Character draws BEHIND semi-solid wall or shimmering spectral inside
    drawFloorShadow(ctx, px, floorY + 2, 11, 0.32 * (1 - phaseMix * 0.5));
    drawMiniatureHumanoid(
      ctx,
      px,
      floorY,
      0.8,
      { lean: 0.12, stride: Math.sin(t * 9), spectral: phaseMix > 0.2, alpha: lerp(1, 0.62, phaseMix) },
      phaseMix > 0.2 ? accent : '#e9f2ef',
      '#b8fff4'
    );

    // Solid masonry wall barrier in center
    drawBlock(ctx, wallX, floorY - 30, 22, 60, 0, inWall ? 'rgba(65, 89, 102, 0.64)' : '#445a68', '#a5c0cd', 1);

    // Intersection spatial ripple ring on wall surface during phasing
    if (phaseMix > 0.12) {
      ctx.strokeStyle = rgba('#b4fff4', phaseMix * 0.9);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(wallX, floorY - 18, 9 * phaseMix + 4, 20 * phaseMix + 4, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
});

registerAbilityPreview('telekinesis', {
  caption: 'Levitate, orbit & launch physical props',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.78;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const focusX = w * 0.36;
    const focusY = h * 0.42;
    const loop = (t * 0.38) % 1;

    // Soft violet psychic grip halo
    const g = ctx.createRadialGradient(focusX, focusY, 4, focusX, focusY, 34);
    g.addColorStop(0, rgba(accent, 0.32));
    g.addColorStop(1, 'transparent');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(focusX, focusY, 34, 0, Math.PI * 2);
    ctx.fill();

    // Target pillar on right
    drawBlock(ctx, w * 0.80, floorY - 24, 24, 48, 0, '#4d606d', '#9bb2c0', 1);

    const itemCount = 3;
    for (let i = 0; i < itemCount; i++) {
      let ix: number;
      let iy: number;
      let rot = t * 2 + i;

      if (loop < 0.25) {
        // Rise from yard floor
        const u = easeOutCubic(loop / 0.25);
        ix = lerp(focusX - 24 + i * 24, focusX + Math.cos(i * 2.1) * 24, u);
        iy = lerp(floorY - 8, focusY + Math.sin(i * 2.1) * 10, u);
      } else if (loop < 0.65) {
        // Orbit around focal nexus
        const ang = (loop - 0.25) * 14 + i * ((Math.PI * 2) / itemCount);
        ix = focusX + Math.cos(ang) * 28;
        iy = focusY + Math.sin(ang) * 12;
      } else {
        // Coordinated high-velocity launch to target right
        const u = clamp01((loop - 0.65) / 0.25);
        const ang = 0.4 * 14 + i * ((Math.PI * 2) / itemCount);
        const startX = focusX + Math.cos(ang) * 28;
        const startY = focusY + Math.sin(ang) * 12;
        ix = lerp(startX, w * 0.77, u * u);
        iy = lerp(startY, floorY - 22 + (i - 1) * 8, u * u);
        rot += u * 6;
      }

      ctx.strokeStyle = rgba(accent, 0.55);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(ix, iy, 12, 0, Math.PI * 2);
      ctx.stroke();
      drawBlock(ctx, ix, iy, 14, 14, rot, '#7b6ea8', '#e6d8ff', 1);
    }

    if (loop > 0.88) {
      const imp = (loop - 0.88) / 0.12;
      ctx.strokeStyle = rgba(accent, (1 - imp) * 0.9);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(w * 0.77, floorY - 24, 10 + imp * 22, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
});

registerAbilityPreview('fire', {
  caption: 'High-heat flame stream & sustained material ignition',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.79;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const srcX = w * 0.18;
    const srcY = floorY - 24;
    const tgtX = w * 0.74;
    const tgtY = floorY - 18;
    const loop = (t * 0.52) % 1;

    // Caster silhouette
    drawFloorShadow(ctx, srcX - 10, floorY + 2, 10);
    drawMiniatureHumanoid(ctx, srcX - 10, floorY, 0.74, { armRaise: 0.75 }, '#e8d7ca', accent);

    // Timber target crates catching fire
    const burn = smoothstep(0.28, 0.82, loop);
    drawFloorShadow(ctx, tgtX, floorY + 2, 19);
    drawBlock(ctx, tgtX, tgtY, 32, 34, 0, burn > 0.35 ? '#7a452b' : '#755c42', burn > 0.35 ? '#ffb067' : '#d2b48c', 1);

    // Flowing flame particles along stream
    const count = 14;
    for (let i = 0; i < count; i++) {
      const u = ((loop * 1.4 + i / count) % 1);
      const px = lerp(srcX, tgtX - 8, u);
      const py = lerp(srcY, tgtY, u) + Math.sin(u * 12 - t * 14 + i) * (3 + u * 6);
      const r = (1 - u * 0.3) * 11 + Math.sin(i + t * 10) * 2;
      const g = ctx.createRadialGradient(px, py, 1, px, py, r);
      g.addColorStop(0, u < 0.3 ? 'rgba(255, 245, 198, 0.92)' : 'rgba(255, 134, 48, 0.85)');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Ignition tongues & embers rising from crates
    if (burn > 0.08) {
      for (let e = 0; e < 6; e++) {
        const eu = ((t * 1.1 + e * 0.19) % 1);
        const ex = tgtX + (e - 2.5) * 6 + Math.sin(eu * 8 + e) * 3;
        const ey = tgtY - 12 - eu * 34;
        ctx.fillStyle = `rgba(255, ${Math.round(190 - eu * 120)}, 50, ${(1 - eu) * burn})`;
        ctx.beginPath();
        ctx.arc(ex, ey, 3.2 * (1 - eu * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
});

registerAbilityPreview('air', {
  caption: 'Focused pressure currents & cyclone lift',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.78;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const loop = (t * 0.44) % 1;
    // Swirling pale-jade airflow ribbons
    for (let r = 0; r < 3; r++) {
      const phase = ((t * 0.9 + r * 0.33) % 1);
      const startX = lerp(w * 0.08, w * 0.72, phase);
      const ry = h * 0.36 + r * 14;
      ctx.strokeStyle = rgba(accent, Math.sin(phase * Math.PI) * 0.78);
      ctx.lineWidth = 2.2 - r * 0.3;
      ctx.beginPath();
      ctx.moveTo(startX, ry);
      ctx.quadraticCurveTo(startX + 26, ry - 12, startX + 54, ry);
      ctx.stroke();
    }

    // Crates shoved smoothly across platform by wind gust
    const push = easeOutCubic(clamp01((loop - 0.14) / 0.66));
    const c1x = lerp(w * 0.38, w * 0.74, push);
    const c2x = lerp(w * 0.48, w * 0.85, push);
    drawFloorShadow(ctx, c1x, floorY + 2, 11);
    drawFloorShadow(ctx, c2x, floorY + 2, 9);
    drawBlock(ctx, c1x, floorY - 11 - push * 5, 20, 20, push * 0.45, '#597478', '#d7faf2', 1);
    drawBlock(ctx, c2x, floorY - 8 - push * 12, 16, 16, -push * 0.7, '#4c6569', '#bff2e7', 1);
  },
});

registerAbilityPreview('earth', {
  caption: 'Draw a solid ramp and extend work from earlier stone',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.78;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const loop = (t * 0.40) % 1;
    const riseEnvelope = loop < 0.65
      ? easeOutCubic(clamp01(loop / 0.32))
      : 1 - smoothstep(0.65, 0.95, loop);

    // Glow fracture crack fissures across base
    ctx.strokeStyle = rgba(accent, 0.65 * riseEnvelope);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w * 0.25, floorY + 2);
    ctx.lineTo(w * 0.42, floorY - 2);
    ctx.lineTo(w * 0.56, floorY + 3);
    ctx.lineTo(w * 0.74, floorY - 1);
    ctx.stroke();

    const length = w * .56;
    const width = length / 6 + 1;
    for (let i = 0; i < 6; i++) {
      const progress = clamp01(riseEnvelope * 1.7 - i * .15);
      if (progress <= .01) continue;
      const px = w * .25 + i * length / 6;
      const drop = Math.min(i, 3) * h * .085 * progress;
      const y = floorY - 7 - drop;
      if (i === 3 || i === 5) drawBlock(ctx, px + width * .2, (y + floorY) / 2, width * .22, floorY - y,
        0, '#665640', '#ac855c', .8);
      drawBlock(ctx, px, y, width, 10, i < 3 ? -.23 : 0, '#796247', '#e6c58b', progress);
      if (i >= 3 && loop > .43 && loop < .82) {
        const upper = smoothstep(.43, .63, loop) * (1 - smoothstep(.69,.82,loop));
        drawBlock(ctx, px, y - 12 * upper, width, 9, 0, '#9d7855', '#f6d392', upper);
      }
    }
  },
});

registerAbilityPreview('water', {
  caption: 'Living water ribbon lash, surge & phase freeze',
  techniques: [
    { id: 'whip', label: 'Ribbon Lash' },
    { id: 'freeze', label: 'Phase Freeze' },
  ],
  render: ({ ctx, w, h, t, accent, techniqueId }) => {
    const floorY = h * 0.79;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const freezeMode = techniqueId === 'freeze';
    const loop = (t * 0.46) % 1;
    const tgtX = w * 0.74;
    const tgtY = floorY - 15;

    // Source puddle left
    ctx.fillStyle = rgba(accent, 0.35);
    ctx.beginPath();
    ctx.ellipse(w * 0.20, floorY + 2, 26, 6, 0, 0, Math.PI * 2);
    ctx.fill();

    const isFrozen = freezeMode && loop > 0.52;
    drawFloorShadow(ctx, tgtX, floorY + 2, 16);
    drawBlock(ctx, tgtX, tgtY, 28, 28, 0, isFrozen ? '#84e4ff' : '#4a6475', isFrozen ? '#ffffff' : '#b7d4e2', 1);

    // Sweeping sinuous water ribbon curving from puddle into target
    const reach = clamp01(loop / 0.58);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = isFrozen ? '#bcf4ff' : rgba(accent, 0.85);
    ctx.lineWidth = 6;
    ctx.beginPath();
    const steps = 18;
    for (let i = 0; i <= steps; i++) {
      const f = (i / steps) * reach;
      const rx = lerp(w * 0.20, tgtX - 8, f);
      const ry = floorY - Math.sin(f * Math.PI * 1.15) * 44 - Math.sin(f * 8 - t * 8) * 5;
      if (i === 0) ctx.moveTo(rx, ry);
      else ctx.lineTo(rx, ry);
    }
    ctx.stroke();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();

    // Splash / frost crystal droplets on impact
    if (loop > 0.45) {
      const spU = (loop - 0.45) / 0.55;
      for (let d = 0; d < 7; d++) {
        const ang = -Math.PI * 0.85 + (d / 6) * Math.PI * 0.7;
        const dist = spU * 26;
        const dx = tgtX - 6 + Math.cos(ang) * dist;
        const dy = tgtY - 8 + Math.sin(ang) * dist + spU * spU * 14;
        ctx.fillStyle = isFrozen ? '#e2fbff' : `rgba(176, 244, 255, ${1 - spU})`;
        ctx.beginPath();
        ctx.arc(dx, dy, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
});

registerAbilityPreview('portals', {
  caption: 'Two-sided live spatial portal traversal',
  render: ({ ctx, w, h, t }) => {
    const floorY = h * 0.79;
    const cy = h * 0.48;
    drawStageBackdrop(ctx, w, h, '#6fd3f2', floorY);

    const p1x = w * 0.30;
    const p2x = w * 0.70;
    const portals = [
      [p1x, '#f2a44c', '#ffe6a6', 1],
      [p2x, '#4cc4f2', '#bdf0ff', -1],
    ] as const;

    for (const [px, colA, colB, dir] of portals) {
      drawFloorShadow(ctx, px, floorY + 2, 18);
      const pulse = 1 + 0.06 * Math.sin(t * 4.2 + dir);
      const g = ctx.createRadialGradient(px, cy, 4, px, cy, 38);
      g.addColorStop(0, rgba(colB, 0.52));
      g.addColorStop(0.65, rgba(colA, 0.25));
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(px, cy, 22 * pulse, 36 * pulse, 0, 0, Math.PI * 2);
      ctx.fill();

      // Luminous inner vortex ellipse
      ctx.strokeStyle = colA;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.ellipse(px, cy, 15, 29, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = colB;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(px, cy, 12, 24, 0, t * 2 * dir, t * 2 * dir + Math.PI * 1.4);
      ctx.stroke();

      // Circumferential portal sparks
      for (let s = 0; s < 4; s++) {
        const a = t * 3 * dir + s * 1.57;
        const sx = px + Math.cos(a) * 16;
        const sy = cy + Math.sin(a) * 30;
        ctx.fillStyle = colB;
        ctx.fillRect(sx - 1.5, sy - 1.5, 3, 3);
      }
    }

    // Object seamlessly enters Portal A from left & exits Portal B preserving momentum
    const phase = (t * 0.56) % 1;
    const cubeX = phase < 0.5
      ? lerp(w * 0.08, p1x, phase * 2)
      : lerp(p2x, w * 0.92, (phase - 0.5) * 2);
    const clipAlpha = phase > 0.45 && phase < 0.55 ? 0.5 : 1;
    drawBlock(ctx, cubeX, cy, 14, 14, t * 2.4, '#e6eef2', '#ffffff', clipAlpha);
  },
});

registerAbilityPreview('size', {
  caption: 'Full character & target volumetric scaling',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.80;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    // Tiny reference yard props
    drawBlock(ctx, w * 0.26, floorY - 7, 14, 14, 0, '#4d616e', '#9ab4c2', 1);
    drawBlock(ctx, w * 0.74, floorY - 9, 18, 18, 0, '#4d616e', '#9ab4c2', 1);

    const loop = (t * 0.36) % 1;
    const scaleFactor = loop < 0.5
      ? lerp(0.55, 1.48, smoothstep(0.08, 0.42, loop))
      : lerp(1.48, 0.55, smoothstep(0.58, 0.92, loop));

    // Expanding scale harmonic wave ring on growth
    if ((loop > 0.08 && loop < 0.44) || (loop > 0.58 && loop < 0.92)) {
      const waveU = loop < 0.5 ? (loop - 0.08) / 0.36 : (loop - 0.58) / 0.34;
      ctx.strokeStyle = rgba(accent, (1 - waveU) * 0.85);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(w * 0.5, floorY - 12, 10 + waveU * 42, 4 + waveU * 14, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    drawFloorShadow(ctx, w * 0.5, floorY + 2, 13 * scaleFactor);
    drawMiniatureHumanoid(ctx, w * 0.5, floorY, scaleFactor, { armRaise: scaleFactor > 1 ? 0.45 : 0.15 }, '#f5dec2', accent);
  },
});

registerAbilityPreview('lightning', {
  caption: 'High-voltage branching chains & ground strikes',
  techniques: [
    { id: 'chain', label: 'Chain Arcs' },
    { id: 'strike', label: 'Sky Strike' },
  ],
  render: ({ ctx, w, h, t, accent, techniqueId }) => {
    const floorY = h * 0.79;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const strikeMode = techniqueId === 'strike';
    const targets = [
      [w * 0.25, floorY - 14],
      [w * 0.52, floorY - 22],
      [w * 0.79, floorY - 16],
    ];
    for (const [tx, ty] of targets) {
      drawFloorShadow(ctx, tx, floorY + 2, 13);
      drawBlock(ctx, tx, ty, 20, 26, 0, '#445869', '#b8ceff', 1);
    }

    const seed = Math.floor(t * 14);
    const pulse = 0.65 + 0.35 * Math.sin(t * 28);
    if (strikeMode) {
      drawJaggedBolt(ctx, w * 0.52, 6, w * 0.52, floorY - 24, seed, 14, accent, 3.0);
      drawJaggedBolt(ctx, w * 0.52, h * 0.34, w * 0.25, floorY - 18, seed + 3, 10, '#a8c2ff', 1.7);
      drawJaggedBolt(ctx, w * 0.52, h * 0.38, w * 0.79, floorY - 18, seed + 5, 10, '#a8c2ff', 1.7);
    } else {
      drawJaggedBolt(ctx, w * 0.10, h * 0.45, targets[0][0], targets[0][1], seed, 9, accent, 2.5);
      drawJaggedBolt(ctx, targets[0][0], targets[0][1], targets[1][0], targets[1][1], seed + 2, 10, '#a8c2ff', 2.2);
      drawJaggedBolt(ctx, targets[1][0], targets[1][1], targets[2][0], targets[2][1], seed + 4, 11, '#c5b8ff', 1.9);
    }

    // Electric impact glow rings
    ctx.strokeStyle = rgba('#d4e4ff', pulse);
    ctx.lineWidth = 1.8;
    for (const [tx, ty] of targets) {
      ctx.beginPath();
      ctx.arc(tx, ty - 4, 12 + pulse * 6, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
});

registerAbilityPreview('explosion', {
  caption: 'Layered fireball core & physical radial shockwave',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.78;
    const cx = w * 0.5;
    const cy = floorY - 18;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const cycle = (t * 0.56) % 1;
    if (cycle < 0.16) {
      // Charge pulse beacon
      const p = cycle / 0.16;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(cx, cy, 4 + Math.sin(p * Math.PI * 3) * 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    const u = (cycle - 0.16) / 0.84;
    const r = 12 + easeOutCubic(u) * 52;
    const alpha = clamp01(1 - u * 1.05);

    const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
    grad.addColorStop(0, `rgba(255, 248, 224, ${alpha})`);
    grad.addColorStop(0.4, rgba(accent, alpha * 0.82));
    grad.addColorStop(0.75, `rgba(220, 68, 28, ${alpha * 0.45})`);
    grad.addColorStop(1, 'transparent');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // Flat expanding ground shock ring
    ctx.strokeStyle = `rgba(255, 226, 178, ${alpha * 0.9})`;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.ellipse(cx, floorY, r * 1.25, r * 0.36, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Flying scattered physical debris chunks
    for (let i = 0; i < 6; i++) {
      const ang = -Math.PI * 0.9 + (i / 5) * Math.PI * 0.8;
      const dist = easeOutCubic(u) * (36 + (i % 2) * 18);
      const bx = cx + Math.cos(ang) * dist;
      const by = cy + Math.sin(ang) * dist * 0.72 + u * u * 22;
      drawBlock(ctx, bx, by, 9, 9, u * (i % 2 === 0 ? 5 : -5), '#765c4b', '#ffbe82', alpha);
    }
  },
});

registerAbilityPreview('time', {
  caption: 'Global Time Stop suspension & state rewind',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.79;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    // Phases: 0..0.32 fall | 0.32..0.64 frozen stasis | 0.64..1.0 rewind upward
    const loop = (t * 0.32) % 1;
    const isFrozen = loop >= 0.32 && loop < 0.64;
    const isRewind = loop >= 0.64;

    let dropFrac = 0;
    if (loop < 0.32) dropFrac = Math.pow(loop / 0.32, 1.6);
    else if (isFrozen) dropFrac = 1;
    else dropFrac = 1 - easeOutCubic((loop - 0.64) / 0.36);

    const blocks = [
      [w * 0.30, 20, floorY - 12, 0.25],
      [w * 0.50, 14, floorY - 14, -0.32],
      [w * 0.70, 24, floorY - 11, 0.18],
    ];
    for (let i = 0; i < blocks.length; i++) {
      const [bx, yTop, yBot, rot] = blocks[i];
      const curY = lerp(yTop + 10, yBot - 10, dropFrac);
      if (isRewind) {
        // Golden rewind trace trail
        ctx.strokeStyle = 'rgba(246, 206, 122, 0.65)';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(bx, yBot - 10);
        ctx.lineTo(bx, curY);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      drawBlock(ctx, bx, curY, 16, 16, rot * dropFrac, isRewind ? '#a48f60' : '#577382', isFrozen ? '#9eefff' : '#f2dfc0', 1);
      if (isFrozen) {
        // Crisp stasis outline diamond around suspended block
        ctx.strokeStyle = 'rgba(154, 238, 255, 0.85)';
        ctx.lineWidth = 1.4;
        ctx.strokeRect(bx - 12, curY - 12, 24, 24);
      }
    }

    // Center stasis pulse wave ring
    if (isFrozen) {
      const fu = (loop - 0.32) / 0.32;
      ctx.strokeStyle = `rgba(148, 236, 255, ${(1 - fu) * 0.75})`;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.45, fu * 85, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
});

registerAbilityPreview('matter', {
  caption: 'Disassemble structures or weave fragments whole',
  render: ({ ctx, w, h, t, accent }) => {
    const floorY = h * 0.79;
    const cx = w * 0.5;
    const cy = floorY - 22;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    // 0..0.44 fracture & disassemble | 0.44..0.88 gold thread reconstruction | 0.88..1.0 intact hold
    const loop = (t * 0.34) % 1;
    let expand = 0;
    if (loop < 0.44) expand = easeOutCubic(clamp01((loop - 0.08) / 0.34));
    else if (loop < 0.88) expand = 1 - easeOutCubic((loop - 0.44) / 0.42);

    const rebuilding = loop >= 0.44 && loop < 0.88;
    const pieces = [
      [-14, -12, -26, -24, -0.5],
      [14, -12, 28, -22, 0.45],
      [-14, 12, -22, 8, 0.35],
      [14, 12, 24, 10, -0.4],
    ];

    for (const [ix, iy, dx, dy, rot] of pieces) {
      const px = cx + lerp(ix, ix + dx, expand);
      const py = cy + lerp(iy, iy + dy, expand);
      if (rebuilding) {
        // Golden amber reconstruction tether lines pulling pieces home
        ctx.strokeStyle = rgba(accent, 0.85);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(cx + ix, cy + iy);
        ctx.stroke();
      }
      drawBlock(ctx, px, py, 22, 18, rot * expand, rebuilding ? '#736548' : '#586e7c', rebuilding ? '#ffe09c' : '#cde0ea', 1);
    }
  },
});

registerAbilityPreview('limitless', {
  caption: 'Interactive Lapse Blue · Reversal Red · Hollow Purple · Infinity',
  techniques: [
    { id: 'cycle', label: 'All Cycle' },
    { id: 'blue', label: 'Blue' },
    { id: 'red', label: 'Red' },
    { id: 'purple', label: 'Hollow Purple' },
    { id: 'infinity', label: 'Infinity' },
  ],
  render: ({ ctx, w, h, t, accent, techniqueId }) => {
    const floorY = h * 0.79;
    const cy = h * 0.47;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    let mode = techniqueId && techniqueId !== 'cycle' ? techniqueId : '';
    let localT = t;
    if (!mode) {
      const phase = Math.floor((t * 0.38) % 3);
      mode = phase === 0 ? 'blue' : phase === 1 ? 'red' : 'purple';
      localT = t;
    }

    if (mode === 'blue') {
      const orbX = w * 0.5;
      // Inward gravity field rings
      for (let r = 0; r < 3; r++) {
        const ru = ((localT * 0.8 + r * 0.33) % 1);
        const rad = lerp(52, 8, ru);
        ctx.strokeStyle = `rgba(110, 196, 255, ${(1 - ru) * 0.65})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(orbX, cy, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
      // Surrounding objects pulled inward into tight orbit
      for (let i = 0; i < 5; i++) {
        const orbitU = ((localT * 0.55 + i * 0.2) % 1);
        const ang = localT * 3.8 + i * 1.25;
        const rad = lerp(68, 17, orbitU);
        const bx = orbX + Math.cos(ang) * rad;
        const by = cy + Math.sin(ang) * rad * 0.52;
        drawBlock(ctx, bx, by, 10, 10, ang, '#4d7399', '#bfe8ff', 1 - orbitU * 0.25);
      }
      const g = ctx.createRadialGradient(orbX, cy, 2, orbX, cy, 26);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.35, '#5bb5ff');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(orbX, cy, 26, 0, Math.PI * 2);
      ctx.fill();
    } else if (mode === 'red') {
      const orbX = w * 0.5;
      const pulse = (localT * 0.72) % 1;
      const g = ctx.createRadialGradient(orbX, cy, 2, orbX, cy, 28 + pulse * 14);
      g.addColorStop(0, '#fff2f2');
      g.addColorStop(0.36, '#ff3558');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(orbX, cy, 28 + pulse * 14, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(255, 110, 134, ${1 - pulse})`;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(orbX, cy, 12 + easeOutCubic(pulse) * 58, 0, Math.PI * 2);
      ctx.stroke();

      for (let i = 0; i < 5; i++) {
        const ang = -Math.PI * 0.85 + i * 0.65;
        const dist = 16 + easeOutCubic(pulse) * 62;
        drawBlock(ctx, orbX + Math.cos(ang) * dist, cy + Math.sin(ang) * dist * 0.55, 10, 10, pulse * 5 + i, '#824653', '#ffabb9', 1 - pulse * 0.6);
      }
    } else if (mode === 'infinity') {
      const heroX = w * 0.5;
      const heroY = floorY;
      drawFloorShadow(ctx, heroX, heroY + 2, 13);
      drawMiniatureHumanoid(ctx, heroX, heroY, 0.82, { armRaise: 0.4 }, '#e8f1fa', '#92ceff');
      // Spatial barrier shimmer & arrested blocks slowing near barrier
      ctx.strokeStyle = 'rgba(148, 212, 255, 0.45)';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(heroX, heroY - 22, 28, -Math.PI * 0.9, -Math.PI * 0.1);
      ctx.stroke();
      ctx.setLineDash([]);
      const stopU = Math.min(1, easeOutCubic((localT * 0.6) % 1));
      const bxL = lerp(w * 0.10, heroX - 31, stopU);
      const bxR = lerp(w * 0.90, heroX + 31, stopU);
      drawBlock(ctx, bxL, heroY - 22, 11, 11, stopU, '#4d6475', '#bce6ff', 1);
      drawBlock(ctx, bxR, heroY - 22, 11, 11, -stopU, '#4d6475', '#bce6ff', 1);
    } else {
      // Hollow Purple carving destructively across a row of 4 structural pillars
      const travel = (localT * 0.52) % 1;
      const pX = lerp(w * 0.14, w * 0.88, travel);
      const pillars = [w * 0.32, w * 0.47, w * 0.62, w * 0.77];
      for (const px of pillars) {
        if (pX > px + 8) {
          // Top & bottom carved stumps remain
          drawBlock(ctx, px, floorY - 7, 15, 14, 0, '#444e63', '#8ca0ba', 0.85);
          ctx.fillStyle = 'rgba(176, 118, 255, 0.55)';
          ctx.fillRect(px - 5, cy + 4, 3, 3);
          ctx.fillRect(px + 3, cy - 6, 3, 3);
        } else {
          drawBlock(ctx, px, floorY - 24, 15, 48, 0, '#4d5d72', '#b9cee6', 1);
        }
      }
      const g = ctx.createRadialGradient(pX, cy, 3, pX, cy, 32);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.32, '#b064ff');
      g.addColorStop(0.7, 'rgba(92, 128, 255, 0.42)');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(pX, cy, 32, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#f2dcff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pX, cy, 14, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
});

export function drawRegisteredAbilityPreview(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  abilityId: ActiveAbility | string,
  accentHex: string,
  timeSec: number,
  reducedMotion: boolean,
  techniqueId?: string
): void {
  const t = reducedMotion ? 0.42 : timeSec;
  ctx.clearRect(0, 0, w, h);

  const spec = previewRegistry.get(abilityId);
  if (spec) {
    spec.render({ ctx, w, h, t, accent: accentHex, techniqueId, reducedMotion });
    return;
  }

  // Fallback blueprint presentation for Planned future abilities (e.g., Shadow Clones, Ten Shadows, Shadow Monarch)
  const floorY = h * 0.79;
  drawStageBackdrop(ctx, w, h, accentHex, floorY);
  const cx = w * 0.5;
  const cy = h * 0.48;
  drawMiniatureHumanoid(ctx, cx, floorY, 0.78, { spectral: true, alpha: 0.72 }, accentHex, '#d6dcff');
  const pulse = 1 + Math.sin(t * 2.5) * 0.08;
  ctx.strokeStyle = rgba(accentHex, 0.55);
  ctx.setLineDash([5, 4]);
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.ellipse(cx, cy + 16, 28 * pulse, 10 * pulse, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
}


// ─── Shadow Clones preview ───────────────────────────────────────────────────

registerAbilityPreview('clones', {
  caption: 'Consciousness Network',
  techniques: [
    { id: 'manifest', label: 'Manifest' },
    { id: 'inhabit', label: 'Inhabit' },
    { id: 'exchange', label: 'Exchange' },
    { id: 'dormancy', label: 'Dormancy' },
    { id: 'observe', label: 'Observe' },
  ],
  render({ ctx, w, h, t, accent, techniqueId, reducedMotion }) {
    const floorY = h * 0.68;
    drawStageBackdrop(ctx, w, h, accent, floorY);

    const cx  = w * 0.5;
    const cyF = floorY;

    // ── 5-phase cycle, 3 s each ────────────────────────────────────────────
    const CYCLE = 15;
    const phase = techniqueId
      ? (['manifest', 'dormancy', 'inhabit', 'exchange', 'observe'].indexOf(techniqueId))
      : Math.floor((t % CYCLE) / 3);
    const pt = ((t % CYCLE) % 3) / 3;

    // Helper: draw a silhouette figure
    const drawFigure = (x: number, fy: number, sc: number, alpha: number, col: string, dormant = false): void => {
      drawMiniatureHumanoid(ctx, x, fy, sc, {
        alpha,
        lean: dormant ? 0.3 : 0,
        armRaise: dormant ? 0.1 : 0,
        stride: dormant ? 0 : Math.sin(t * 2.5) * 0.15,
        spectral: false,
      }, col, 'rgba(255,255,255,0.7)');
    };

    if (phase === 0) {
      // ── Manifest: smoke rises, silhouettes materialise ─────────────────
      const count = 3;
      const xs = [cx - 55, cx, cx + 55];
      for (let i = 0; i < count; i++) {
        const delay = i * 0.2;
        const appear = smoothstep(delay, delay + 0.55, pt);
        drawFloorShadow(ctx, xs[i], cyF, 14 * appear, 0.3 * appear);

        // Smoke cloud
        if (!reducedMotion) {
          for (let p = 0; p < 5; p++) {
            const pa = (p / 5 + pt * 0.4) % 1;
            const pr = 4 + pa * 18;
            const py = cyF - pr * 1.4 - pa * 24;
            ctx.beginPath();
            ctx.arc(xs[i] + (p - 2) * 5, py, pr, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(30,40,60,${0.35 * (1 - pa) * appear})`;
            ctx.fill();
          }
        }

        // Figure materialising
        const alpha = appear;
        const col = i === 0 ? '#d0dde8' : rgba(accent, 0.75);
        drawFigure(xs[i], cyF, 0.9 + 0.1 * (1 - appear), alpha, col);
      }

      // Label
      ctx.fillStyle = rgba(accent, 0.75);
      ctx.font = `bold 11px system-ui`;
      ctx.textAlign = 'center';
      ctx.fillText('MANIFEST', cx, h - 10);

    } else if (phase === 1) {
      // ── Dormancy: one figure fades / reclines, others stand ────────────
      const restBlend = smoothstep(0, 0.6, pt);
      drawFloorShadow(ctx, cx - 50, cyF, 14, 0.3);
      drawFloorShadow(ctx, cx, cyF, 14, 0.3);
      drawFloorShadow(ctx, cx + 50, cyF, 10 * (1 - restBlend * 0.3), 0.3);
      drawFigure(cx - 50, cyF, 0.9, 1, '#d0dde8');
      drawFigure(cx, cyF, 0.9, 1, '#d0dde8');
      // Dormant figure gradually reclines
      drawFigure(cx + 50, cyF + restBlend * 10, 0.9, 1 - restBlend * 0.3, rgba(accent, 0.6), restBlend > 0.5);
      // Glow haze for dormant
      if (restBlend > 0.3) {
        ctx.fillStyle = rgba(accent, 0.06 * restBlend);
        ctx.beginPath();
        ctx.ellipse(cx + 50, cyF - 20, 22, 36, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = rgba(accent, 0.75);
      ctx.font = 'bold 11px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('DORMANCY', cx, h - 10);

    } else if (phase === 2) {
      // ── Inhabit: pulse shoots from one figure to another ───────────────
      const srcX = cx + 50;
      const dstX = cx - 50;
      const pulseProg = reducedMotion ? 1 : easeOutCubic(pt);

      drawFloorShadow(ctx, srcX, cyF, 14, 0.3);
      drawFloorShadow(ctx, dstX, cyF, 14, 0.3);
      drawFigure(srcX, cyF, 0.9, 1 - pulseProg * 0.4, '#d0dde8');
      drawFigure(dstX, cyF, 0.9, 0.5 + pulseProg * 0.5, rgba(accent, 0.9));

      // Consciousness pulse trail
      if (!reducedMotion) {
        const trail = 6;
        for (let j = 0; j < trail; j++) {
          const tp = pulseProg - j * 0.08;
          if (tp < 0) continue;
          const tx2 = lerp(srcX, dstX, Math.min(1, tp));
          ctx.beginPath();
          ctx.arc(tx2, cyF - 50, 5 - j, 0, Math.PI * 2);
          ctx.fillStyle = rgba(accent, (1 - j / trail) * 0.9);
          ctx.fill();
        }
      }

      // Active-body ring on destination
      ctx.beginPath();
      ctx.arc(dstX, cyF - 50, 14 * pulseProg, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(accent, 0.7 * (1 - pulseProg * 0.5));
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = rgba(accent, 0.75);
      ctx.font = 'bold 11px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('INHABIT', cx, h - 10);

    } else if (phase === 3) {
      // ── Exchange: two figures swap positions ───────────────────────────
      const swapT = reducedMotion ? 0.5 : pt < 0.5 ? easeOutCubic(pt * 2) : 1;
      const aX0 = cx - 50;
      const aX1 = cx + 50;
      const bX0 = cx + 50;
      const bX1 = cx - 50;
      const aX = lerp(aX0, aX1, swapT);
      const bX = lerp(bX0, bX1, swapT);
      const arcH = 24 * Math.sin(swapT * Math.PI);

      drawFloorShadow(ctx, aX, cyF, 14, 0.3);
      drawFloorShadow(ctx, bX, cyF, 14, 0.3);
      drawFigure(aX, cyF - arcH, 0.9, 1, '#d0dde8');
      drawFigure(bX, cyF - arcH, 0.9, 1, rgba(accent, 0.8));

      // Residual silhouette at start
      if (swapT < 0.5) {
        drawFigure(aX0, cyF, 0.9, 0.2 * (1 - swapT * 2), '#8899aa');
        drawFigure(bX0, cyF, 0.9, 0.2 * (1 - swapT * 2), rgba(accent, 0.3));
      }

      ctx.fillStyle = rgba(accent, 0.75);
      ctx.font = 'bold 11px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('EXCHANGE', cx, h - 10);

    } else {
      // ── Observe: distant figure with camera frame overlay ──────────────
      drawFloorShadow(ctx, cx - 50, cyF, 14, 0.3);
      drawFloorShadow(ctx, cx + 55, cyF, 14, 0.3);
      drawFigure(cx - 50, cyF, 0.9, 1, '#d0dde8');
      drawFigure(cx + 55, cyF, 0.9, 0.7, rgba(accent, 0.75));

      // Viewfinder overlay on observed figure
      const vw = 44, vh = 32;
      const vx = cx + 55 - vw * 0.5;
      const vy = cyF - 55 - vh * 0.5;
      ctx.strokeStyle = rgba(accent, 0.75);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(vx, vy, vw, vh);
      // Corner ticks
      const tick = 6;
      ctx.lineWidth = 2;
      for (const [ex, ey] of [[vx, vy], [vx + vw, vy], [vx, vy + vh], [vx + vw, vy + vh]] as [number,number][]) {
        ctx.beginPath();
        ctx.moveTo(ex, ey + (ey === vy ? tick : -tick));
        ctx.lineTo(ex, ey);
        ctx.lineTo(ex + (ex === vx ? tick : -tick), ey);
        ctx.stroke();
      }
      // Scan line
      const scanY = vy + ((t * 0.4) % 1) * vh;
      ctx.strokeStyle = rgba(accent, 0.3);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(vx, scanY);
      ctx.lineTo(vx + vw, scanY);
      ctx.stroke();

      ctx.fillStyle = rgba(accent, 0.75);
      ctx.font = 'bold 11px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('OBSERVE', cx, h - 10);
    }
  },
});
