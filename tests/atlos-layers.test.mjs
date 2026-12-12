import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import { dungeonAnchors, exportAtlosLayers, validateAtlosLayers } from '../scripts/atlos-layers.mjs';

vi.mock('node:fs/promises', () => ({ readFile: vi.fn() }));

const source = resolve('atlos-fixture');
const release = join(source, 'apps/layers/scripts/release/asset-version.mjs');
const directory = 'apps/layers/public/regions';
const level = 'map02_lv002';
const interior = 'indie_dg005';
const subregion = 'WL_2';
const defaults = { [subregion]: level };
const regions = [
  { id: 'Valley_4', subregions: [{ id: 'VL_1' }] },
  { id: 'Wuling', subregions: [{ id: subregion }] },
];
const pointSubregions = new Map([
  ['11', subregion],
  ['12', subregion],
]);
const anchor = { position: [-3, 18.25, 12], floor: 0 };
it('resolves the Wuling interior entrance and rejects stale marker coordinates', async () => {
  const point = { id: '68000000002', subregId: subregion, x: -3, y: 18.25, z: 12, tier: 0 };
  const read = async () => ({
    sceneId: interior,
    interactives: [
      {
        levelLogicId: 25600200002,
        entityDataIdKey: 'int_system_dungeon_entry',
        position: { x: -3, y: 18.25001, z: 12 },
      },
    ],
  });
  const result = await dungeonAnchors([point], regions[1], read);
  expect(result.get(point.id)).toEqual({ level: interior, position: anchor.position });
  await expect(dungeonAnchors([{ ...point, y: 19 }], regions[1], read)).rejects.toThrow(/mismatch/);
});
const size = { positions: 9, indices: 3, indexType: 'u16' };
const triangle = Buffer.concat([
  Buffer.from(new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0]).buffer),
  Buffer.from(new Uint16Array([0, 1, 2, 0]).buffer),
]);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const styles = [{ start: 0, count: 3, opacity: 0.4 }];
const rotor = { ...size, pivot: [20, -8.5, 19], axis: [-0.5, 0, 0.866] };

function fixture(terrain = triangle) {
  const files = new Map([[release, Buffer.from('fixture')]]);
  const add = (file, data) => files.set(join(source, directory, file), Buffer.from(JSON.stringify(data)));
  const binary = (stem, bytes) => {
    const file = `${stem}-${hash(bytes).slice(0, 12)}.bin`;
    files.set(join(source, directory, file), bytes);
    return file;
  };
  add('index.json', { version: 2, regions: defaults });
  add('world.json', {});
  const manifests = new Map();
  for (const id of [level, interior]) {
    const data = {
      version: 2,
      level: id,
      subregion,
      regionKey: 'Wuling',
      binary: binary(id, terrain),
      batches: [{ id: 0, ...size, faces: 1 }],
      floors: [],
      portals: id === level ? [{ target: interior, subregion }] : [],
      points: id === level ? { 11: anchor, 99: anchor } : { 12: anchor },
    };
    if (id === interior)
      data.landmark = {
        ...size,
        binary: binary(`${id}-landmarks`, Buffer.concat([triangle, triangle])),
        styles,
        rotors: [{ ...rotor, speed: 2 }],
      };
    add(`${id}.json`, data);
    manifests.set(`${id}.json`, data);
  }
  vi.doMock(pathToFileURL(release).href, () => ({
    regionManifests: () => ({ files: ['index.json', 'world.json', ...manifests.keys()], manifests }),
  }));
  vi.mocked(readFile).mockImplementation(async (file) => files.get(file));
  const sourceFiles = {};
  const objects = new Map();
  const versionedObject = async (namespace, name, content) => {
    const path = `/${namespace}/1_2_3/__release__/${name}`;
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(JSON.stringify(content));
    objects.set(path, bytes);
    return { path, bytes: bytes.length, sha256: hash(bytes) };
  };
  const read = async (ref) => objects.get(ref.path);
  const run = (sdkRegions = regions) =>
    exportAtlosLayers({
      source,
      sourceFiles,
      versionedObject,
      pointSubregions,
      regions: sdkRegions,
      plainRubyText: (text) => text,
    });
  return { run, read, sourceFiles, files, manifests, versionedObject };
}

it('keeps reachable interiors, allowed anchors and local rotor transforms without raw paths', async () => {
  const { run, read, sourceFiles } = fixture();
  const layers = await run();
  expect(layers.regions).toEqual(defaults);
  const main = layers.levels[level];
  expect(main.terrain.path).toBe(`/map/1_2_3/__release__/layers/${level}-${hash(triangle).slice(0, 12)}.bin`);
  expect(sourceFiles[`${directory}/${main.terrain.path.split('/').at(-1)}`]).toBe(hash(triangle));
  const metadata = JSON.parse(await read(main.metadata));
  expect(metadata.points).toEqual({ 11: anchor });
  expect(metadata).not.toHaveProperty('binary');
  expect(metadata).not.toHaveProperty('portals');
  const extra = JSON.parse(await read(layers.levels[interior].metadata));
  expect(extra.landmark).toEqual({ ...size, styles, rotors: [rotor] });
  await expect(validateAtlosLayers(layers, read, pointSubregions, regions)).resolves.toEqual({
    regions: 1,
    levels: 2,
    landmarks: 1,
    anchors: 2,
  });
  await expect(validateAtlosLayers(layers, read, new Map([['11', subregion]]), regions)).rejects.toThrow(
    /anchor 12/,
  );
  const wrongSubregion = new Map(pointSubregions).set('12', 'VL_1');
  await expect(validateAtlosLayers(layers, read, wrongSubregion, regions)).rejects.toThrow(/anchor 12/);
  layers.levels[interior].subregion = 'WL_4';
  await expect(validateAtlosLayers(layers, read, pointSubregions, regions)).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    path: `manifest.layers.levels.${interior}`,
  });
});

it('rejects a regionKey shared by all levels when the SDK assigns their subregion elsewhere', async () => {
  const { run, read } = fixture();
  const layers = await run();
  const wrongOwner = [{ id: 'Valley_4', subregions: [{ id: subregion }] }];
  await expect(run(wrongOwner)).rejects.toThrow(/metadata does not match the published level/);
  await expect(validateAtlosLayers(layers, read, pointSubregions, wrongOwner)).rejects.toThrow(
    /metadata does not match the published level/,
  );
});

it('rejects duplicate anchors across the default level and an interior', async () => {
  const { run, manifests } = fixture();
  manifests.get(`${interior}.json`).points[11] = anchor;
  await expect(run()).rejects.toThrow(/anchor 11/);
});

it.each([{ pivot: undefined }, { axis: [0, 0, 0] }])('rejects broken rotor placement %j', async (change) => {
  const { run, manifests } = fixture();
  Object.assign(manifests.get(`${interior}.json`).landmark.rotors[0], change);
  await expect(run()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    path: 'layer.landmark.rotors[0]',
    message: expect.stringContaining('pivot or axis'),
  });
});

it.each([4, 5])('validates only the geometry slice starting at byte %i', async (offset) => {
  const slab = Buffer.alloc(triangle.length + 12, 0xff);
  triangle.copy(slab, offset);
  const { run, read } = fixture(slab.subarray(offset, offset + triangle.length));
  const layers = await run();
  expect(await read(layers.levels[level].terrain)).toEqual(triangle);
  await expect(validateAtlosLayers(layers, read, pointSubregions, regions)).resolves.toMatchObject({
    levels: 2,
  });
});

it('accepts a UTF-8 BOM but rejects invalid UTF-8 inside a JSON string', async () => {
  const { run, read, versionedObject } = fixture();
  const layers = await run();
  const entry = layers.levels[level];
  const bytes = Buffer.concat([Buffer.from('\ufeff'), await read(entry.metadata)]);
  entry.metadata = await versionedObject('map', `layers/${level}.json`, bytes);
  await expect(validateAtlosLayers(layers, read, pointSubregions, regions)).resolves.toMatchObject({
    levels: 2,
  });
  bytes[bytes.indexOf('Wuling')] = 0xff;
  entry.metadata = await versionedObject('map', `layers/${level}.json`, bytes);
  await expect(validateAtlosLayers(layers, read, pointSubregions, regions)).rejects.toMatchObject({
    code: 'RESOURCE_FAILED',
    operation: 'layer.metadata',
  });
});

it('distinguishes a stale source hash from malformed but correctly hashed geometry', async () => {
  const { run, files } = fixture();
  const file = `${level}-${hash(triangle).slice(0, 12)}.bin`;
  const corrupt = Buffer.from(triangle);
  corrupt[corrupt.length - 1] = 1;
  files.set(join(source, directory, file), corrupt);
  await expect(run()).rejects.toThrow(/hash mismatch/);
  await expect(fixture(corrupt).run()).rejects.toThrow(/padding/);
});
