import { invalid, resourceError } from './errors';
import { fetchResource, resolveOEMAsset } from './resources';
import type { OEMAsset, OEMManifest, OEMResources } from './types';
import { checkOEMManifestVersion, isObject, validateLayerCatalog } from './validation';

type Vector = [x: number, y: number, z: number];

interface Geometry {
  positions: Float32Array;
  indices: Uint16Array | Uint32Array;
}

interface RotorPlacement {
  pivot: Vector;
  axis: Vector;
}

interface Style {
  start: number;
  count: number;
  color?: number;
  opacity?: number;
}

/** One 3D level in game coordinates. Floor 0 denotes geometry or anchors outside named floors. */
export interface OEMLayer {
  level: string;
  subregion: string;
  regionKey: string;
  floors: Array<{ id: number; number: number; names: Record<string, string> }>;
  points: Record<string, { position: Vector; floor: number }>;
  batches: Array<Geometry & { id: number }>;
  /** Rotor vertices are local to the supplied game-space pivot. */
  landmark?: { base: Geometry; rotors: Array<Geometry & RotorPlacement>; styles?: Style[] };
}

interface Size {
  positions: number;
  indices: number;
  indexType?: 'u16' | 'u32';
}

type Metadata = Pick<OEMLayer, 'floors' | 'points' | 'regionKey'> & {
  batches: Array<Size & { id: number }>;
  landmark?: Size & { rotors?: Array<Size & RotorPlacement>; styles?: Style[] };
};
type GeometrySource = Metadata['batches'] | NonNullable<Metadata['landmark']>;

const isVector = (value: unknown): value is Vector =>
  Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const isUnsigned = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const isCount = (n: unknown): n is number => isUnsigned(n) && n % 3 === 0;
const isSize = (value: unknown): value is Size & Record<string, unknown> =>
  isObject(value) &&
  value.binary === undefined &&
  isCount(value.positions) &&
  isCount(value.indices) &&
  (value.indexType === undefined || value.indexType === 'u16' || value.indexType === 'u32');

function validateLandmark(value: unknown): void {
  if (!isSize(value)) invalid('layer.landmark', 'Invalid landmark geometry');
  const { styles = [], rotors = [] } = value;
  if (!Array.isArray(rotors)) invalid('layer.landmark.rotors', 'Expected landmark rotors');
  for (const [i, rotor] of rotors.entries()) {
    if (!isSize(rotor) || !isVector(rotor.pivot) || !isVector(rotor.axis) || !rotor.axis.some(Boolean))
      invalid(`layer.landmark.rotors[${i}]`, 'Invalid rotor geometry, pivot or axis');
  }
  if (!Array.isArray(styles)) invalid('layer.landmark.styles', 'Expected landmark styles');
  let end = 0;
  for (const [i, style] of styles.entries()) {
    if (
      !isObject(style) ||
      !isCount(style.start) ||
      !isCount(style.count) ||
      !style.count ||
      style.start < end ||
      style.start + style.count > value.indices ||
      (style.color !== undefined && (!isUnsigned(style.color) || style.color > 0xffffff)) ||
      (style.opacity !== undefined &&
        (typeof style.opacity !== 'number' ||
          !Number.isFinite(style.opacity) ||
          style.opacity < 0 ||
          style.opacity > 1))
    )
      invalid(`layer.landmark.styles[${i}]`, 'Invalid landmark style or index range');
    end = style.start + style.count;
  }
}

export function layerRegionKey(regions: OEMManifest['regions'], subregion: string): string {
  const region = regions.find((region) => region.subregions.some((entry) => entry.id === subregion));
  if (!region || typeof region.id !== 'string' || !region.id.trim())
    invalid('layer.subregion', 'Unknown OEM layer subregion');
  return region.id;
}

export function parseLayerJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    throw resourceError('layer.metadata', error);
  }
}

export function validateLayerMetadata(
  value: unknown,
  level: string,
  subregion: string,
  regionKey: string,
  hasLandmark: boolean,
): asserts value is Metadata {
  if (
    !isObject(value) ||
    value.version !== 2 ||
    value.level !== level ||
    value.subregion !== subregion ||
    value.regionKey !== regionKey ||
    value.binary !== undefined
  )
    invalid('layer', 'Layer metadata does not match the published level');
  if (!Array.isArray(value.batches) || !value.batches.length) invalid('layer.batches', 'Expected terrain');
  const batches = new Set<number>();
  for (const [i, part] of value.batches.entries()) {
    if (!isSize(part) || !isUnsigned(part.id) || batches.has(part.id))
      invalid(`layer.batches[${i}]`, 'Invalid or duplicate terrain batch');
    batches.add(part.id);
  }
  if (!Array.isArray(value.floors)) invalid('layer.floors', 'Expected layer floors');
  const floors = new Set([0]);
  for (const [i, floor] of value.floors.entries()) {
    if (
      !isObject(floor) ||
      !isUnsigned(floor.id) ||
      floors.has(floor.id) ||
      !batches.has(floor.id) ||
      !Number.isSafeInteger(floor.number) ||
      !isObject(floor.names) ||
      !Object.values(floor.names).every((name) => typeof name === 'string')
    )
      invalid(`layer.floors[${i}]`, 'Invalid or duplicate layer floor');
    floors.add(floor.id);
  }
  for (const id of batches) {
    if (!floors.has(id)) invalid('layer.batches', 'Unknown terrain floor');
  }
  if (!isObject(value.points)) invalid('layer.points', 'Expected layer point anchors');
  for (const [id, anchor] of Object.entries(value.points)) {
    if (
      !id ||
      !isObject(anchor) ||
      !isUnsigned(anchor.floor) ||
      !batches.has(anchor.floor) ||
      !isVector(anchor.position)
    )
      invalid(`layer.points.${id}`, 'Expected a finite 3D position and a layer floor');
  }
  if ((value.landmark !== undefined) !== hasLandmark)
    invalid('layer.landmark', 'Landmark metadata and asset must be provided together');
  if (hasLandmark) validateLandmark(value.landmark);
}

async function readAsset(
  resources: OEMResources,
  asset: OEMAsset,
  signal: AbortSignal | undefined,
  accept = 'application/octet-stream',
): Promise<Uint8Array> {
  const url = resolveOEMAsset(resources.baseUrl, asset.path);
  const bytes = await fetchResource(url, signal, accept, (response) => response.arrayBuffer());
  signal?.throwIfAborted();
  if (bytes.byteLength !== asset.bytes) invalid(asset.path, 'Layer asset size does not match the manifest');
  return new Uint8Array(bytes);
}

/** Check the complete layout before requesting the binary, then decode views over its exact byte range. */
export function prepareLayerGeometry(source: GeometrySource, path: string, byteLength: number) {
  const parts = Array.isArray(source) ? source : [source, ...(source.rotors ?? [])];
  let offset = 0;
  const layout = parts.map(({ positions, indices, indexType }) => {
    // Unspecified index widths in the original format are Uint32.
    const Index = indexType === 'u16' ? Uint16Array : Uint32Array;
    const start = offset;
    const indexOffset = start + positions * Float32Array.BYTES_PER_ELEMENT;
    const end = indexOffset + indices * Index.BYTES_PER_ELEMENT;
    // Odd Uint16 blocks end with a zero word, including the final block.
    offset = end + (indexType === 'u16' && indices % 2 ? 2 : 0);
    return { start, positions, Index, indexOffset, indices, end };
  });
  if (!offset || offset !== byteLength) invalid(path, 'Geometry layout does not match the asset size');
  return (bytes: Uint8Array): Geometry[] => {
    // A Node Buffer may start partway into a slab. Only unaligned slices need a copy.
    const { buffer, byteOffset } = bytes.byteOffset % 4 ? new Uint8Array(bytes) : bytes;
    const view = new DataView(buffer, byteOffset, byteLength);
    return layout.map((part) => {
      if (part.end % 4 && view.getUint16(part.end) !== 0) invalid(path, 'Nonzero geometry padding');
      const positions = new Float32Array(buffer, byteOffset + part.start, part.positions);
      const indices = new part.Index(buffer, byteOffset + part.indexOffset, part.indices);
      for (let i = 0; i < positions.length; i++) {
        if (!Number.isFinite(positions[i])) invalid(path, 'Nonfinite geometry position');
      }
      for (let i = 0; i < indices.length; i++) {
        if (indices[i] >= positions.length / 3) invalid(path, 'Geometry index out of bounds');
      }
      return { positions, indices };
    });
  };
}

/** Load one catalog level on demand. The level may be a subregion default or a portal interior. */
export async function loadOEMLayer(
  resources: OEMResources,
  manifest: OEMManifest,
  level: string,
  signal?: AbortSignal,
): Promise<OEMLayer> {
  signal?.throwIfAborted();
  const { layers, regions } = checkOEMManifestVersion(manifest);
  validateLayerCatalog(layers);
  if (typeof level !== 'string' || !Object.hasOwn(layers.levels, level))
    invalid('layer.level', 'Unknown OEM layer level');
  const { subregion, metadata, terrain, landmark } = layers.levels[level];
  const regionKey = layerRegionKey(regions, subregion);
  const data = parseLayerJson(await readAsset(resources, metadata, signal, 'application/json'));
  validateLayerMetadata(data, level, subregion, regionKey, landmark !== undefined);
  const loadGeometry = async (asset: OEMAsset, source: GeometrySource) => {
    const decode = prepareLayerGeometry(source, asset.path, asset.bytes);
    return decode(await readAsset(resources, asset, signal));
  };
  const [geometry, meshes] = await Promise.all([
    loadGeometry(terrain, data.batches),
    landmark && data.landmark ? loadGeometry(landmark, data.landmark) : undefined,
  ]);
  signal?.throwIfAborted();
  const result: OEMLayer = {
    level,
    subregion,
    regionKey: data.regionKey,
    floors: data.floors,
    points: data.points,
    batches: data.batches.map(({ id }, index) => ({ id, ...geometry[index] })),
  };
  if (meshes && data.landmark) {
    const { styles, rotors = [] } = data.landmark;
    result.landmark = {
      base: meshes[0],
      rotors: rotors.map(({ pivot, axis }, i) => ({ ...meshes[i + 1], pivot, axis })),
      styles,
    };
  }
  return result;
}
