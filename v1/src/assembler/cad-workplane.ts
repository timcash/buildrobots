import * as THREE from "three";

export interface CadWorkplaneOptions {
  /** 'xy' for Z-up CAD scenes; 'xz' for Y-up scenes. */
  orientation: "xy" | "xz";
  /** Plane coordinate along the normal axis (z for 'xy', y for 'xz'). */
  planeOffset: number;
  /** Optional planar center [cx, cy] ('xy') or [cx, cz] ('xz'). */
  center?: [number, number];
  /** Half-width along X in scene units (meters). */
  halfW: number;
  /** Half-depth along Y ('xy') or Z ('xz') in scene units (meters). */
  halfH: number;
  /** Dashed grid spacing in scene units (meters). */
  step: number;
  /** Exact calibrated physical length of the graduated scale bar in scene units (meters). */
  barLengthUnits: number;
  /** Number of alternating monochrome segments along the scale bar (default 4). */
  barDivisions?: number;
  /** Tick labels from 0 to end. */
  tickLabels: readonly string[];
  /** Technical engineering subtitle under the scale bar. */
  subtitle: string;
  /** Optional custom front-edge offset for the scale bar. */
  barOffsetAlongDepth?: number;
  /** Optional visual opacity for the translucent drafting surface (default 0.22). */
  planeOpacity?: number;
}

let cachedMicroDotTex: THREE.CanvasTexture | null = null;
const cachedAxisLabelTex = new Map<string, THREE.CanvasTexture>();

function getAxisLabelTexture(letter: "X" | "Y" | "Z", colorHex: string): THREE.CanvasTexture | undefined {
  if (typeof document === "undefined") return undefined;
  const key = `${letter}:${colorHex}`;
  const existing = cachedAxisLabelTex.get(key);
  if (existing) return existing;
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  if (!ctx) return undefined;
  ctx.clearRect(0, 0, 64, 64);
  ctx.beginPath();
  ctx.arc(32, 32, 23, 0, Math.PI * 2);
  ctx.fillStyle = colorHex;
  ctx.fill();
  ctx.font = '700 30px "JetBrains Mono", ui-monospace, Menlo, monospace';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";
  ctx.fillText(letter, 32, 33);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedAxisLabelTex.set(key, tex);
  return tex;
}

/**
 * Canonical Z-up workplane origin triad (+X red, +Y green, +Z blue UP),
 * ported from timcash/assembler/web/src/scene/cad-workplane.ts.
 */
export function buildZUpOriginTriad(armLen = 0.45): THREE.Group {
  const g = new THREE.Group();
  g.name = "workplane-zup-triad";
  const len = Math.max(0.06, armLen);
  const rShaft = Math.max(0.0025, len * 0.024);
  const rCone = rShaft * 2.35;
  const hCone = Math.max(0.015, len * 0.2);
  const shaftLen = Math.max(0.02, len - hCone);

  const specs: ReadonlyArray<{
    letter: "X" | "Y" | "Z";
    dir: [number, number, number];
    hex: number;
    css: string;
  }> = [
    { letter: "X", dir: [1, 0, 0], hex: 0xd1382c, css: "#d1382c" },
    { letter: "Y", dir: [0, 1, 0], hex: 0x0f7b4c, css: "#0f7b4c" },
    { letter: "Z", dir: [0, 0, 1], hex: 0x1f5fd6, css: "#1f5fd6" },
  ];

  const upY = new THREE.Vector3(0, 1, 0);
  const originDot = new THREE.Mesh(
    new THREE.SphereGeometry(rShaft * 1.75, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0x2b3038 }),
  );
  g.add(originDot);

  for (const s of specs) {
    const v = new THREE.Vector3(...s.dir);
    const q = new THREE.Quaternion().setFromUnitVectors(upY, v);
    const mat = new THREE.MeshBasicMaterial({ color: s.hex });

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(rShaft, rShaft, shaftLen, 8), mat);
    shaft.quaternion.copy(q);
    shaft.position.copy(v).multiplyScalar(shaftLen * 0.5);

    const cone = new THREE.Mesh(new THREE.ConeGeometry(rCone, hCone, 10), mat);
    cone.quaternion.copy(q);
    cone.position.copy(v).multiplyScalar(shaftLen + hCone * 0.5);
    g.add(shaft, cone);

    const tex = getAxisLabelTexture(s.letter, s.css);
    if (tex) {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }),
      );
      const spSize = Math.max(0.03, len * 0.25);
      sprite.scale.set(spSize, spSize, 1);
      sprite.position.copy(v).multiplyScalar(len + spSize * 0.58);
      g.add(sprite);
    }
  }

  g.userData.isWorkplaneZUpTriad = true;
  return g;
}

function getMicroDotTexture(): THREE.CanvasTexture | undefined {
  if (typeof document === "undefined") return undefined;
  if (cachedMicroDotTex) return cachedMicroDotTex;
  const c = document.createElement("canvas");
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext("2d");
  if (!ctx) return undefined;
  ctx.clearRect(0, 0, 32, 32);
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(16, 16, 11, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  cachedMicroDotTex = tex;
  return tex;
}

/**
 * Signature Assembler CAD workplane + calibrated graduated engineering scale bar:
 * - Subtle translucent drafting surface
 * - Greyscale dashed hairline grid + intersection micro-dots
 * - Architectural L-bracket corner registration frame
 * - Graduated alternating monochrome scale bar calibrated 1:1 to scene physical units
 * - Canonical Z-up origin triad at the front-left corner
 */
export function buildCadWorkplane(opts: CadWorkplaneOptions): THREE.Group {
  const {
    orientation,
    planeOffset,
    center = [0, 0],
    halfW,
    halfH,
    step,
    barLengthUnits,
    barDivisions = 4,
    tickLabels,
    subtitle,
    planeOpacity = 0.22,
  } = opts;

  const outer = new THREE.Group();
  const local = new THREE.Group();
  if (orientation === "xy") {
    local.position.set(center[0], center[1], planeOffset);
  } else {
    local.rotation.x = -Math.PI / 2;
    local.position.set(center[0], planeOffset, center[1]);
  }
  outer.add(local);

  const z = 0;

  // 1. Subtle translucent drafting surface
  const backPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(halfW * 2, halfH * 2),
    new THREE.MeshBasicMaterial({
      color: 0xe6e9ee,
      transparent: true,
      opacity: planeOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  backPlane.position.z = z - 0.002;
  local.add(backPlane);

  const dashPts: number[] = [];
  const framePts: number[] = [];
  const dotPts: number[] = [];

  const dashLen = Math.max(step * 0.14, 0.004);
  const gapLen = Math.max(step * 0.14, 0.004);

  const pushDashLine = (x0: number, y0: number, x1: number, y1: number, dLen = dashLen, gLen = gapLen) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const total = Math.hypot(dx, dy);
    if (total < 1e-5) return;
    const ux = dx / total;
    const uy = dy / total;
    const stride = dLen + gLen;
    for (let d = 0; d < total; d += stride) {
      const dEnd = Math.min(total, d + dLen);
      dashPts.push(x0 + ux * d, y0 + uy * d, z, x0 + ux * dEnd, y0 + uy * dEnd, z);
    }
  };

  const margin = Math.min(step * 0.16, Math.min(halfW, halfH) * 0.08);
  const nx = Math.max(1, Math.floor(halfW / step));
  const ny = Math.max(1, Math.floor(halfH / step));

  for (let ix = -nx; ix <= nx; ix++) {
    const x = ix * step;
    pushDashLine(x, -halfH + margin, x, halfH - margin);
  }
  for (let iy = -ny; iy <= ny; iy++) {
    const y = iy * step;
    pushDashLine(-halfW + margin, y, halfW - margin, y);
  }
  for (let ix = -nx; ix <= nx; ix++) {
    for (let iy = -ny; iy <= ny; iy++) {
      dotPts.push(ix * step, iy * step, z + 0.0004);
    }
  }

  // 2. Corner architectural L-brackets + perimeter dashed border
  const pushFrame = (x0: number, y0: number, x1: number, y1: number) => {
    framePts.push(x0, y0, z + 0.0008, x1, y1, z + 0.0008);
  };
  const arm = Math.min(halfW * 0.18, halfH * 0.18, step * 0.65);
  for (const sx of [-1, 1] as const) {
    for (const sy of [-1, 1] as const) {
      pushFrame(sx * halfW, sy * halfH, sx * (halfW - arm), sy * halfH);
      pushFrame(sx * halfW, sy * halfH, sx * halfW, sy * (halfH - arm));
    }
  }
  pushDashLine(-halfW + arm, -halfH, halfW - arm, -halfH, dashLen * 1.4, gapLen);
  pushDashLine(-halfW + arm, halfH, halfW - arm, halfH, dashLen * 1.4, gapLen);
  pushDashLine(-halfW, -halfH + arm, -halfW, halfH - arm, dashLen * 1.4, gapLen);
  pushDashLine(halfW, -halfH + arm, halfW, halfH - arm, dashLen * 1.4, gapLen);

  const dashGeo = new THREE.BufferGeometry();
  dashGeo.setAttribute("position", new THREE.Float32BufferAttribute(dashPts, 3));
  local.add(
    new THREE.LineSegments(dashGeo, new THREE.LineBasicMaterial({ color: 0x6c7480, transparent: true, opacity: 0.38 })),
  );

  const frameGeo = new THREE.BufferGeometry();
  frameGeo.setAttribute("position", new THREE.Float32BufferAttribute(framePts, 3));
  local.add(
    new THREE.LineSegments(frameGeo, new THREE.LineBasicMaterial({ color: 0x2f353d, transparent: true, opacity: 0.6 })),
  );

  const dotGeo = new THREE.BufferGeometry();
  dotGeo.setAttribute("position", new THREE.Float32BufferAttribute(dotPts, 3));
  const dotTex = getMicroDotTexture();
  local.add(
    new THREE.Points(
      dotGeo,
      new THREE.PointsMaterial({
        color: 0x454d58,
        size: Math.max(step * 0.045, 0.003),
        ...(dotTex ? { map: dotTex, alphaTest: 0.25 } : {}),
        transparent: true,
        opacity: 0.48,
        sizeAttenuation: true,
      }),
    ),
  );

  // 3. Calibrated graduated monochrome engineering scale bar along the front apron
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = 768;
    c.height = 132;
    const ctx = c.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, c.width, c.height);
      const barX = 56;
      const barW = 640;
      const barY = 58;
      const barH = 15;
      const divs = Math.max(2, barDivisions);

      for (let i = 0; i < divs; i++) {
        const sx = barX + i * (barW / divs);
        ctx.fillStyle = i % 2 === 0 ? "#2b3038" : "rgba(248, 250, 252, 0.96)";
        ctx.fillRect(sx, barY, barW / divs, barH);
      }
      ctx.strokeStyle = "#2b3038";
      ctx.lineWidth = 2.8;
      ctx.strokeRect(barX, barY, barW, barH);

      ctx.beginPath();
      for (let i = 0; i <= divs; i++) {
        const tx = barX + i * (barW / divs);
        const isMajor = i === 0 || i === divs || i % 2 === 0;
        ctx.moveTo(tx, barY - (isMajor ? 13 : 8));
        ctx.lineTo(tx, barY + barH);
      }
      ctx.stroke();

      ctx.fillStyle = "#23282f";
      ctx.font = '700 25px "JetBrains Mono", ui-monospace, Menlo, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      const labelCount = tickLabels.length;
      if (labelCount >= 2) {
        for (let i = 0; i < labelCount; i++) {
          const frac = i / (labelCount - 1);
          const lx = barX + frac * barW;
          ctx.fillText(tickLabels[i], lx, barY - 16);
        }
      }

      ctx.fillStyle = "#565e6a";
      ctx.font = '600 18px "JetBrains Mono", ui-monospace, Menlo, monospace';
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(subtitle, barX, barY + barH + 14);

      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      const barPlaneW = (c.width / barW) * barLengthUnits;
      const barPlaneH = barPlaneW * (c.height / c.width);
      const scaleMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(barPlaneW, barPlaneH),
        new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          toneMapped: false,
        }),
      );
      const yPos = opts.barOffsetAlongDepth ?? -halfH + barPlaneH * 0.62 + margin * 0.5;
      scaleMesh.position.set(0, yPos, z + 0.0015);
      scaleMesh.userData.isWorkplaneScaleBar = true;
      local.add(scaleMesh);
    }
  }

  // 4. Canonical Z-up origin triad at the front-left corner
  const triadLen = Math.min(halfW * 0.22, halfH * 0.24, step * 0.72);
  const triad = buildZUpOriginTriad(triadLen);
  triad.position.set(-halfW + margin, -halfH + margin, z + 0.003);
  local.add(triad);

  outer.userData.isCadWorkplane = true;
  return outer;
}
