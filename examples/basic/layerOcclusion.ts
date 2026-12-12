import {
  Box3,
  Matrix4,
  Ray,
  Vector3,
  type BufferGeometry,
  type Group,
  type Material,
  type Mesh,
  type OrthographicCamera,
} from 'three';

// Layers allows anchors to sit slightly inside the walking surface.
const anchorClearance = 1.6;

interface Cell {
  bounds: Box3;
  offsets: number[];
  children?: Cell[];
}

function indexGeometry(geometry: BufferGeometry) {
  const positions = geometry.getAttribute('position');
  const indices = geometry.getIndex()!.array;
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3();
  const hit = new Vector3();
  const read = (i: number) => {
    a.fromBufferAttribute(positions, indices[i]);
    b.fromBufferAttribute(positions, indices[i + 1]);
    c.fromBufferAttribute(positions, indices[i + 2]);
  };

  // Adapt Layers' floor fit cells to triangles. Expand a cell to contain the whole
  // face and subdivide only dense cells, leaving the rendered indices untouched.
  function split(cell: Cell, depth: number) {
    if (cell.offsets.length <= 48 || depth === 4) return;
    const buckets: Cell[] = [];
    const { min, max } = cell.bounds;
    const scale = (extent: number) => (4 - 1e-6) / (extent || 1);
    const sx = scale(max.x - min.x),
      sy = scale(max.y - min.y),
      sz = scale(max.z - min.z);
    for (const i of cell.offsets) {
      read(i);
      const x = Math.floor((a.x - min.x) * sx);
      const y = Math.floor((a.y - min.y) * sy);
      const z = Math.floor((a.z - min.z) * sz);
      const part = (buckets[x + 4 * (y + 4 * z)] ??= { bounds: new Box3(), offsets: [] });
      part.bounds.expandByPoint(a).expandByPoint(b).expandByPoint(c);
      part.offsets.push(i);
    }
    cell.offsets = [];
    cell.children = buckets.filter(Boolean);
    for (const child of cell.children) split(child, depth + 1);
  }

  geometry.computeBoundingBox();
  const root = {
    bounds: geometry.boundingBox!,
    offsets: Array.from({ length: indices.length / 3 }, (_, i) => 3 * i),
  };
  split(root, 0);
  return function hits(ray: Ray, distance: number, cell: Cell = root): boolean {
    if (!ray.intersectsBox(cell.bounds)) return false;
    if (cell.children) {
      for (const child of cell.children) if (hits(ray, distance, child)) return true;
    } else {
      for (const i of cell.offsets) {
        read(i);
        if (
          ray.intersectTriangle(a, b, c, false, hit) &&
          hit.distanceToSquared(ray.origin) <= distance * distance
        )
          return true;
      }
    }
    return false;
  };
}

export function createLayerOcclusion(
  terrain: Group,
  floors: { mesh: Mesh<BufferGeometry, Material>; sides: Mesh }[],
) {
  const entries = floors.map(({ mesh, sides }) => ({
    mesh,
    surface: indexGeometry(mesh.geometry),
    rim: indexGeometry(sides.geometry),
  }));
  return (camera: OrthographicCamera, width: number, height: number) => {
    // Pick against the last drawn frame, even if controls have already moved the camera.
    const opaque = entries.filter(({ mesh }) => mesh.visible && mesh.material.depthWrite);
    const local = new Matrix4()
      .copy(terrain.matrixWorld)
      .invert()
      .multiply(camera.matrixWorld)
      .multiply(camera.projectionMatrixInverse);
    const ray = new Ray();
    ray.direction.set(0, 0, -1).transformDirection(local);
    const halfDepth = (camera.far - camera.near) / 2;
    return (x: number, y: number, depth: number) => {
      const distance = (depth + 1) * halfDepth - anchorClearance;
      if (distance <= 0) return false;
      ray.origin
        .set((2 * x) / width - 1, 1 - (2 * y) / height, depth)
        .applyMatrix4(local)
        .addScaledVector(ray.direction, anchorClearance);
      for (const { surface, rim } of opaque) {
        if (surface(ray, distance) || rim(ray, distance)) return true;
      }
      return false;
    };
  };
}
