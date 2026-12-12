import { resolveOEMAsset, type OEMPoint, type OEMPointType, type OEMResources } from '@opendfieldmap/core';
import { MarkerMotionPool } from '../../packages/map/src/atlos/canvas/canvasMarkerMotion';
import { MarkerPainter, type MarkerArt } from '../../packages/map/src/atlos/canvas/canvasMarkerPaint';

interface Anchor {
  id: string;
  tier: number;
  screen: { x: number; y: number; z: number };
}

type Occluded = (x: number, y: number, depth: number) => boolean;

interface Target {
  id: string;
  art: MarkerArt;
  pair?: MarkerArt;
  occluded?: Occluded;
  x: number;
  y: number;
  z: number;
  scale: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// Layers probes the centre and four inset edges before disabling a whole target.
function covered(occluded: Occluded, x: number, y: number, z: number, size: number) {
  const radius = size * 0.32;
  return (
    occluded(x, y, z) &&
    occluded(x - radius, y, z) &&
    occluded(x + radius, y, z) &&
    occluded(x, y - radius, z) &&
    occluded(x, y + radius, z)
  );
}

// Every marker fits in one cell's width and height, including its side icon.
// Index by the top-left corner and check exact bounds to avoid flicker when panning across cell edges.
const cellSize = 80;

function freeCell(grid: Map<number, Target[]>, stride: number, marker: Target) {
  const { left, top, right, bottom } = marker;
  const key = Math.floor(top / cellSize) * stride + Math.floor(left / cellSize);
  for (let row = key - stride; row <= key + stride; row += stride) {
    for (let i = row - 1; i <= row + 1; i++) {
      const cell = grid.get(i);
      if (!cell) continue;
      for (const other of cell) {
        if (left < other.right && right > other.left && top < other.bottom && bottom > other.top) return;
      }
    }
  }
  return key;
}

function place(grid: Map<number, Target[]>, stride: number, marker: Target) {
  // Defer terrain probes until after cheap collision rejection. Only reserve
  // space for the side icon if both it and the primary are visible.
  let key = freeCell(grid, stride, marker);
  if (key === undefined) return false;
  const { occluded, x, y, z, art, pair, scale } = marker;
  const center = art.noFrame ? y : y - 16 * scale;
  if (occluded && covered(occluded, x, center, z, (art.noFrame ? 50 : 32) * scale)) return false;
  if (pair && (!occluded || !covered(occluded, x + 36 * scale, center, z, 40 * scale))) {
    marker.art = pair;
    marker.right = x + 56 * scale;
    marker.top = center - 20 * scale;
    key = freeCell(grid, stride, marker);
    if (key === undefined) return false;
  }
  const cell = grid.get(key);
  if (cell) cell.push(marker);
  else grid.set(key, [marker]);
  return true;
}

export function createLayerMarkers(
  resources: OEMResources,
  types: Record<string, OEMPointType>,
  redraw: () => void,
) {
  const decoded = new Set<string>();
  const painter = new MarkerPainter(2, (url) => {
    decoded.add(url);
    redraw();
  });
  const motions = new MarkerMotionPool();
  const artwork = new Map<string, { primary: MarkerArt; pair?: MarkerArt }>();
  const targets: Target[] = [];

  function draw(
    ctx: CanvasRenderingContext2D,
    anchors: readonly Anchor[],
    points: ReadonlyMap<string, OEMPoint>,
    visible: readonly string[] | '*',
    selected: string | undefined,
    tier: number,
    zoom: number,
    occluded: Occluded,
  ) {
    targets.length = 0;
    const ratio = ctx.getTransform().a;
    const width = ctx.canvas.width / ratio;
    const height = ctx.canvas.height / ratio;
    const allowed = visible === '*' ? undefined : new Set(visible);
    const scale = Math.min(1, Math.max(0.75, Math.sqrt(zoom)));
    const candidates: Target[] = [];
    for (const {
      id,
      screen: { x, y, z },
      tier: level,
    } of anchors) {
      if (!(x >= 0 && x <= width && y >= 0 && y <= height && Math.abs(z) <= 1)) continue;
      const point = points.get(id);
      if (!point) continue;
      const active = selected === id;
      if (!active && ((tier !== 0 && level !== tier) || (allowed && !allowed.has(point.type)))) continue;
      let icons = artwork.get(point.type);
      if (!icons) {
        const type = types[point.type];
        if (!type?.icon) continue;
        const primary = {
          image: resolveOEMAsset(resources.baseUrl, type.icon),
          subImage: '',
          noFrame: !!type.noFrame && !type.subIcon,
          tier: '',
        };
        const pair = type.subIcon
          ? { ...primary, subImage: resolveOEMAsset(resources.baseUrl, type.subIcon) }
          : undefined;
        icons = { primary, pair };
        artwork.set(point.type, icons);
        painter.preload(primary.image);
        if (pair) painter.preload(pair.subImage);
      }
      const { primary, pair } = icons;
      if (!decoded.has(primary.image)) continue;

      // The painter centres frameless art on the anchor and lifts the framed disc by 16 CSS pixels.
      const size = active ? 1 : scale;
      const half = primary.noFrame ? 25 : 18;
      const center = primary.noFrame ? y : y - 16 * size;
      candidates.push({
        id,
        art: primary,
        pair: pair && decoded.has(pair.subImage) ? pair : undefined,
        occluded: active ? undefined : occluded,
        x,
        y,
        z,
        scale: size,
        left: x - half * size,
        right: x + half * size,
        top: center - half * size,
        bottom: y + (primary.noFrame ? 25 : 11) * size,
      });
    }

    // Nearest NDC depth wins after selection. IDs break depth ties independently of load order.
    candidates.sort(
      (a, b) =>
        Number(b.id === selected) - Number(a.id === selected) || a.z - b.z || a.id.localeCompare(b.id),
    );
    const grid = new Map<number, Target[]>();
    const stride = Math.ceil(width / cellSize) + 2;
    for (const candidate of candidates) {
      if (place(grid, stride, candidate)) targets.push(candidate);
    }
    for (let i = targets.length - 1; i >= 0; i--) {
      const { id, art, x, y, scale } = targets[i];
      const active = id === selected;
      const motion = motions.transition(motions.initial, +active, 0, art.noFrame, false);
      // Keep the selected colour and arrow without the map's outer highlight.
      if (active) motion.ringAlpha.jump(0);
      // Use settled SDK poses. Repainting after an image decodes must not restart selection.
      const sprite = painter.sprite(art, motion, 1000);
      ctx.drawImage(
        sprite.canvas,
        x + sprite.x * scale,
        y + sprite.y * scale,
        sprite.width * scale,
        sprite.height * scale,
      );
    }
  }

  function pick(x: number, y: number, touch: boolean) {
    let nearest: string | undefined;
    let distance = 10 ** 2;
    // Match the map's 32px bottom-anchored or 50px centred targets, excluding decorative rings.
    for (const target of targets) {
      const { art, scale } = target;
      const side = art.subImage && x >= target.x + 16 * scale;
      const half = (side ? 20 : art.noFrame ? 25 : 16) * scale;
      const cx = target.x + (side ? 36 * scale : 0);
      const cy = target.y - (art.noFrame ? 0 : 16 * scale);
      const dx = Math.max(0, Math.abs(x - cx) - half);
      const dy = Math.max(0, Math.abs(y - cy) - half);
      const squared = dx * dx + dy * dy;
      if (squared && (!touch || squared >= distance)) continue;
      // Clamp touch slop to the nearest pixel on the target before testing depth.
      if (target.occluded?.(x - Math.sign(x - cx) * dx, y - Math.sign(y - cy) * dy, target.z)) continue;
      if (!squared) return target.id;
      distance = squared;
      nearest = target.id;
    }
    return nearest;
  }

  return {
    draw,
    pick,
    destroy() {
      painter.dispose();
      artwork.clear();
      decoded.clear();
      targets.length = 0;
    },
  };
}
