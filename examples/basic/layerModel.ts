import type { OEMLayer } from '@opendfieldmap/core';
import { createLayerOcclusion } from './layerOcclusion';
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Plane,
  Vector3,
} from 'three';

type Geometry = Pick<OEMLayer['batches'][number], 'positions' | 'indices'>;

const heightScale = 1.6;
export const direction = new Vector3(0.73, 0.59, 1).normalize();
const view = new Matrix4().lookAt(direction, new Vector3(), new Vector3(0, 1, 0)).transpose();
const low = new Color(0x9b72ac);
const middle = new Color(0x567fba);
const high = new Color(0xdfad65);

// Match the Layers display frame. The published anchor always retains its original game Y.
function elevation(level: string, y: number) {
  if (level !== 'indie_dg007' || y <= 300) return y;
  return y >= 2140 ? y - 1740 : 300 + ((y - 300) * 100) / 1840;
}

function geometry({ positions, indices }: Geometry) {
  const result = new BufferGeometry();
  result.setAttribute('position', new BufferAttribute(positions, 3));
  result.setIndex(new BufferAttribute(indices, 1));
  result.computeVertexNormals();
  return result;
}

// Test the one-unit cutoff in game space, before stretching or compressing elevation.
function rim({ positions: game, indices }: Geometry, positions: Float32Array, colors: Float32Array) {
  const vertices = positions.length / 3;
  const edges = new Map<number, number>();
  const next = (i: number) => (i % 3 === 2 ? i - 2 : i + 1);
  let count = 0;
  for (let i = 0; i < indices.length; i++) {
    const a = indices[i],
      b = indices[next(i)];
    const dx = game[a * 3] - game[b * 3],
      dy = game[a * 3 + 1] - game[b * 3 + 1],
      dz = game[a * 3 + 2] - game[b * 3 + 2];
    if (dx * dx + dy * dy + dz * dz < 1) continue;
    const key = Math.min(a, b) * vertices + Math.max(a, b);
    const first = edges.get(key);
    if (first === undefined) {
      edges.set(key, i);
      count++;
    } else if (first >= 0) {
      // Some edges belong to more than two faces. They stay internal after the second face.
      edges.set(key, -1);
      count--;
    }
  }
  const sides = new Float32Array(count * 12);
  const shades = new Float32Array(sides.length);
  const triangles = new Uint32Array(count * 6);
  let offset = 0;
  for (const edge of edges.values()) {
    if (edge < 0) continue;
    const a = indices[edge] * 3,
      b = indices[next(edge)] * 3;
    for (let corner = 0; corner < 4; corner++) {
      const source = corner % 2 ? b : a;
      const target = (offset + corner) * 3;
      for (let axis = 0; axis < 3; axis++) {
        sides[target + axis] = positions[source + axis];
        shades[target + axis] = colors[source + axis] * (corner < 2 ? 0.72 : 0.43);
      }
      if (corner >= 2) sides[target + 1] -= 1.25;
    }
    // The parent reflects Z for both meshes. Reverse the surface edge to face the rim outward.
    triangles.set([offset, offset + 2, offset + 1, offset + 1, offset + 2, offset + 3], (offset / 4) * 6);
    offset += 4;
  }
  const result = geometry({ positions: sides, indices: triangles });
  result.setAttribute('color', new BufferAttribute(shades, 3));
  return result;
}

export function createLayerModel(layer: OEMLayer) {
  const terrain = new Group();
  const landmarks = new Group();
  // Reflect Unity north once on the parent so Three also corrects front-face winding.
  terrain.scale.z = landmarks.scale.z = -1;
  const bounds = new Box3();
  for (const batch of layer.batches) bounds.union(new Box3().setFromArray(batch.positions));
  const height = (y: number) => elevation(layer.level, y) * heightScale;
  const min = height(bounds.min.y);
  // Reconstruct the Layers legend from game elevation, even across the compressed tower gap.
  const start = Math.round(bounds.min.y / 10) * 10;
  const range = Math.max(10, Math.round(bounds.max.y / 10) * 10 - start);
  const surface = new MeshStandardMaterial({
    vertexColors: true,
    side: DoubleSide,
    roughness: 0.86,
    forceSinglePass: true,
  });
  const muted = surface.clone();
  muted.transparent = true;
  muted.depthWrite = false;
  muted.opacity = 0.13;
  const materials = new Set([surface, muted]);
  const color = new Color();
  const point = new Vector3();
  const floors = layer.batches.map((batch) => {
    const projected = new Box3();
    const positions = batch.positions.slice();
    const colors = new Float32Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      const t = Math.max(0, Math.min(1, (positions[i + 1] - start) / range));
      const u = t <= 0.52 ? t / 0.52 : (t - 0.52) / 0.48;
      color.lerpColors(t <= 0.52 ? low : middle, t <= 0.52 ? middle : high, u * u * (3 - 2 * u));
      if (!batch.id) color.multiplyScalar(0.9);
      color.toArray(colors, i);
      positions[i + 1] = height(positions[i + 1]);
      point.set(positions[i], positions[i + 1], -positions[i + 2]).applyMatrix4(view);
      projected.expandByPoint(point);
    }
    const data = { positions, indices: batch.indices };
    const mesh = new Mesh(geometry(data), surface);
    mesh.geometry.setAttribute('color', new BufferAttribute(colors, 3));
    const sides = new Mesh(rim(batch, positions, colors), surface);
    mesh.add(sides);
    terrain.add(mesh);
    return { id: batch.id, mesh, sides, projected };
  });

  const tierById = new Map(layer.floors.map(({ id, number }) => [id, number]));
  function emphasize(floorId = 0) {
    // Layers groups separate floor IDs by tier. Tier zero returns to the overview.
    const tier = tierById.get(floorId) ?? 0;
    for (const [index, { id, mesh, sides }] of floors.entries()) {
      const dim = Boolean(tier) && tierById.get(id) !== tier;
      mesh.visible = true;
      mesh.material = sides.material = dim ? muted : surface;
      mesh.renderOrder = sides.renderOrder = dim ? 0 : -1 / (index + 1);
    }
    return tier;
  }

  if (layer.landmark) {
    const { base, styles = [], rotors } = layer.landmark;
    const material = (color = 0xffffff, opacity = 0.48) => {
      const entry = new MeshStandardMaterial({
        color,
        opacity,
        transparent: true,
        depthWrite: false,
        roughness: 0.9,
        clippingPlanes: [new Plane(new Vector3(0, 1, 0), -min)],
      });
      materials.add(entry);
      return entry;
    };
    const plain = material();
    if (base.indices.length) {
      const positions = base.positions.slice();
      for (let i = 1; i < positions.length; i += 3) positions[i] = height(positions[i]);
      const model = geometry({ positions, indices: base.indices });
      const palette = [plain];
      let offset = 0;
      for (const style of styles) {
        if (style.start > offset) model.addGroup(offset, style.start - offset, 0);
        model.addGroup(style.start, style.count, palette.length);
        palette.push(material(style.color, style.opacity));
        offset = style.start + style.count;
      }
      if (offset < base.indices.length) model.addGroup(offset, base.indices.length - offset, 0);
      landmarks.add(new Mesh(model, palette));
    }
    for (const rotor of rotors) {
      const mesh = new Mesh(geometry(rotor), plain);
      const [x, y, z] = rotor.pivot;
      mesh.position.set(x, height(y), z);
      if (!rotor.axis[0] && !rotor.axis[2]) mesh.scale.y = heightScale;
      landmarks.add(mesh);
    }
  }

  const anchors = Object.entries(layer.points).map(
    ([
      id,
      {
        position: [x, y, z],
        floor,
      },
    ]) => ({
      id,
      floor,
      tier: tierById.get(floor) ?? 0,
      world: new Vector3(x, height(y), -z),
      screen: new Vector3(),
    }),
  );
  return {
    terrain,
    landmarks,
    anchors,
    emphasize,
    occlusion: createLayerOcclusion(terrain, floors),
    frame(floor?: number) {
      emphasize();
      // Fit actual terrain extrema, excluding oversized landmark silhouettes and local rotor vertices.
      const box = new Box3();
      for (const entry of floors) {
        entry.mesh.visible = floor === undefined || entry.id === floor;
        if (entry.mesh.visible) box.union(entry.projected);
      }
      const center = box.getCenter(new Vector3()).applyMatrix4(view.clone().transpose());
      return { center, size: box.getSize(new Vector3()) };
    },
    dispose() {
      for (const group of [terrain, landmarks]) {
        group.traverse((mesh) => {
          if (mesh instanceof Mesh) mesh.geometry.dispose();
        });
        group.clear();
      }
      for (const material of materials) material.dispose();
    },
  };
}
