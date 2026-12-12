import { afterEach, expect, it, vi } from 'vitest';
import { loadOEMLayer, loadOEMManifest, OEMError, validateOEMManifest } from '@opendfieldmap/core';
import { createManifest, deferred, json } from './fixtures';

const resources = { baseUrl: 'https://data.example/oem/', manifestPath: '/manifest' };
const level = 'map02_lv002';
const interior = 'indie_dg005';
const subregion = 'WL_2';
const positions = new Float32Array([0, -0, 1.25, 2, 1, 1, 0, 1, 2]);
const narrow = new Uint16Array([0, 2, 1]);
const wide = new Uint32Array([2, 1, 0]);
// Atlos appends two zero bytes after an odd number of Uint16 indices.
const padded = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(narrow.buffer), Buffer.alloc(2)]);
const terrain = Buffer.concat([padded, Buffer.from(positions.buffer), Buffer.from(wide.buffer)]);
const size = { positions: 9, indices: 3 };
const small = { ...size, indexType: 'u16' };
const floors = [{ id: 260, number: -1, names: { 'zh-CN': '地下', 'en-US': 'Underground' } }];
const points = { '2100000031': { position: [-380.614, 107.561, -398.66], floor: 260 } };
const styles = [{ start: 0, count: 3, color: 0x123456, opacity: 0.24 }];
const placement = { pivot: [-176.15, 333.02, -960.8], axis: [-0.91, 0, 0.416] };
const rotor = { ...size, indexType: 'u32', ...placement };
const landmark = { ...small, styles, rotors: [rotor] };

function fixture(changes: Record<string, unknown> = {}, body = terrain) {
  const metadata = Buffer.from(
    JSON.stringify({
      version: 2,
      regionKey: 'Wuling',
      level,
      subregion,
      floors,
      points,
      batches: [
        { ...small, id: 0 },
        { ...size, id: 260 },
      ],
      ...changes,
    }),
  );
  const asset = (path: string, bytes: number) => ({ path, bytes, sha256: 'hash' });
  const entry = {
    subregion,
    metadata: asset('/level.json', metadata.length),
    terrain: asset('/terrain.bin', body.length),
    landmark: changes.landmark ? asset('/landmark.bin', terrain.length) : undefined,
  };
  const manifest = createManifest();
  manifest.defaultRegionId = manifest.regions[0].id = manifest.regions[0].initialView.regionId = 'Wuling';
  manifest.regions[0].subregions = [{ id: subregion, key: 'test' }];
  manifest.layers = {
    version: 2,
    regions: { [subregion]: level },
    levels: { [level]: entry, [interior]: { ...entry, metadata: asset('/interior.json', metadata.length) } },
  };
  const files = new Map([
    ['level.json', metadata],
    ['interior.json', metadata],
    ['terrain.bin', body],
    ['landmark.bin', terrain],
  ]);
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const file = files.get(String(url).replace(resources.baseUrl, ''));
    return file ? new Response(file) : new Response(null, { status: 404 });
  });
  return { manifest, entry, fetch, files };
}

afterEach(() => vi.restoreAllMocks());

it('keeps schema v1 releases and 2D loading independent of layer assets', async () => {
  const { manifest, fetch } = fixture();
  const legacy = createManifest();
  fetch.mockResolvedValueOnce(json(legacy)).mockResolvedValueOnce(json(manifest));
  expect(validateOEMManifest(await loadOEMManifest(resources))).toEqual(legacy);
  await expect(loadOEMLayer(resources, legacy, level)).rejects.toBeInstanceOf(OEMError);
  expect(validateOEMManifest(await loadOEMManifest(resources))).toEqual(manifest);
  await expect(loadOEMLayer(resources, manifest, 'constructor')).rejects.toBeInstanceOf(OEMError);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('decodes aligned mixed-width batches, legacy Uint32, styles and a rotor without copying the mesh', async () => {
  const { manifest, fetch, files } = fixture({ landmark });
  const binary = new Response(terrain);
  const body = vi.spyOn(binary, 'arrayBuffer');
  fetch.mockResolvedValueOnce(new Response(files.get('level.json'))).mockResolvedValueOnce(binary);
  const signal = new AbortController().signal;
  const layer = await loadOEMLayer(resources, validateOEMManifest(manifest), level, signal);
  expect(layer).toEqual({
    level,
    subregion,
    regionKey: 'Wuling',
    floors,
    points,
    batches: [
      { id: 0, positions, indices: narrow },
      { id: 260, positions, indices: wide },
    ],
    landmark: {
      base: { positions, indices: narrow },
      rotors: [{ positions, indices: wide, ...placement }],
      styles,
    },
  });
  const bytes = await body.mock.results[0].value;
  expect(layer.batches[0].positions.buffer).toBe(bytes);
  expect(layer.batches[1].indices.buffer).toBe(bytes);
  expect(fetch).toHaveBeenCalledWith(
    resources.baseUrl + 'landmark.bin',
    expect.objectContaining({ signal, credentials: 'omit' }),
  );
});

it('loads a portal interior with floor-zero anchors and no named floors or landmark', async () => {
  const anchor = { position: [0, 2.41, -50], floor: 0 };
  const { manifest, fetch } = fixture(
    { level: interior, floors: [], points: { '1': anchor }, batches: [{ ...small, id: 0 }] },
    padded,
  );
  const layer = await loadOEMLayer(resources, manifest, interior);
  expect(layer.points['1']).toEqual(anchor);
  expect(layer.landmark).toBeUndefined();
  expect(fetch).toHaveBeenCalledWith(resources.baseUrl + 'interior.json', expect.anything());
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([{ version: 1 }, { regions: { WL_2: 'missing' } }, { regions: { VL_1: level } }])(
  'rejects an incompatible layer catalog %j',
  async (changes) => {
    const { manifest, fetch } = fixture();
    Object.assign(manifest.layers!, changes);
    expect(() => validateOEMManifest(manifest)).toThrow(OEMError);
    await expect(loadOEMLayer(resources, manifest, level)).rejects.toBeInstanceOf(OEMError);
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each(['metadata', 'terrain', 'landmark'] as const)('checks the %s path before fetching', async (key) => {
  const { manifest, entry, fetch } = fixture({ landmark });
  entry[key]!.path = '/layers/%2e%2e/private';
  expect(() => validateOEMManifest(manifest)).toThrow(OEMError);
  await expect(loadOEMLayer(resources, manifest, level)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  { version: 1 },
  { level: interior },
  { subregion: 'WL_1' },
  { regionKey: 'Valley_4' },
  { floors: [{ ...floors[0], number: 0.5 }] },
  { points: { '1': { position: [0, 1], floor: 0 } } },
  { points: { '1': { position: [0, null, 2], floor: 0 } } },
  { points: { '1': { position: [0, 1, 2], floor: 999 } } },
  { batches: [{ ...small, id: 260, indexType: 'u8' }] },
  { batches: [{ ...small, id: 260, positions: 8 }] },
  { landmark: { ...landmark, styles: [{ start: 0, count: 6 }] } },
  { landmark: { ...landmark, rotors: [{ ...rotor, indices: -3 }] } },
  { landmark: { ...landmark, rotors: [{ ...size, axis: placement.axis }] } },
  { landmark: { ...landmark, rotors: [{ ...rotor, pivot: [0, null, 1] }] } },
  { landmark: { ...landmark, rotors: [{ ...rotor, axis: [0, 0, 0] }] } },
])('rejects malformed layer metadata before requesting geometry %j', async (changes) => {
  const { manifest, fetch } = fixture(changes);
  await expect(loadOEMLayer(resources, manifest, level)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  ['truncated', padded.subarray(0, -2)],
  ['extra bytes', Buffer.concat([padded, Buffer.alloc(2)])],
] as const)('rejects a layout with %s before fetching geometry', async (_, bytes) => {
  const { manifest, entry, fetch } = fixture({ batches: [{ ...small, id: 260 }] }, bytes);
  await expect(loadOEMLayer(resources, manifest, level)).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    path: entry.terrain.path,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  ['nonzero padding', Buffer.concat([padded.subarray(0, -1), Buffer.from([1])])],
  ['out-of-range index', Buffer.concat([padded.subarray(0, -4), Buffer.from([3, 0, 0, 0])])],
  ['nonfinite vertex', Buffer.concat([Buffer.from(new Float32Array([NaN]).buffer), padded.subarray(4)])],
] as const)('rejects invalid geometry with %s', async (_, bytes) => {
  const { manifest } = fixture({ batches: [{ ...small, id: 260 }] }, bytes);
  await expect(loadOEMLayer(resources, manifest, level)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
});

it('checks the exact byte lengths of metadata and binary responses', async () => {
  const { manifest, entry, files } = fixture();
  entry.metadata.bytes++;
  await expect(loadOEMLayer(resources, manifest, level)).rejects.toMatchObject({ path: entry.metadata.path });
  entry.metadata.bytes--;
  files.set('terrain.bin', padded);
  await expect(loadOEMLayer(resources, manifest, level)).rejects.toMatchObject({ path: entry.terrain.path });
});

it('stops waiting for an unresponsive body and skips requests for an aborted signal', async () => {
  const { manifest, fetch } = fixture();
  const controller = new AbortController();
  const started = deferred<void>();
  const pending = deferred<ArrayBuffer>();
  const response = new Response();
  vi.spyOn(response, 'arrayBuffer').mockImplementation(() => {
    started.resolve();
    return pending.promise;
  });
  fetch.mockResolvedValueOnce(response);
  const loading = loadOEMLayer(resources, manifest, level, controller.signal);
  await started.promise;
  controller.abort();
  await expect(loading).rejects.toBe(controller.signal.reason);
  await expect(loadOEMLayer(resources, manifest, level, controller.signal)).rejects.toBe(
    controller.signal.reason,
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  pending.reject(new Error('late rejection'));
});
