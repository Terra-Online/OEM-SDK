import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  mapToGameXZPosition,
  layerRegionKey,
  parseLayerJson,
  prepareLayerGeometry,
  validateLayerCatalog,
  validateLayerMetadata,
} from './core-codec.mjs';

const directory = 'apps/layers/public/regions';
const releaseScript = 'apps/layers/scripts/release/asset-version.mjs';
const size = ({ positions, indices, indexType }) => ({ positions, indices, indexType });
const binaryName = (stem, hash) => `${stem}-${hash.slice(0, 12)}.bin`;

// These map annotations use the dungeon entrance, not the ID or spawn point
// of the enemy inside. Match the entrance IDs from scene2mark/allocateToFlat.
const entrances = new Map([
  ['23300000261', ['map02_lv003', '', 23300000389]],
  ['68000000002', ['indie_dg005', '_sub_bossrush_entry', 25600200002]],
  ['68000000003', ['map02_lv006', '_sub_04', 25000070344]],
  ['68000000004', ['map02_lv008', '_sub_sub01', 23100010681]],
  ['68000000005', ['map02_lv008', '_sub_sub01', 23100010682]],
  ['68000000006', ['map02_lv009', '_sub_world_energypoint', 36100220008]],
  ['68000000007', ['map02_lv010', '', 37900000012]],
]);

export async function dungeonAnchors(points, region, readGame) {
  const anchors = new Map();
  const files = new Map();
  for (const point of points) {
    const entry = entrances.get(point.id);
    if (!entry) continue;
    const [level, suffix, entranceId] = entry;
    const path = `Json/LevelData/${level}/${level}_lv_data${suffix}.json`;
    if (!files.has(path)) files.set(path, await readGame(path));
    const scene = files.get(path);
    const entrance = scene.interactives.find((item) => item.levelLogicId === entranceId);
    if (scene.sceneId !== level || !entrance?.entityDataIdKey.startsWith('int_system_dungeon_entry'))
      throw new Error(`Missing dungeon entrance ${entranceId} for ${point.id}`);
    const { x, y, z } = entrance.position;
    const map = mapToGameXZPosition(
      { regionId: region.id, subregionId: point.subregId, x: point.x, z: point.z },
      region,
    );
    // Marker shards round to four decimals and Layers to three. All seven
    // entrances are on the main floor. Reject moved or re-tiered markers.
    if (
      point.tier !== 0 ||
      ![x, y, z].every(Number.isFinite) ||
      Math.hypot(map.x - x, point.y - y, map.z - z) > 0.001
    )
      throw new Error(`Dungeon anchor mismatch for ${point.id}`);
    anchors.set(point.id, { level, position: [x, y, z].map((v) => Math.round(v * 1000) / 1000) });
  }
  return anchors;
}

// Only the catalog has asset paths. Metadata remains independent of the release ID.
function projectLevel(
  { level, subregion, regionKey, batches, floors, points, landmark },
  pointSubregions,
  plainRubyText,
) {
  return {
    version: 2,
    level,
    subregion,
    regionKey,
    batches: batches.map((batch) => ({ id: batch.id, ...size(batch) })),
    floors: floors.map(({ id, number, names }) => ({
      id,
      number,
      names: Object.fromEntries(Object.entries(names).map(([locale, name]) => [locale, plainRubyText(name)])),
    })),
    points: Object.fromEntries(
      Object.entries(points)
        .filter(([id]) => pointSubregions.has(id))
        .map(([id, { position, floor }]) => [id, { position, floor }]),
    ),
    ...(landmark && {
      landmark: {
        ...size(landmark),
        styles: landmark.styles?.map(({ start, count, color, opacity }) => ({
          start,
          count,
          color,
          opacity,
        })),
        // Rotor vertices are local to the authored pivot, even in a static scene.
        rotors: landmark.rotors?.map((rotor) => ({ ...size(rotor), pivot: rotor.pivot, axis: rotor.axis })),
      },
    }),
  };
}

function validateCatalog(layers) {
  validateLayerCatalog(layers);
  for (const id of Object.keys(layers.regions)) {
    if (!/^(?:WL|VL|ES|DJ)_\d+$/.test(id)) throw new Error(`Invalid Layers subregion: ${id}`);
  }
  for (const level of Object.keys(layers.levels)) {
    if (!/^(?:map0[12]_lv|indie_dg|dung01_wrdg|base01_lv)\d{3}$/.test(level))
      throw new Error(`Invalid Layers level: ${level}`);
  }
}

function validateLevel(data, level, { subregion, landmark }, { regions, pointSubregions, anchors }) {
  const regionKey = layerRegionKey(regions, subregion);
  validateLayerMetadata(data, level, subregion, regionKey, landmark !== undefined);
  for (const id of Object.keys(data.points)) {
    if (pointSubregions.get(id) !== subregion || anchors.has(id))
      throw new Error(`Invalid Layers anchor ${id} in ${level}`);
    anchors.add(id);
  }
}

function validateGeometry(bytes, parts, name) {
  const decode = prepareLayerGeometry(parts, name, bytes.byteLength);
  decode(bytes);
}

export async function exportAtlosLayers({
  source,
  sourceFiles,
  versionedObject,
  pointSubregions,
  regions,
  plainRubyText,
  dungeonPoints = new Map(),
}) {
  const read = async (relative) => {
    const bytes = await readFile(join(source, relative));
    sourceFiles[relative] = createHash('sha256').update(bytes).digest('hex');
    return bytes;
  };
  await read(releaseScript);
  const { regionManifests } = await import(pathToFileURL(join(source, releaseScript)).href);
  const { files, manifests } = regionManifests(join(source, directory));
  const { regions: defaults } = parseLayerJson(await read(`${directory}/index.json`));
  for (const file of files) {
    // Upstream loads these as UTF-8 strings, which can silently substitute invalid bytes.
    if (file !== 'index.json' && !isUtf8(await read(`${directory}/${file}`)))
      throw new Error(`Invalid UTF-8 in ${file}`);
  }
  const geometry = async (stem, file, parts) => {
    if (!new RegExp(`^${stem}-[a-f0-9]{12}[.]bin$`).test(file))
      throw new Error(`Invalid Layers binary name for ${stem}`);
    const relative = `${directory}/${file}`;
    const bytes = await read(relative);
    if (file !== binaryName(stem, sourceFiles[relative])) throw new Error(`Layers hash mismatch: ${file}`);
    validateGeometry(bytes, parts, file);
    return versionedObject('map', `layers/${file}`, bytes);
  };
  const levels = {};
  const state = { regions, pointSubregions, anchors: new Set() };
  for (const [file, manifest] of manifests) {
    const data = projectLevel(manifest, pointSubregions, plainRubyText);
    const { level, subregion, landmark } = data;
    for (const [id, anchor] of dungeonPoints) {
      if (level === anchor.level) data.points[id] = { position: anchor.position, floor: 0 };
    }
    validateLevel(data, level, manifest, state);
    const terrain = await geometry(level, manifest.binary, data.batches);
    const entry = { subregion, metadata: await versionedObject('map', `layers/${file}`, data), terrain };
    if (landmark) entry.landmark = await geometry(`${level}-landmarks`, manifest.landmark.binary, landmark);
    levels[level] = entry;
  }
  for (const [id, { level }] of dungeonPoints) {
    if (!levels[level] || !state.anchors.has(id)) throw new Error(`Missing dungeon level ${level} for ${id}`);
  }
  const layers = { version: 2, regions: defaults, levels };
  validateCatalog(layers);
  return layers;
}

/** readAsset verifies the release prefix, byte length and full SHA-256 before returning a Buffer. */
export async function validateAtlosLayers(layers, readAsset, pointSubregions, regions) {
  validateCatalog(layers);
  const read = (ref, file) => {
    if (!ref.path.endsWith(`/layers/${file}`)) throw new Error(`Invalid Layers reference for ${file}`);
    return readAsset(ref);
  };
  const geometry = async (stem, ref, parts) => {
    const file = binaryName(stem, ref.sha256);
    validateGeometry(await read(ref, file), parts, file);
  };
  const state = { regions, pointSubregions, anchors: new Set() };
  let landmarks = 0;
  for (const [level, entry] of Object.entries(layers.levels)) {
    const data = parseLayerJson(await read(entry.metadata, `${level}.json`));
    validateLevel(data, level, entry, state);
    await geometry(level, entry.terrain, data.batches);
    if (data.landmark) {
      await geometry(`${level}-landmarks`, entry.landmark, data.landmark);
      landmarks++;
    }
  }
  return {
    regions: Object.keys(layers.regions).length,
    levels: Object.keys(layers.levels).length,
    landmarks,
    anchors: state.anchors.size,
  };
}
