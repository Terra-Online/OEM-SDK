import { withOEMAbort, getOEMRegion, loadOEMLayer } from '@opendfieldmap/core';
import type { OEMManifest, OEMPoint, OEMPointType, OEMResources } from '@opendfieldmap/core';
import type { OEMWidget, OEMWidgetState } from '@opendfieldmap/sdk';
import type { createLayerView } from './layerView';

export function createDemoLayers(
  app: HTMLElement,
  resources: OEMResources,
  manifest: OEMManifest,
  types: Record<string, OEMPointType>,
  setError: (error?: unknown) => void,
  onPreview: (active: boolean) => void,
) {
  const catalog = manifest.layers;
  if (!catalog) return;
  const { regions, levels } = catalog;
  const element = document.createElement('div');
  element.className = 'demoLayer';
  const surface = document.createElement('div');
  surface.className = 'mapRoot layerSurface';
  element.append(surface);
  let widget: OEMWidget;
  let state: OEMWidgetState;
  let request: AbortController | undefined;
  let viewer: ReturnType<typeof createLayerView> | undefined;
  let selected: OEMPoint | undefined;
  function close() {
    request?.abort();
    request = undefined;
    element.setAttribute('aria-busy', 'false');
    app.classList.remove('showLayers');
    onPreview(false);
    viewer?.destroy();
    viewer = undefined;
    if (!widget.destroyed) widget.setLayersActive(false);
  }
  function toggle(active: boolean) {
    if (active) {
      void display(selected);
      return;
    }
    close();
    if (
      selected &&
      selected.regionId === widget.getState().regionId &&
      state.subregionId === widget.getState().subregionId
    ) {
      const region = getOEMRegion(manifest, selected.regionId);
      void widget
        .setOptions({
          region: selected.regionId,
          subregion: selected.subregionId,
          center: { x: selected.position.x, z: selected.position.z },
          zoom: Math.max(state.zoom, region.maxNativeZoom),
          floor: selected.position.floorId ?? 'M',
        })
        .catch(setError);
    }
  }
  function syncMarkers() {
    if (selected && state.markerTypes !== '*' && !state.markerTypes.includes(selected.type)) pick();
    viewer?.filter(state.markerTypes);
  }
  function pick(point?: OEMPoint) {
    selected = point;
    viewer?.select(point?.id);
  }
  async function display(point?: OEMPoint) {
    const { regionId, subregionId } = state;
    const region = getOEMRegion(manifest, regionId);
    const subregion =
      point?.subregionId ?? subregionId ?? region.subregions.find((sub) => regions[sub.id])?.id;
    const level = subregion && regions[subregion];
    if (!level || !widget.getControlState().showFloorSelector) {
      close();
      return;
    }
    setError();
    request?.abort();
    const controller = new AbortController();
    request = controller;
    const { signal } = controller;
    selected = point;
    surface.dataset.theme = state.theme;
    element.setAttribute('aria-busy', 'true');
    app.classList.add('showLayers');
    widget.setLayersActive(true);
    onPreview(true);
    try {
      if (state.satellite) {
        await widget.setOptions({ satellite: false });
        signal.throwIfAborted();
      }
      // The same subregion may have an exterior and a separate interior. Never infer XYZ from the planar transform.
      const read = async () => {
        let layer = await loadOEMLayer(resources, manifest, level, signal);
        if (!point || layer.points[point.id]) return layer;
        for (const [id, entry] of Object.entries(levels)) {
          if (id === level || entry.subregion !== subregion) continue;
          layer = await loadOEMLayer(resources, manifest, id, signal);
          if (layer.points[point.id]) return layer;
        }
      };
      const [layer, { createLayerView }] = await withOEMAbort(
        Promise.all([read(), import('./layerView')]),
        signal,
      );
      signal.throwIfAborted();
      if (!layer) {
        selected = undefined;
        close();
        return;
      }
      const points = new Map<string, OEMPoint>();
      if (state.markerTypes.length) {
        for (const id of Object.keys(layer.points)) {
          const marker = widget.getPoint(id);
          if (marker?.subregionId === subregion && marker.regionId === regionId) points.set(id, marker);
        }
      }
      if (point) points.set(point.id, point);
      viewer ??= createLayerView(surface, resources, types, pick);
      viewer.show(layer, points, state.markerTypes);
      if (point) viewer.select(point.id, true);
      syncMarkers();
    } catch (error) {
      if (signal.aborted) return;
      selected = undefined;
      close();
      setError(error);
    } finally {
      if (request === controller && !signal.aborted) element.setAttribute('aria-busy', 'false');
    }
  }
  function sync(next: OEMWidgetState) {
    const before = state;
    state = next;
    if (before.regionId !== next.regionId || before.subregionId !== next.subregionId) {
      selected = undefined;
      if (request) void display();
    } else if (request) {
      surface.dataset.theme = next.theme;
      syncMarkers();
    }
  }
  const onKey = (event: KeyboardEvent) => {
    if (request && event.key === 'Escape' && !event.defaultPrevented) toggle(false);
  };

  return {
    layersView: { element, toggle },
    selectView(view: 'map' | 'satellite' | 'layers') {
      if (view === 'layers') {
        toggle(true);
        return;
      }
      if (request) toggle(false);
      void widget.setOptions({ floor: 'M', satellite: view === 'satellite' }).catch(setError);
    },
    bind(instance: OEMWidget) {
      window.addEventListener('keydown', onKey);
      widget = instance;
      state = widget.getState();
      // Region changes precede statechange while associated optional data is being loaded.
      widget.on('regionchange', () => {
        selected = undefined;
        request?.abort();
        if (request) element.setAttribute('aria-busy', 'true');
      });
      widget.on('statechange', sync);
    },
    locate(point: OEMPoint, active: boolean) {
      selected = point;
      if (active) return display(point);
    },
    display,
    destroy() {
      window.removeEventListener('keydown', onKey);
      if (request) close();
    },
  };
}
