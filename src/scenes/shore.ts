import type { GlyphRenderer } from '../render/renderer';
import { packRgb, type RGB } from '../render/color';
import { glyph } from '../render/atlas';
import { makeShoreColors, shorePaletteAt } from './shore-palette';
import { hash2 } from '../sim/noise';
import { rgb } from '../sim/colors';
import type { Band, Scene, World } from '../sim/world';

// The Shore scene: a calm top-down beach driven by a real 2D Shallow-Water (Saint-Venant) fluid
// solver on a coast-aligned grid, rendered purely as luminous coloured ASCII on near-black.
//
// Why this looks deep and physically alive instead of a flat moving edge:
// - Bathymetry & offshore sandbar: a gently sloping seabed with organic beach cusps and a subtle
//   undulating offshore sandbar causes incoming swells to shoal, slow down, and partially break
//   well offshore—creating drifting clouds and trails of whitewater BEHIND the main shoreline wave.
// - True uprush, backwash and wave collisions: water physically runs up the dry beach slope, drains
//   back down under gravity, and collides head-on with the next incoming bore, generating turbulent
//   convergence ridges of fresh foam where flows meet.
// - Velocity-advected cellular foam: foam density and age are semi-Lagrangian advected by the 2D
//   fluid velocity field (vx, vy). Fresh breaking crests render as dense aerated white (`@ 8 O 0`);
//   as foam drifts and ages across the surf zone behind the wave, a precomputed seamless Worley
//   (Voronoi F2 - F1) cellular texture carves it into crisp reticulated bubble lace (`x o + ~ : .`).
// - 3D heightfield slope shading: surface elevation gradients (dEta/dv, dEta/du) darken the steep
//   front trough ahead of waves and illuminate the back slopes and shallow turquoise crests.
// - Dynamic wet sand: cells wetted by real run-up drop dark behind the receding water and slowly
//   evaporate back into warm stippled bronze/tan dry sand.

const SEED = 43;
const TAU = Math.PI * 2;

// Coast-aligned 2D Shallow Water simulation grid (NU wraps periodically along the shore)
const NU = 128;
const NU_MASK = NU - 1;
const NV = 84;
const SIM_N = NU * NV;
const SHORE_J = 50; // mean still-water shoreline row (0..49 ocean/surf, 50..83 beach slope)
const GRAVITY = 14.0;
const DEEP_H = 1.85;
const DRY_EPS = 0.003;
const MAX_VEL = 7.5;

// Photographic ASCII luminance ramp, empty space to peak aerated whitewater
const RAMP = ' .:~+ox0O8@'.split('').map(glyph);
const RAMP_MAX = RAMP.length - 1;

// Dry-sand stipple characters
const SAND_DOT = glyph('.');
const SAND_COMMA = glyph(',');
const SAND_COLON = glyph(':');
const SAND_TICK = glyph("'");

// Precomputed seamless 128x128 tileable textures (built once at module load, sampled in O(1))
const TEX = 128;
const TEX_MASK = TEX - 1;
const FBM_TEX = buildTileableFbm(SEED, [
  [8, 0.55],
  [16, 0.3],
  [32, 0.15],
]);
const WARP_X = buildTileableSigned(SEED + 101, [
  [8, 0.65],
  [16, 0.35],
]);
const WARP_Y = buildTileableSigned(SEED + 173, [
  [8, 0.65],
  [16, 0.35],
]);
// Reticulated cellular bubble-wall lace built from two octaves of seamless Worley (F2 - F1)
const WORLEY_TEX = buildTileableWorleyLace(SEED + 251);

/** Builds a seamless tileable multi-octave value-noise texture in [0, 1] with power-of-two periods. */
function buildTileableFbm(seed: number, octaves: readonly (readonly [number, number])[]): Float32Array {
  const out = new Float32Array(TEX * TEX);
  for (let y = 0; y < TEX; y++) {
    for (let x = 0; x < TEX; x++) {
      let sum = 0;
      for (let o = 0; o < octaves.length; o++) {
        const period = octaves[o]![0];
        const weight = octaves[o]![1];
        const gx = (x / TEX) * period;
        const gy = (y / TEX) * period;
        const xi = Math.floor(gx);
        const yi = Math.floor(gy);
        const xf = gx - xi;
        const yf = gy - yi;
        const u = xf * xf * (3 - 2 * xf);
        const v = yf * yf * (3 - 2 * yf);
        const x0 = xi % period;
        const y0 = yi % period;
        const x1 = (x0 + 1) % period;
        const y1 = (y0 + 1) % period;
        const s = seed + o * 19;
        const a = hash2(x0, y0, s);
        const b = hash2(x1, y0, s);
        const c = hash2(x0, y1, s);
        const d = hash2(x1, y1, s);
        sum += (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * weight;
      }
      out[y * TEX + x] = sum;
    }
  }
  return out;
}

/** Same as buildTileableFbm, remapped to [-1, 1] for domain warping. */
function buildTileableSigned(seed: number, octaves: readonly (readonly [number, number])[]): Float32Array {
  const tex = buildTileableFbm(seed, octaves);
  for (let i = 0; i < tex.length; i++) tex[i] = tex[i]! * 2 - 1;
  return tex;
}

/**
 * Builds a seamless 128x128 reticulated cellular foam texture using two octaves of Voronoi/Worley
 * edge distance (F2 - F1): bright thin polygonal bubble walls enclosing dark glassy water pockets.
 */
function buildTileableWorleyLace(seed: number): Float32Array {
  const out = new Float32Array(TEX * TEX);
  const octaves: readonly (readonly [number, number, number])[] = [
    [12, 0.62, 4.4],
    [24, 0.38, 4.8],
  ];
  for (let o = 0; o < octaves.length; o++) {
    const cells = octaves[o]![0];
    const weight = octaves[o]![1];
    const sharp = octaves[o]![2];
    const s = seed + o * 37;
    // Precompute jittered feature point inside each periodic cell
    const px = new Float32Array(cells * cells);
    const py = new Float32Array(cells * cells);
    for (let cy = 0; cy < cells; cy++) {
      for (let cx = 0; cx < cells; cx++) {
        const k = cy * cells + cx;
        px[k] = cx + 0.14 + 0.72 * hash2(cx, cy, s);
        py[k] = cy + 0.14 + 0.72 * hash2(cx, cy, s + 11);
      }
    }
    for (let y = 0; y < TEX; y++) {
      const gy = (y / TEX) * cells;
      const cy0 = Math.floor(gy);
      for (let x = 0; x < TEX; x++) {
        const gx = (x / TEX) * cells;
        const cx0 = Math.floor(gx);
        let d1 = 1e9;
        let d2 = 1e9;
        for (let oy = -1; oy <= 1; oy++) {
          const ny = cy0 + oy;
          const wy = ((ny % cells) + cells) % cells;
          const shiftY = ny - wy;
          for (let ox = -1; ox <= 1; ox++) {
            const nx = cx0 + ox;
            const wx = ((nx % cells) + cells) % cells;
            const shiftX = nx - wx;
            const k = wy * cells + wx;
            const dx = px[k]! + shiftX - gx;
            const dy = py[k]! + shiftY - gy;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist < d1) {
              d2 = d1;
              d1 = dist;
            } else if (dist < d2) {
              d2 = dist;
            }
          }
        }
        // Thin bright wall where F2 - F1 approaches 0 (border between adjacent foam bubbles)
        const edge = d2 - d1;
        const ridge = Math.exp(-edge * edge * sharp * sharp);
        out[y * TEX + x] += ridge * weight;
      }
    }
  }
  return out;
}

/** Fast allocation-free bilinear lookup into a 128x128 seamless texture. */
function sampleTex(tex: Float32Array, x: number, y: number): number {
  const sx = x + 65536;
  const sy = y + 65536;
  const x0 = sx | 0;
  const y0 = sy | 0;
  const fx = sx - x0;
  const fy = sy - y0;
  const ix0 = x0 & TEX_MASK;
  const iy0 = (y0 & TEX_MASK) << 7;
  const ix1 = (x0 + 1) & TEX_MASK;
  const iy1 = ((y0 + 1) & TEX_MASK) << 7;
  const a = tex[iy0 + ix0]!;
  const b = tex[iy0 + ix1]!;
  const c = tex[iy1 + ix0]!;
  const d = tex[iy1 + ix1]!;
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** The beach shoreline: 2D shallow-water waves, surf-zone cellular foam and wet sand from above. */
export class Shore implements Scene {
  readonly id = 'shore';
  readonly name = 'Shore';
  readonly hint = 'click to send a wave';
  // The first letter may be lowercased when a name goes in front, so no line starts with a proper noun.
  readonly greetings: Record<Band, readonly string[]> = {
    morning: ['Low tide and pale water.', 'Fresh sand, clean from the night.', 'The sea is waking slowly.'],
    afternoon: ['Warm sand, cool water.', 'The tide takes its time.', 'Let the waves do the counting.'],
    evening: ['Long light across the water.', 'The tide is turning in.', 'Salt air and quiet foam.'],
    night: ['Dark water, silver foam.', 'The sea breathes on in the dark.', 'Quiet shore, steady tide.'],
  };

  // ---- 2D Shallow-Water fluid state (staggered MAC grid, zero per-frame allocations) ----
  private b = new Float32Array(SIM_N); // bed elevation (negative seabed, positive beach slope)
  private h = new Float32Array(SIM_N); // water depth (>= 0)
  private hNext = new Float32Array(SIM_N);
  private vx = new Float32Array(SIM_N); // along-coast velocity at east face (i + 1/2, j)
  private vy = new Float32Array(SIM_N); // shoreward velocity at south face (i, j + 1/2)
  private fx = new Float32Array(SIM_N); // scratch volume flux across east face
  private fy = new Float32Array(SIM_N); // scratch volume flux across south face
  private foam = new Float32Array(SIM_N); // advected surf-zone whitewater density
  private foamNext = new Float32Array(SIM_N);
  private age = new Float32Array(SIM_N); // foam maturity: 0 fresh churning bore -> 1 cellular lace
  private ageNext = new Float32Array(SIM_N);
  private wet = new Float32Array(SIM_N); // sand wetness (0 dry -> 1 dark freshly washed)
  private simTime = 0; // simulation clock (advances through warm-up + live steps)
  private bathyKey = [NaN, NaN];

  // ---- Screen-to-sim mapping cache (rebuilt only on resize or shoreline orientation change) ----
  private originX = 0;
  private originY = 0;
  private tx = 1;
  private ty = 0;
  private nx = 0;
  private ny = 1;
  private scaleU = 0.72;
  private scaleV = 0.78;
  private gridW = 0;
  private gridH = 0;
  private cellSu = new Float32Array(0);
  private cellSv = new Float32Array(0);
  private cellRand = new Float32Array(0);
  private cellSandPatch = new Float32Array(0);
  private cellSandCh = new Uint8Array(0);
  private mapKey = [NaN, NaN, NaN, NaN];

  // ---- Palette updated in place every frame ----
  private palNow = makeShoreColors();
  private deepCol: RGB = [0, 0, 0];
  private tealCol: RGB = [0, 0, 0];
  private aquaCol: RGB = [0, 0, 0];
  private foamCol: RGB = [0, 0, 0];
  private sandCol: RGB = [0, 0, 0];
  private wetSandCol: RGB = [0, 0, 0];
  private scratchCol: RGB = [0, 0, 0];

  enter(world: World) {
    this.mapKey[0] = NaN;
    this.bathyKey[0] = NaN;
    this.simTime = 0;
    this.buildBathymetry(world, true);
    this.fitScreenMap(world);
    // Warm up ~20 simulated seconds of real wave propagation so the beach opens mid-tide with
    // offshore swells, outer sandbar whitewater, lingering surf-zone lace and dark wet sand
    const warmDt = 1 / 20;
    for (let s = 0; s < 400; s++) this.stepFluid(warmDt, world);
  }

  count() {
    // Report active wet surf-zone fraction as a lively readout (number of active foamy cells / 100)
    let foamy = 0;
    for (let i = 0; i < SIM_N; i++) if (this.foam[i]! > 0.12) foamy++;
    return Math.round(foamy / 40);
  }

  rescale() {
    // Screen mapping rebuilds cleanly on the next step/draw via fitScreenMap()
  }

  background(world: World) {
    return world.params.shore.background;
  }

  // ---- Bathymetry and screen mapping ------------------------------------------------------------

  /**
   * Builds the seabed & sloping beach bathymetry `b(i, j)`: deep ocean rising over an undulating
   * submerged offshore sandbar, a slight inner trough, and a cusped beach slope.
   */
  private buildBathymetry(world: World, resetWater: boolean) {
    const p = world.params.shore;
    if (!resetWater && this.bathyKey[0] === p.coastCusps && this.bathyKey[1] === p.sandbar) return;
    this.bathyKey[0] = p.coastCusps;
    this.bathyKey[1] = p.sandbar;

    for (let i = 0; i < NU; i++) {
      // Seamless periodic organic cusps and coves along the shoreline so swash fingers naturally
      const cusp =
        p.coastCusps *
        ((sampleTex(FBM_TEX, i, 21.5) - 0.5) * 9.5 +
          (sampleTex(FBM_TEX, i * 2, 77.3) - 0.5) * 4.2 +
          (sampleTex(FBM_TEX, i * 4, 109.1) - 0.5) * 1.8);
      // Submerged sandbar varies along the coast so waves break unevenly and carve rip channels
      const barMod = 0.35 + 0.92 * sampleTex(FBM_TEX, i, 53.7);
      const shoreRow = SHORE_J + cusp;

      for (let j = 0; j < NV; j++) {
        const idx = j * NU + i;
        const s = j - shoreRow;
        let bed: number;
        if (s >= 0) {
          // Gentle upward beach face with subtle 2D sand undulations so swash spreads in irregular lobes
          const micro = p.coastCusps * (sampleTex(FBM_TEX, i * 2.2, j * 2.2) - 0.5) * 0.095;
          bed = s * 0.046 + s * s * 0.00038 + micro;
        } else {
          // Sloping seabed deepening smoothly to DEEP_H offshore
          let depth = Math.min(DEEP_H, -s * 0.048 + s * s * 0.00055);
          // Undulating outer sandbar ~20 sim-cells offshore + deeper inner trough behind it
          const bar = Math.exp(-Math.pow((s + 20) / 4.8, 2));
          const trough = Math.exp(-Math.pow((s + 10) / 4.4, 2));
          depth += trough * 0.12 * p.sandbar;
          depth = Math.max(0.18, depth - p.sandbar * 0.44 * bar * barMod);
          bed = -depth;
        }
        this.b[idx] = bed;
        if (resetWater) {
          this.h[idx] = bed < 0 ? -bed : 0;
          this.vx[idx] = 0;
          this.vy[idx] = 0;
          this.foam[idx] = 0;
          this.age[idx] = 0;
          this.wet[idx] = 0;
        } else {
          // Keep water surface continuous if user drags a bathymetry slider live
          if (this.h[idx]! < 0) this.h[idx] = 0;
        }
      }
    }
  }

  /** Caches each screen cell's continuous sim coordinates (su, sv) and static dry-sand texture. */
  private fitScreenMap(world: World) {
    const p = world.params.shore;
    const w = Math.max(1, Math.ceil(world.cols));
    const h = Math.max(1, Math.ceil(world.rows));
    const k = this.mapKey;
    if (k[0] === w && k[1] === h && k[2] === p.shorePos && k[3] === p.shoreAngle) return;
    k[0] = w;
    k[1] = h;
    k[2] = p.shorePos;
    k[3] = p.shoreAngle;

    this.gridW = w;
    this.gridH = h;
    this.originX = w * 0.5;
    this.originY = h * p.shorePos;
    const rad = (p.shoreAngle * Math.PI) / 180;
    this.tx = Math.cos(rad);
    this.ty = Math.sin(rad);
    this.nx = -this.ty;
    this.ny = this.tx;

    // Fit sim domain comfortably across the viewport so deep ocean, surf zone and dry sand all show
    const diag = Math.sqrt(w * w + h * h);
    this.scaleU = Math.min(0.88, Math.max(0.58, (NU * 0.84) / Math.max(80, diag)));
    this.scaleV = Math.min(0.92, Math.max(0.62, (NV * 0.78) / Math.max(70, Math.min(w, h) * 1.15)));

    const total = w * h;
    if (this.cellSu.length < total) {
      this.cellSu = new Float32Array(total);
      this.cellSv = new Float32Array(total);
      this.cellRand = new Float32Array(total);
      this.cellSandPatch = new Float32Array(total);
      this.cellSandCh = new Uint8Array(total);
    }

    const invW = 1 / w;
    const invH = 1 / h;
    for (let y = 0; y < h; y++) {
      const nyScreen = (y * invH - 0.5) * 2;
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const rx = x + 0.5 - this.originX;
        const ry = y + 0.5 - this.originY;
        const u = rx * this.tx + ry * this.ty;
        const v = rx * this.nx + ry * this.ny;
        this.cellSu[idx] = u * this.scaleU + NU * 0.5;
        this.cellSv[idx] = SHORE_J + v * this.scaleV;

        this.cellRand[idx] = hash2(x, y, SEED);
        // Organic warm/shadow sand patches + soft darkroom edge vignette
        const nxScreen = (x * invW - 0.5) * 2;
        const edgeDist = Math.sqrt(nxScreen * nxScreen * 0.55 + nyScreen * nyScreen * 0.72);
        const vig = Math.max(0.24, 1 - Math.max(0, edgeDist - 0.52) * 0.76);
        const dune = sampleTex(FBM_TEX, x * 0.62, y * 0.62);
        const grain = sampleTex(FBM_TEX, x * 1.85, y * 1.85);
        this.cellSandPatch[idx] = (0.48 + dune * 0.42 + grain * 0.24) * vig;

        const pick = hash2(x, y, SEED + 29);
        this.cellSandCh[idx] = pick < 0.52 ? SAND_DOT : pick < 0.8 ? SAND_COLON : pick < 0.92 ? SAND_COMMA : SAND_TICK;
      }
    }
  }

  /** Resolves the moment's glyph palette from the clock or manual sliders. */
  private updatePalette(world: World) {
    const p = world.params.shore;
    if (p.timeClock) {
      const c = shorePaletteAt(world.clock.minutes, this.palNow);
      this.deepCol = c.deep;
      this.tealCol = c.teal;
      this.aquaCol = c.aqua;
      this.foamCol = c.foam;
      this.sandCol = c.sand;
      this.wetSandCol = c.wetSand;
    } else {
      this.deepCol = rgb(p.colDeep);
      this.tealCol = rgb(p.colTeal);
      this.aquaCol = rgb(p.colAqua);
      this.foamCol = rgb(p.colFoam);
      this.sandCol = rgb(p.colSand);
      this.wetSandCol = rgb(p.colWetSand);
    }
  }

  // ---- 2D Shallow-Water PDE Solver & Advected Foam ----------------------------------------------

  /** Advances the 2D shallow-water fluid, velocity-advected surf foam, and sand wetness by `dt`. */
  private stepFluid(dt: number, world: World) {
    const p = world.params.shore;
    // Two substeps keep CFL well below 0.25 even during steep wave breaking or strong clicks
    const subDt = dt * 0.5;
    for (let s = 0; s < 2; s++) {
      this.simTime += subDt;
      this.stepShallowWater(subDt, world);
    }
    this.stepFoamAndWet(dt, world, p.foamGen, p.foamLife, p.dryTime);
  }

  /**
   * One positivity-preserving staggered-grid Saint-Venant substep:
   * 1. Hydrostatic wet/dry momentum update with implicit shallow-water friction.
   * 2. Flux-limited upwind continuity update (guarantees h >= 0 everywhere).
   * 3. Deep-water wave-group boundary forcing with absorbing sponge layer (zero tank reflections).
   */
  private stepShallowWater(dt: number, world: World) {
    const p = world.params.shore;
    const b = this.b;
    const h = this.h;
    const hNext = this.hNext;
    const vx = this.vx;
    const vy = this.vy;
    const fx = this.fx;
    const fy = this.fy;
    const gDt = GRAVITY * dt;
    const fricBase = p.friction;
    const maxFluxScale = 0.24 / dt; // 4 faces * 0.24 = 0.96 < 1 guarantees hNext >= 0

    // ---- 1. Update staggered face velocities (vx, vy) from hydrostatic surface gradient ----
    for (let j = 0; j < NV; j++) {
      const row = j * NU;
      const nextRow = j + 1 < NV ? row + NU : -1;
      for (let i = 0; i < NU; i++) {
        const idx = row + i;
        const hL = h[idx]!;
        const bL = b[idx]!;
        const etaL = bL + hL;

        // East face (wraps periodically along the coast)
        const idxR = row + ((i + 1) & NU_MASK);
        const hR = h[idxR]!;
        const bR = b[idxR]!;
        const etaR = bR + hR;

        let u = vx[idx]!;
        if ((hL < DRY_EPS && (hR < DRY_EPS || etaR <= bL)) || (hR < DRY_EPS && etaL <= bR)) {
          u = 0;
        } else {
          const hFace = 0.5 * (hL + hR);
          u -= gDt * (etaR - etaL);
          // Physical shallow-water friction (~1/h^2): nearly frictionless in deep ocean so swells
          // travel cleanly and shoal, ramping up smoothly in thin swash over the beach slope
          const fric = 0.012 + (fricBase * 0.024) / (hFace * hFace + 0.028);
          u /= 1 + fric * dt;
          if (u > MAX_VEL) u = MAX_VEL;
          else if (u < -MAX_VEL) u = -MAX_VEL;
        }
        vx[idx] = u;
        const hUpX = u >= 0 ? hL : hR;
        const capX = hUpX * maxFluxScale;
        let qx = u * hUpX;
        if (qx > capX) qx = capX;
        else if (qx < -capX) qx = -capX;
        fx[idx] = qx;

        // South face (shoreward direction; closed wall at upper dry beach j = NV - 1)
        if (nextRow < 0) {
          vy[idx] = 0;
          fy[idx] = 0;
        } else {
          const idxD = nextRow + i;
          const hD = h[idxD]!;
          const bD = b[idxD]!;
          const etaD = bD + hD;

          let v = vy[idx]!;
          if ((hL < DRY_EPS && (hD < DRY_EPS || etaD <= bL)) || (hD < DRY_EPS && etaL <= bD)) {
            v = 0;
          } else {
            const hFace = 0.5 * (hL + hD);
            v -= gDt * (etaD - etaL);
            const fric = 0.012 + (fricBase * 0.024) / (hFace * hFace + 0.028);
            v /= 1 + fric * dt;
            if (v > MAX_VEL) v = MAX_VEL;
            else if (v < -MAX_VEL) v = -MAX_VEL;
          }
          vy[idx] = v;
          const hUpY = v >= 0 ? hL : hD;
          const capY = hUpY * maxFluxScale;
          let qy = v * hUpY;
          if (qy > capY) qy = capY;
          else if (qy < -capY) qy = -capY;
          fy[idx] = qy;
        }
      }
    }

    // ---- 2. Positivity-preserving continuity update for h ----
    for (let j = 0; j < NV; j++) {
      const row = j * NU;
      const prevRow = j > 0 ? row - NU : -1;
      for (let i = 0; i < NU; i++) {
        const idx = row + i;
        const idxW = row + ((i - 1) & NU_MASK);
        const fInX = fx[idxW]! - fx[idx]!;
        const fInY = (prevRow >= 0 ? fy[prevRow + i]! : 0) - fy[idx]!;
        let nh = h[idx]! + dt * (fInX + fInY);
        if (nh < 0) nh = 0;
        hNext[idx] = nh;
      }
    }
    // Swap h buffers without allocating
    this.h = hNext;
    this.hNext = h;
    const hCur = this.h;

    // ---- 3. Deep-water wave-group maker + absorbing sponge (rows 0..7) ----
    // Integer periodic harmonics along u guarantee zero wrap seam where i = 127 meets i = 0
    const t = this.simTime;
    const c0 = Math.sqrt(GRAVITY * DEEP_H);
    const omega1 = TAU / Math.max(3, p.wavePeriod);
    const k1 = omega1 / c0;
    const m1 = Math.round(p.waveAngle * 2); // -2..2 integer cycles around NU
    const ku1 = (m1 * TAU) / NU;

    // Secondary slower cross-swell creates natural wave sets (larger groups alternating with lulls)
    const omega2 = omega1 * 0.72;
    const k2 = omega2 / c0;
    const m2 = m1 === 0 ? 1 : -Math.sign(m1);
    const ku2 = (m2 * TAU) / NU;

    // Third gentle shorter chop component breaks uniformity along each wave crest
    const omega3 = omega1 * 1.37;
    const k3 = omega3 / c0;
    const ku3 = (2 * TAU) / NU;

    const baseAmp = 0.34 * p.waveHeight;
    const velScale = Math.sqrt(GRAVITY / DEEP_H);

    for (let j = 0; j < 8; j++) {
      const w = 1 - j / 8;
      const relax = w * w * Math.min(1, dt * 5.2);
      const row = j * NU;
      for (let i = 0; i < NU; i++) {
        const idx = row + i;
        const ph1 = k1 * j + ku1 * i - omega1 * t;
        const ph2 = k2 * j + ku2 * i - omega2 * t + 1.4;
        const ph3 = k3 * j + ku3 * i - omega3 * t + 2.9;
        // Slow wave-group envelope so 2-3 calm surges alternate with quieter sets
        const group = 0.68 + 0.32 * Math.sin(t * 0.17 + i * (TAU / NU) * 0.5);
        // Slightly asymmetric Stokes-like profile (sharper crests, flatter troughs)
        const s1 = Math.sin(ph1);
        const crest1 = s1 + 0.2 * (s1 * s1 - 0.5);
        const etaT = baseAmp * group * (0.62 * crest1 + 0.26 * Math.sin(ph2) + 0.12 * Math.sin(ph3));
        const hT = Math.max(0.05, -b[idx]! + etaT);
        const vyT = etaT * velScale;
        hCur[idx] = hCur[idx]! + (hT - hCur[idx]!) * relax;
        vy[idx] = vy[idx]! + (vyT - vy[idx]!) * relax;
        vx[idx] *= 1 - relax * 0.45;
      }
    }
  }

  /**
   * Semi-Lagrangian advection of surf-zone foam and foam age along the true 2D water velocity field,
   * physical foam generation (breaking bores, backwash collisions, swash run-up), and sand wetness.
   */
  private stepFoamAndWet(dt: number, _world: World, foamGen: number, foamLife: number, dryTime: number) {
    const h = this.h;
    const b = this.b;
    const vx = this.vx;
    const vy = this.vy;
    const foam = this.foam;
    const foamNext = this.foamNext;
    const age = this.age;
    const ageNext = this.ageNext;
    const wet = this.wet;

    const waterDecay = Math.exp(-dt / Math.max(1.5, foamLife));
    const sandDecay = Math.exp(-dt / Math.max(0.7, foamLife * 0.36));
    const ageRate = dt / Math.max(1.2, foamLife * 0.38);
    const dryRate = dt / Math.max(1, dryTime);
    const advDt = dt * 1.18;

    for (let j = 0; j < NV; j++) {
      const row = j * NU;
      const prevRow = j > 0 ? row - NU : row;
      const nextRow = j + 1 < NV ? row + NU : row;

      for (let i = 0; i < NU; i++) {
        const idx = row + i;
        const iW = (i - 1) & NU_MASK;
        const hC = h[idx]!;
        const bC = b[idx]!;

        // Cell-centred 2D fluid velocity
        const uC = 0.5 * (vx[row + iW]! + vx[idx]!);
        const vC = 0.5 * ((j > 0 ? vy[prevRow + i]! : vy[idx]!) + vy[idx]!);

        // ---- 1. Semi-Lagrangian advection of foam & age along (uC, vC) ----
        // Foam in moving water drifts with the flow; stranded foam on dry sand stays put
        let fAdv: number;
        let aAdv: number;
        if (hC > 0.012) {
          let srcU = i - uC * advDt;
          let srcV = j - vC * advDt;
          if (srcV < 0) srcV = 0;
          else if (srcV > NV - 1.001) srcV = NV - 1.001;
          // Wrap srcU periodically into [0, NU)
          srcU = srcU + 4096;
          const x0 = srcU | 0;
          const y0 = srcV | 0;
          const fx = srcU - x0;
          const fy = srcV - y0;
          const ix0 = x0 & NU_MASK;
          const ix1 = (x0 + 1) & NU_MASK;
          const r0 = y0 * NU;
          const r1 = (y0 + 1 < NV ? y0 + 1 : y0) * NU;

          const f00 = foam[r0 + ix0]!;
          const f10 = foam[r0 + ix1]!;
          const f01 = foam[r1 + ix0]!;
          const f11 = foam[r1 + ix1]!;
          fAdv = f00 + (f10 - f00) * fx + (f01 - f00) * fy + (f00 - f10 - f01 + f11) * fx * fy;

          const a00 = age[r0 + ix0]!;
          const a10 = age[r0 + ix1]!;
          const a01 = age[r1 + ix0]!;
          const a11 = age[r1 + ix1]!;
          aAdv = a00 + (a10 - a00) * fx + (a01 - a00) * fy + (a00 - a10 - a01 + a11) * fx * fy;
        } else {
          fAdv = foam[idx]!;
          aAdv = age[idx]!;
        }

        // ---- 2. Physical foam generation sources (only outside the deep-water sponge) ----
        let emit = 0;
        if (j >= 8 && hC > 0.008) {
          const etaC = bC + hC;
          const etaS = b[nextRow + i]! + h[nextRow + i]!;
          const frontSlope = etaC - etaS; // steep positive drop on the shoreward face of a wave

          // (a) Spilling / breaking bore crest (fires over the outer sandbar AND inner surf zone!)
          if (vC > 0.32 && frontSlope > 0.025 && hC < 1.05) {
            const steep = Math.min(1, (frontSlope - 0.025) * 14);
            const shallowBoost = Math.max(0.22, 1.05 - hC * 0.85);
            emit += steep * Math.min(1.15, (vC - 0.2) * 0.75) * shallowBoost * 1.45 * foamGen * dt;
          }

          // (b) Backwash vs incoming bore collision (hydraulic jump: strong negative divergence)
          const div = vx[idx]! - vx[row + iW]! + (vy[idx]! - (j > 0 ? vy[prevRow + i]! : vy[idx]!));
          if (div < -0.11) {
            const conv = Math.min(1.1, (-div - 0.11) * 2.1);
            // Extra burst when incoming shoreward flow directly rams seaward backwash
            const opposing = j > 0 && vy[prevRow + i]! > 0.18 && vy[idx]! < -0.05 ? 1.85 : 1.0;
            emit += conv * opposing * 1.05 * foamGen * dt;
          }

          // (c) Aerated swash leading edge rushing across shallow sand
          if (hC < 0.19 && vC > 0.24 && bC > -0.12) {
            emit += Math.min(1, (vC - 0.15) * 0.85) * (1 - hC / 0.21) * 1.25 * foamGen * dt;
          }
        }

        // ---- 3. Combine, age, and decay ----
        // Foam persists longer floating over water (creating real foam BEHIND the wave),
        // and dissolves faster when stranded on uncovered sand
        const decay = hC > 0.045 ? waterDecay : sandDecay;
        let fNew = fAdv * decay;
        let aNew = Math.min(1, aAdv + ageRate);
        if (emit > 0) {
          fNew = Math.min(1.25, fNew + emit);
          // Fresh whitewater resets local age toward 0 (dense churning white before breaking into lace)
          const fresh = Math.min(1, (emit * 3.0) / (fNew + 0.1));
          aNew *= 1 - fresh;
        }
        // Clear sponge edge so foam never wraps/piles up at j = 0
        if (j < 6) fNew *= j / 6;
        foamNext[idx] = fNew > 0.004 ? fNew : 0;
        ageNext[idx] = fNew > 0.004 ? aNew : 1;

        // ---- 4. Dynamic wet sand (darkens on real run-up, slowly dries after pull-back) ----
        if (bC > -0.06) {
          if (hC > 0.008) {
            const wNext = wet[idx]! + dt * 6.0;
            wet[idx] = wNext > 1 ? 1 : wNext;
          } else if (wet[idx]! > 0) {
            const slopeBias = 0.72 + 0.5 * Math.min(1, Math.max(0, bC * 1.4));
            const wNext = wet[idx]! - dryRate * slopeBias;
            wet[idx] = wNext > 0 ? wNext : 0;
          }
        } else {
          wet[idx] = 1;
        }
      }
    }

    // Swap foam and age double buffers without allocating
    this.foam = foamNext;
    this.foamNext = foam;
    this.age = ageNext;
    this.ageNext = age;
  }

  // ---- Input and fixed step ---------------------------------------------------------------------

  /** Injects a real physical wave crest & shoreward momentum pulse into the 2D shallow-water grid. */
  pointerDown(x: number, y: number, world: World) {
    this.fitScreenMap(world);
    const p = world.params.shore;
    const rx = x - this.originX;
    const ry = y - this.originY;
    const u = rx * this.tx + ry * this.ty;
    const v = rx * this.nx + ry * this.ny;
    const su = u * this.scaleU + NU * 0.5;
    let sv = SHORE_J + v * this.scaleV;

    // If clicked over water, drop a subtle ripple; if clicked on dry sand, gather a wave just offshore
    if (sv < SHORE_J - 2) {
      world.effects.ripple(x, y, world.params.ripple.life * 0.7, 0.55);
      sv = Math.max(10, sv);
    } else {
      sv = SHORE_J - 11;
    }

    const amp = 0.42 * p.clickPulse;
    const radU = 14;
    const radV = 5.5;
    const j0 = Math.max(6, Math.floor(sv - radV * 2));
    const j1 = Math.min(SHORE_J + 4, Math.ceil(sv + radV * 2));
    const iCenter = Math.round(su);

    for (let j = j0; j <= j1; j++) {
      const dv = (j - sv) / radV;
      const ev = Math.exp(-dv * dv);
      const row = j * NU;
      for (let du = -radU * 2; du <= radU * 2; du++) {
        const i = (iCenter + du) & NU_MASK;
        const idx = row + i;
        if (this.b[idx]! > 0.04) continue; // only inject into submerged water
        const eu = Math.exp(-Math.pow(du / radU, 2));
        const g = ev * eu;
        if (g < 0.02) continue;
        this.h[idx] += amp * g;
        this.vy[idx] += amp * g * 3.4;
      }
    }
  }

  pointerUp() {
    // Nothing on release: the physical wave impulse begins immediately on pointerDown.
  }

  step(dt: number, world: World) {
    this.buildBathymetry(world, false);
    this.fitScreenMap(world);
    this.stepFluid(dt, world);
  }

  // ---- Pure-ASCII 3D Depth & Reticulated Foam Rendering -----------------------------------------

  draw(r: GlyphRenderer, world: World) {
    this.fitScreenMap(world);
    this.updatePalette(world);

    const p = world.params.shore;
    const gOp = 0.78 + 0.22 * world.params.world.glyphOpacity;
    const w = this.gridW;
    const h = this.gridH;
    const t = this.simTime;
    const laceStrength = p.foamLace;
    const waterGlow = p.waterGlow;
    const sandGlow = p.sandBrightness;

    const hGrid = this.h;
    const bGrid = this.b;
    const fGrid = this.foam;
    const aGrid = this.age;
    const wGrid = this.wet;
    const col = this.scratchCol;

    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const cIdx = rowOff + x;
        const su = this.cellSu[cIdx]!;
        let sv = this.cellSv[cIdx]!;
        if (sv < 1) sv = 1;
        else if (sv > NV - 2.001) sv = NV - 2.001;

        // Bilinear lookup into the 2D shallow-water grid
        const sx = su + 4096;
        const i0 = sx | 0;
        const j0 = sv | 0;
        const fx = sx - i0;
        const fy = sv - j0;
        const ix0 = i0 & NU_MASK;
        const ix1 = (i0 + 1) & NU_MASK;
        const r0 = j0 * NU;
        const r1 = (j0 + 1) * NU;

        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        const hVal = hGrid[r0 + ix0]! * w00 + hGrid[r0 + ix1]! * w10 + hGrid[r1 + ix0]! * w01 + hGrid[r1 + ix1]! * w11;
        const bVal = bGrid[r0 + ix0]! * w00 + bGrid[r0 + ix1]! * w10 + bGrid[r1 + ix0]! * w01 + bGrid[r1 + ix1]! * w11;
        const fVal = fGrid[r0 + ix0]! * w00 + fGrid[r0 + ix1]! * w10 + fGrid[r1 + ix0]! * w01 + fGrid[r1 + ix1]! * w11;
        const aVal = aGrid[r0 + ix0]! * w00 + aGrid[r0 + ix1]! * w10 + aGrid[r1 + ix0]! * w01 + aGrid[r1 + ix1]! * w11;
        const wetV = wGrid[r0 + ix0]! * w00 + wGrid[r0 + ix1]! * w10 + wGrid[r1 + ix0]! * w01 + wGrid[r1 + ix1]! * w11;
        const randV = this.cellRand[cIdx]!;

        // ---- 1. Surf-zone foam (reticulated Worley cellular lace) & 3D water surface ----
        let foamVis = 0;
        if (fVal > 0.025) {
          // Domain-warped coordinates give foam natural organic eddies & polygonal bubble cells
          const wx = sampleTex(WARP_X, su * 0.95 + t * 0.1, sv * 0.9 - t * 0.14) * 5.2;
          const wy = sampleTex(WARP_Y, su * 0.95 - t * 0.08, sv * 0.9 + t * 0.12) * 5.2;
          const cloud = sampleTex(FBM_TEX, (su + wx) * 1.35, (sv + wy) * 1.15);
          const worley = sampleTex(WORLEY_TEX, (su + wx * 0.72) * 1.55, (sv + wy * 0.72) * 1.4);

          // Crisp cellular web: dark glassy water windows inside thin polygonal bubble walls
          const web = Math.max(0, (worley - 0.18) / 0.82);
          const cloudCut = Math.max(0, (cloud - 0.22) / 0.78);

          // Fresh churning bore (aVal near 0) is frothy whitewater with ragged holes;
          // aging foam drifting behind the wave breaks cleanly into Worley honeycomb lace
          const maturity = Math.min(1, Math.max(0, (aVal - 0.04) / 0.48));
          const denseTex = 0.2 + 1.05 * cloudCut;
          const laceTex = web * (0.28 + 1.05 * cloudCut) * 1.25;
          const blend = maturity * laceStrength;
          const tex = denseTex + (laceTex - denseTex) * blend;

          foamVis = fVal * tex;
        }

        // 3D heightfield slope lighting & shallow subsurface turquoise glow
        let waterVis = 0;
        let subsurf = 0;
        if (hVal > 0.014 && waterGlow > 0.01) {
          // Central surface-elevation gradient (eta = b + h) at nearest sim cell for fast 3D shading
          const rM = (j0 > 0 ? j0 - 1 : 0) * NU;
          const rP = (j0 + 1 < NV ? j0 + 1 : NV - 1) * NU;
          const iW = (ix0 - 1) & NU_MASK;
          const iE = (ix0 + 1) & NU_MASK;
          const etaN = bGrid[rM + ix0]! + hGrid[rM + ix0]!;
          const etaS = bGrid[rP + ix0]! + hGrid[rP + ix0]!;
          const etaW = bGrid[r0 + iW]! + hGrid[r0 + iW]!;
          const etaE = bGrid[r0 + iE]! + hGrid[r0 + iE]!;
          const dEtaV = etaS - etaN; // < 0 on steep shoreward front face, > 0 on rising back slope
          const dEtaU = etaE - etaW;
          const eta = bVal + hVal;

          // Subtle micro-ripple texture on lit water slopes
          const rip = sampleTex(FBM_TEX, su * 1.45 + t * 0.18, sv * 1.45 - t * 0.55);

          // Back slope catches sky light; steep front trough drops dark for real 3D wave volume
          const backLit = Math.max(0, dEtaV * 4.6 + dEtaU * 1.2);
          const troughShadow = Math.max(0.12, Math.min(1, 1 + dEtaV * 3.4));
          const crestLift = Math.max(0, eta * 2.5);

          // Subsurface emerald/turquoise scatter peaks in shallow translucent crests
          const shallowBand = Math.max(0, 1 - Math.abs(hVal - 0.35) / 0.55);
          subsurf = shallowBand * (0.3 + crestLift * 0.95) * troughShadow * (0.55 + 0.65 * rip);

          // Deep-water swells stay moody and calm while remaining visible as dark-teal ridges
          const depthFade = Math.max(0.42, Math.min(1, 1.28 - hVal * 0.4));
          waterVis =
            ((backLit * 0.72 + crestLift * 0.42) * (0.45 + 0.75 * rip) + subsurf * 0.5) * waterGlow * depthFade;
        }

        const totalSurf = foamVis > waterVis ? foamVis + waterVis * 0.18 : waterVis + foamVis * 0.45;
        if (totalSurf > 0.065) {
          const clamped = totalSurf > 1 ? 1 : totalSurf;
          const rampPos = Math.min(RAMP_MAX, Math.max(1, Math.floor(clamped * RAMP_MAX + (randV - 0.5) * 0.45)));

          // Rich 4-stop coastal colour curve: deep swells stay moody teal, trailing Worley lace
          // glows sea-glass turquoise/aqua, and dense fresh breaking crests rise cleanly to white
          const freshBoost = Math.max(0, 1 - aVal * 1.3);
          const whiten = Math.min(1, Math.max(0, (foamVis - 0.48) / 0.44) * (0.55 + 0.45 * freshBoost));
          if (clamped < 0.34) {
            const k = clamped / 0.34;
            mixInto(col, this.deepCol, this.tealCol, k);
          } else if (whiten < 0.05) {
            const k = Math.min(1, (clamped - 0.34) / 0.36 + subsurf * 0.25);
            mixInto(col, this.tealCol, this.aquaCol, k);
          } else {
            mixInto(col, this.aquaCol, this.foamCol, whiten);
          }
          const alpha = Math.min(0.99, (0.36 + clamped * 0.64) * gOp);
          r.push(x, y, 0, packRgb(col, alpha), RAMP[rampPos]!);
          continue;
        }

        // ---- 2. High-contrast dark wet sand & warm stippled dry sand ----
        if (bVal > -0.02 && hVal <= 0.025 && sandGlow > 0.01) {
          const patch = this.cellSandPatch[cIdx]!;
          // Freshly washed sand drops deeply dark right behind the receding foam
          const dryness = 1 - wetV * 0.87;
          const shoreFade = bVal < 0.06 ? (bVal + 0.02) / 0.08 : 1;
          const lum = patch * dryness * shoreFade * sandGlow * (0.5 + 0.9 * randV);
          if (lum <= 0.06) continue;

          mixInto(col, this.wetSandCol, this.sandCol, dryness);
          const ch = lum > 0.64 ? SAND_COLON : this.cellSandCh[cIdx]!;
          const alpha = Math.min(0.94, lum * 0.88 * gOp);
          r.push(x, y, 0, packRgb(col, alpha), ch);
        }
      }
    }
  }
}

/** Writes the linear blend of RGB colours a and b (k in [0, 1]) into out without allocating. */
function mixInto(out: RGB, a: RGB, b: RGB, k: number) {
  out[0] = a[0] + (b[0] - a[0]) * k;
  out[1] = a[1] + (b[1] - a[1]) * k;
  out[2] = a[2] + (b[2] - a[2]) * k;
}
