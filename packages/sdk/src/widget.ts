import {
  defaultOEMResources,
  getOEMRegion,
  invalid,
  OEMError,
  loadOEMManifest,
  checkOEMManifestVersion,
} from '@opendfieldmap/core';
import type { OEMManifest, OEMResources } from '@opendfieldmap/core';
import { createOEM, resolveOEMMapConfig } from '@opendfieldmap/map';
import type {
  OEM,
  OEMCustomPoint,
  OEMFeatureName,
  OEMResourceStates,
  OEMBehaviorOptions,
  OEMCommandOptions,
} from '@opendfieldmap/map';
import { mountControls } from './components';
import type { Control, ControlContext } from './components/types';
import { installFonts } from './fonts';
import { snapshotOEMWidgetConfig, resolveOEMWidgetControls } from './config';
import type { OEMWidget, OEMWidgetConfig, OEMWidgetEvents, OEMWidgetOptions, OEMWidgetState } from './types';

const mounted = new WeakMap<HTMLElement, symbol>();
const resolveContainer = (container: string | HTMLElement): HTMLElement => {
  const element = typeof container === 'string' ? document.querySelector<HTMLElement>(container) : container;
  if (!element) throw new Error(`OEM Widget container not found: ${container}`);
  return element;
};
const hasMarkers = (state: OEMWidgetState) => state.markerTypes === '*' || state.markerTypes.length > 0;

class Widget implements OEMWidget {
  destroyed = false;
  private controls: Control;
  private readonly layers?: ControlContext['layers'];
  private zoomLocked: boolean;
  private unsubscribeState: () => void;
  private unsubscribeDestroy: () => void;

  constructor(
    private root: HTMLElement,
    private mapHost: HTMLElement,
    readonly map: OEM,
    private manifest: OEMManifest,
    private options: OEMWidgetOptions,
    private releaseHost: () => void,
  ) {
    const { layersView } = options;
    if (layersView) {
      layersView.element.hidden = true;
      layersView.element.classList.add('layersView');
      root.append(layersView.element);
      const defaults = manifest.layers?.regions;
      if (defaults) {
        this.layers = {
          active: false,
          supports: (regionId) =>
            getOEMRegion(manifest, regionId).subregions.some(({ id }) => Object.hasOwn(defaults, id)),
          toggle: layersView.toggle,
        };
      }
    }
    this.zoomLocked = map.getState().lockZoom;
    this.controls = this.mount();
    this.controls.sync(map.getState());
    this.unsubscribeState = map.on('statechange', this.sync);
    this.unsubscribeDestroy = map.on('destroy', this.destroy);
    options.signal?.addEventListener('abort', this.destroy, { once: true });
  }
  private assertAlive(): void {
    if (this.destroyed) throw new Error('OEM Widget has been destroyed');
  }
  private report(error: unknown): void {
    if (this.destroyed) return;
    try {
      this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
    } catch (cause) {
      console.error(
        new OEMError('CALLBACK_FAILED', 'onError', 'OEM error handler failed', undefined, { cause }),
      );
    }
  }
  private mount(): Control {
    const controls = resolveOEMWidgetControls(this.options);
    return mountControls(
      this.root,
      {
        regionSelector: controls.showRegionSelector,
        floorSelector: controls.showFloorSelector,
        scaleBar: controls.showScaleBar,
        horizontalSelectors: controls.horizontalSelectors,
      },
      {
        manifest: this.manifest,
        layers: this.layers,
        zoomLocked: this.zoomLocked,
        apply: (update) => {
          void this.map.update(update).catch((error) => this.report(error));
        },
        zoomTo: (zoom, options) => {
          void this.map.setZoom(zoom, options).catch((error) => this.report(error));
        },
      },
    );
  }
  private sync = (state: OEMWidgetState): void => {
    if (this.destroyed) return;
    this.root.dataset.theme = state.theme;
    if (this.layers?.active && !this.layers.supports(state.regionId)) this.showLayers(false);
    if (state.lockZoom !== this.zoomLocked) {
      this.zoomLocked = state.lockZoom;
      this.controls.destroy?.();
      this.controls = this.mount();
    }
    this.controls.sync(state);
    try {
      this.options.onStateChange?.(this.map.getState());
    } catch (cause) {
      this.report(
        new OEMError('CALLBACK_FAILED', 'onStateChange', 'OEM state handler failed', undefined, { cause }),
      );
    }
  };
  getState(): OEMWidgetState {
    this.assertAlive();
    return this.map.getState();
  }
  getControlState() {
    this.assertAlive();
    return resolveOEMWidgetControls(this.options);
  }
  getResourceState(): OEMResourceStates {
    this.assertAlive();
    return this.map.getResourceState();
  }
  retry(feature?: OEMFeatureName): Promise<void> {
    this.assertAlive();
    return this.map.retry(feature);
  }
  private showLayers(active: boolean): void {
    if (!this.layers || !this.options.layersView) return;
    this.layers.active = active;
    this.options.layersView.element.hidden = !active;
    // Keep Leaflet's viewport measurable during region changes in the 3D view.
    this.mapHost.style.visibility = active ? 'hidden' : '';
    this.mapHost.inert = active;
  }
  setLayersActive(active: boolean): void {
    this.assertAlive();
    if (!this.layers) return;
    const state = this.map.getState();
    this.showLayers(active && this.layers.supports(state.regionId));
    this.controls.sync(state);
  }
  async setOptions(config: OEMWidgetConfig): Promise<void> {
    this.assertAlive();
    const snapshot = snapshotOEMWidgetConfig(config);
    await this.map.update(snapshot);
    this.assertAlive();
    const previous = this.getControlState();
    const next = resolveOEMWidgetControls({ ...previous, ...snapshot });
    if (
      Object.keys(previous).some(
        (key) => previous[key as keyof typeof previous] !== next[key as keyof typeof next],
      )
    ) {
      Object.assign(this.options, next);
      this.controls.destroy?.();
      this.controls = this.mount();
      this.controls.sync(this.map.getState());
    }
  }
  setCustomPoints(points: readonly OEMCustomPoint[]): Promise<void> {
    this.assertAlive();
    return this.map.setCustomPoints(points);
  }
  loadCustomPoints(url: string): Promise<void> {
    this.assertAlive();
    return this.map.loadCustomPoints(url);
  }
  clearCustomPoints(): Promise<void> {
    this.assertAlive();
    return this.map.clearCustomPoints();
  }
  getPoint(id: string) {
    this.assertAlive();
    return this.map.getPoint(id);
  }
  loadPoint(id: string) {
    this.assertAlive();
    return this.map.loadPoint(id);
  }
  loadBehavior(id: string, options?: OEMCommandOptions) {
    this.assertAlive();
    return this.map.loadBehavior(id, options);
  }
  setBehaviorPoint(id: string | null, options?: OEMBehaviorOptions): Promise<void> {
    this.assertAlive();
    return this.map.setBehaviorPoint(id, options);
  }
  on<Event extends keyof OEMWidgetEvents>(
    event: Event,
    handler: (payload: OEMWidgetEvents[Event]) => void,
  ): () => void {
    this.assertAlive();
    return this.map.on(event, handler);
  }
  resize(): void {
    this.assertAlive();
    this.map.resize();
  }
  destroy = (): void => {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribeState();
    this.unsubscribeDestroy();
    this.controls.destroy?.();
    this.options.signal?.removeEventListener('abort', this.destroy);
    this.map.destroy();
    this.releaseHost();
  };
}

/** Creates an embeddable Open Endfield Map Widget. */
export async function createOEMWidget(
  container: string | HTMLElement,
  options: OEMWidgetOptions = {},
): Promise<OEMWidget> {
  if (typeof document === 'undefined') throw new Error('createOEMWidget must run in a browser');
  if (!options || typeof options !== 'object') invalid('options', 'Expected options');
  options = { ...options, ...snapshotOEMWidgetConfig(options) };
  if (options.customPoints !== undefined && options.customPointsUrl !== undefined) {
    throw new Error('Pass either customPoints or customPointsUrl, not both');
  }
  options.signal?.throwIfAborted();
  const host = resolveContainer(container);
  if (mounted.has(host)) throw new Error('This container already hosts an OEM Widget');

  const root = document.createElement('div');
  root.className = 'oemWidget loading';
  if (options.className) root.classList.add(...options.className.split(/\s+/).filter(Boolean));
  root.dataset.theme = options.theme ?? 'light';
  const mapHost = document.createElement('div');
  mapHost.className = 'mapHost';
  root.append(mapHost);
  host.append(root);
  const token = Symbol('OEM Widget creation');
  mounted.set(host, token);

  let core: OEM | undefined;
  let widget: Widget | undefined;
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal?.reason);
  const releaseHost = () => {
    options.signal?.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', cancel);
    const element = options.layersView?.element;
    if (element?.parentNode === root) {
      element.remove();
      element.classList.remove('layersView');
    }
    root.remove();
    if (mounted.get(host) === token) mounted.delete(host);
  };
  const cancel = () => {
    if (widget) widget.destroy();
    else {
      core?.destroy();
      releaseHost();
    }
  };
  controller.signal.addEventListener('abort', cancel, { once: true });
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) abort();
  try {
    controller.signal.throwIfAborted();
    const resources: OEMResources = options.resources ?? defaultOEMResources;
    const manifest =
      options.manifest !== undefined
        ? checkOEMManifestVersion(options.manifest)
        : await loadOEMManifest(resources, controller.signal);
    controller.signal.throwIfAborted();
    installFonts(root, manifest, resources);
    const state = resolveOEMMapConfig(options, manifest);
    core = await createOEM(mapHost, {
      resources,
      manifest,
      regionId: state.regionId,
      floorId: state.floorId,
      locale: state.locale,
      theme: state.theme,
      view: {
        regionId: state.regionId,
        floorId: state.floorId,
        x: state.center.x,
        z: state.center.z,
        zoom: state.zoom,
      },
      features: {
        points: hasMarkers(state),
        labels: state.labels,
        boundaries: state.boundaries,
        boundarySource: state.boundarySource,
      },
      satellite: state.satellite,
      markerClustering: state.markerClustering,
      customPoints: options.customPoints,
      customPointsUrl: options.customPointsUrl,
      pointFilter: {
        types: state.markerTypes === '*' ? undefined : state.markerTypes,
        subregions: state.subregionId ? [state.subregionId] : undefined,
      },
      lockDrag: state.lockDrag,
      lockZoom: state.lockZoom,
      signal: controller.signal,
      onError: options.onError,
    });
    controller.signal.throwIfAborted();
    widget = new Widget(
      root,
      mapHost,
      core,
      manifest,
      { ...options, signal: controller.signal },
      releaseHost,
    );
    root.classList.remove('loading');
    options.onReady?.(widget);
    return widget;
  } catch (error) {
    if (widget) widget.destroy();
    else {
      core?.destroy();
      controller.abort();
      releaseHost();
    }
    throw error;
  }
}
