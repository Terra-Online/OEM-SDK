// @vitest-environment jsdom
import { OrthographicCamera } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { createLayerMarkers } from '../examples/basic/layerMarkers';
import { createLayerModel } from '../examples/basic/layerModel';
import { deferred } from './fixtures';

afterEach(() => vi.unstubAllGlobals());

const point = (id: string, type: string) => ({
  id,
  type,
  tier: 99,
  regionId: 'r',
  subregionId: 's',
  position: { regionId: 'r', x: 0, z: 0 },
  raw: { x: 0, y: 0, z: 0 },
});

function setup() {
  const pending = new Map<string, ReturnType<typeof deferred<void>>>();
  vi.stubGlobal(
    'Image',
    class {
      complete = true;
      naturalWidth = 32;
      naturalHeight = 32;
      src = '';
      decode() {
        const image = deferred<void>();
        pending.set(this.src, image);
        return image.promise;
      }
    },
  );
  const category = { main: 'a', sub: 'b' };
  const baseUrl = 'https://assets.invalid';
  const redraw = vi.fn<() => void>();
  const markers = createLayerMarkers(
    { baseUrl, manifestPath: 'manifest.json' },
    {
      plain: { key: 'plain', category, icon: 'plain', noFrame: true },
      pair: { key: 'pair', category, icon: 'main', subIcon: 'side' },
    },
    redraw,
  );
  const ready = (name: string) => {
    const frame = deferred<void>();
    redraw.mockImplementationOnce(() => frame.resolve());
    pending.get(baseUrl + '/' + name)!.resolve();
    return frame.promise;
  };
  const canvas = document.createElement('canvas');
  canvas.width = 300;
  canvas.height = 200;
  const paint = vi.fn();
  const ctx = Object.assign(canvas.getContext('2d')!, { getTransform: () => ({ a: 1 }), drawImage: paint });
  return { markers, ctx, paint, ready };
}

it.each(['main', 'side'])('only reserves and picks decoded artwork when %s finishes first', async (first) => {
  const { markers, ctx, paint, ready } = setup();
  const anchors = ['front', 'back'].map((id, i) => ({ id, tier: 0, screen: { x: 100, y: 100, z: i / 2 } }));
  const points = new Map([
    ['front', point('front', 'pair')],
    ['back', point('back', 'plain')],
  ]);
  const draw = () => markers.draw(ctx, anchors, points, '*', undefined, 0, 1, () => false);
  draw();
  expect(paint).not.toHaveBeenCalled();
  expect(markers.pick(100, 84, false)).toBeUndefined();
  await ready('plain');
  await ready(first);
  draw();
  expect(paint).toHaveBeenCalledOnce();
  expect(markers.pick(100, 84, false)).toBe(first === 'main' ? 'front' : 'back');
  expect(markers.pick(136, 84, true)).toBeUndefined();
  await ready(first === 'main' ? 'side' : 'main');
  draw();
  expect(markers.pick(136, 84, false)).toBe('front');
  markers.destroy();
});

it('shares authored tiers, ignores muted decks and keeps focused points above terrain', async () => {
  const { markers, ctx, paint, ready } = setup();
  const deck = (id: number, x: number, y: number) => ({
    id,
    positions: new Float32Array([-14, y, -10, x, y, -10, x, y, 10, -14, y, 10]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  });
  const model = createLayerModel({
    level: 'test',
    regionKey: 'r',
    subregion: 's',
    floors: [41, 42, 43].map((id) => ({ id, number: id === 43 ? 0 : -2, names: {} })),
    batches: [deck(41, -4, 0), deck(42, 5, 0), deck(43, 0, 5)],
    points: {
      covered: { floor: 41, position: [-9, 0, 0] },
      edge: { floor: 42, position: [0, 0, 0] },
      top: { floor: 43, position: [-9, 4.9, 6] },
    },
  });
  const camera = new OrthographicCamera(-15, 15, 10, -10, 0.1, 50);
  camera.position.y = 20;
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  model.terrain.updateMatrixWorld();
  const points = new Map(
    model.anchors.map(({ id, screen, world }) => {
      screen.copy(world).project(camera);
      screen.set((1 + screen.x) * 150, (1 - screen.y) * 100, screen.z);
      return [id, point(id, 'plain')];
    }),
  );
  const draw = (floor: number, selected?: string) => {
    paint.mockClear();
    const tier = model.emphasize(floor);
    markers.draw(
      ctx,
      model.anchors,
      points,
      selected ? [] : '*',
      selected,
      tier,
      1,
      model.occlusion(camera, 300, 200),
    );
  };
  draw(43);
  await ready('plain');
  draw(43);
  expect(paint).toHaveBeenCalledTimes(2);
  expect(markers.pick(60, 100, false)).toBeUndefined();
  expect(markers.pick(140, 100, false)).toBeUndefined();
  expect(markers.pick(160, 100, false)).toBe('edge');
  expect(markers.pick(60, 40, false)).toBe('top');
  draw(41);
  expect(markers.pick(60, 100, false)).toBe('covered');
  expect(markers.pick(140, 100, false)).toBe('edge');
  expect(markers.pick(60, 40, false)).toBeUndefined();
  draw(0, 'covered');
  expect(paint).toHaveBeenCalledOnce();
  expect(markers.pick(60, 100, false)).toBe('covered');
  markers.destroy();
  model.dispose();
});
