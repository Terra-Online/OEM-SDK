import type { OEMLayer, OEMPoint, OEMPointType, OEMResources } from '@opendfieldmap/core';
import { DirectionalLight, HemisphereLight, OrthographicCamera, Scene, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createLayerModel, direction } from './layerModel';
import { createLayerMarkers } from './layerMarkers';

export function createLayerView(
  host: HTMLElement,
  resources: OEMResources,
  types: Record<string, OEMPointType>,
  onPick: (point: OEMPoint | undefined) => void,
) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  renderer.localClippingEnabled = true;
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute(
    'aria-label',
    '3D terrain. Drag or use arrow keys to orbit, right-drag to pan, scroll or use plus and minus to zoom. Home fits the scene.',
  );
  const overlay = document.createElement('canvas');
  overlay.setAttribute('aria-hidden', 'true');
  const context = overlay.getContext('2d')!;

  host.append(canvas, overlay);
  const camera = new OrthographicCamera();
  const controls = new OrbitControls(camera, canvas);
  controls.minZoom = 0.4;
  controls.maxZoom = 64;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minPolarAngle = 0.04;
  const scene = new Scene();
  const sun = new DirectionalLight(0xfff8ed, 2.36);
  const fill = new DirectionalLight(0xe6f0ff, 0.43);
  sun.position.set(-550, 670, 460);
  fill.position.set(450, 260, -540);
  scene.add(sun, fill, new HemisphereLight(0xf5f8ff, 0x8e8a87, 0.94));

  let model: ReturnType<typeof createLayerModel> | undefined;

  let points: ReadonlyMap<string, OEMPoint> = new Map();
  let visible: readonly string[] | '*' = [];
  let tier = 0;
  let frame: ReturnType<NonNullable<typeof model>['frame']> | undefined;
  let selected: string | undefined;
  let width = 1,
    height = 1;
  let animation = 0;

  const render = () => {
    animation = 0;
    renderer.render(scene, camera);
    context.clearRect(0, 0, width, height);

    if (!model) return;
    for (const anchor of model.anchors) {
      const screen = anchor.screen.copy(anchor.world).project(camera);
      screen.x = ((screen.x + 1) * width) / 2;
      screen.y = ((1 - screen.y) * height) / 2;
    }
    markers.draw(
      context,
      model.anchors,
      points,
      visible,
      selected,
      tier,
      camera.zoom,
      model.occlusion(camera, width, height),
    );
  };
  const redraw = () => {
    if (!animation) animation = requestAnimationFrame(render);
  };

  const markers = createLayerMarkers(resources, types, redraw);
  const resize = () => {
    if (!frame) return;
    width = Math.max(1, host.clientWidth);
    height = Math.max(1, host.clientHeight);
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    overlay.width = Math.round(width * ratio);
    overlay.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const unit = Math.max(frame.size.x / width, frame.size.y / height, 0.001) / 0.82;
    camera.right = (width * unit) / 2;
    camera.left = -camera.right;
    camera.top = (height * unit) / 2;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    redraw();
  };
  const fit = () => {
    if (!model) return;
    tier = 0;
    frame = model.frame();
    const radius = Math.max(1, frame.size.length());
    controls.target.copy(frame.center);
    camera.position.copy(frame.center).addScaledVector(direction, 2 * radius);
    camera.near = 0.1;
    camera.far = 5 * radius;
    camera.zoom = 1;
    controls.update();
    resize();
  };

  const select = (id?: string, focus = false) => {
    selected = id;
    if (!id || focus) {
      const anchor = id ? model?.anchors.find((item) => item.id === id) : undefined;
      tier = model?.emphasize(anchor?.floor) ?? 0;
      if (anchor) {
        resize();
        camera.position.sub(controls.target).add(anchor.world);
        controls.target.copy(anchor.world);
        const span = camera.top - camera.bottom;
        const radius = Math.min(60, span * 0.28);
        camera.zoom = Math.min(
          controls.maxZoom,
          (0.82 * Math.min(span, camera.right - camera.left)) / (2 * radius),
        );
        camera.updateProjectionMatrix();
        controls.update();
      }
    }
    redraw();
  };
  let start: PointerEvent | undefined;
  const down = (event: PointerEvent) => {
    start = event.isPrimary && event.button === 0 ? event : undefined;
  };
  const cancel = () => {
    start = undefined;
  };
  const up = (event: PointerEvent) => {
    const previous = start;
    cancel();
    if (
      !model ||
      previous?.pointerId !== event.pointerId ||
      Math.hypot(previous.clientX - event.clientX, previous.clientY - event.clientY) > 6
    )
      return;
    const rect = canvas.getBoundingClientRect();

    const id = markers.pick(
      event.clientX - rect.left,
      event.clientY - rect.top,
      event.pointerType === 'touch',
    );
    onPick(id ? points.get(id) : undefined);
  };
  const key = (event: KeyboardEvent) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    switch (event.key) {
      case 'ArrowLeft':
        controls.rotateLeft(0.12);
        break;
      case 'ArrowRight':
        controls.rotateLeft(-0.12);
        break;
      case 'ArrowUp':
        controls.rotateUp(0.12);
        break;
      case 'ArrowDown':
        controls.rotateUp(-0.12);
        break;
      case '+':
      case '=':
        controls.dollyIn(1.25);
        break;
      case '-':
        controls.dollyOut(1.25);
        break;
      case 'Home':
        fit();
        break;
      default:
        return;
    }
    event.preventDefault();
    controls.update();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(host);

  controls.addEventListener('change', redraw);
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointercancel', cancel);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('keydown', key);
  const clear = () => {
    if (!model) return;
    scene.remove(model.terrain, model.landmarks);
    model.dispose();
    model = undefined;
  };

  return {
    show(layer: OEMLayer, items: ReadonlyMap<string, OEMPoint>, filters: readonly string[] | '*') {
      clear();
      selected = undefined;
      points = items;
      visible = filters;
      model = createLayerModel(layer);
      scene.add(model.terrain, model.landmarks);
      fit();
    },
    select,
    filter(filters: readonly string[] | '*') {
      visible = filters;
      redraw();
    },
    destroy() {
      cancelAnimationFrame(animation);
      observer.disconnect();
      controls.removeEventListener('change', redraw);
      controls.dispose();
      markers.destroy();
      clear();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      overlay.remove();
    },
  };
}
