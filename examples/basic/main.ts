/// <reference types="vite/client" />
import {
  defaultOEMResources,
  fetchOEMJson,
  getOEMDefaultFloor,
  getOEMRegion,
  loadOEMManifest,
  resolveOEMAsset,
  withOEMAbort,
} from '@opendfieldmap/core';
import type { OEMManifest, OEMPointType, OEMResources } from '@opendfieldmap/core';
import { createDemoLayers } from './demoLayers';
import {
  createOEMWidget,
  createClickPointTool,
  parseOEMUrlPatch,
  OEM_MAP_DEFAULTS,
  OEM_WIDGET_CONTROL_DEFAULTS,
} from '@opendfieldmap/sdk';
import type {
  OEMClickPointTool,
  OEMCustomPoint,
  OEMMapClick,
  OEMWidget,
  OEMWidgetConfig,
  OEMWidgetState,
} from '@opendfieldmap/sdk';
import '@opendfieldmap/sdk/style.css';
import { createDemoConfigPanel } from './configPanel';
import type { DemoConfigPanel, DemoCreationConfig, DemoVersionOption } from './configPanel';
import { createDemoCustomPointsPanel } from './customPointsPanel';
import type { DemoCustomPointsPanel } from './customPointsPanel';
import { createDemoClickPointsPanel } from './clickPointsPanel';
import type { DemoClickPointsPanel, OEMClickPointMode } from './clickPointsPanel';
import './style.scss';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('Demo root not found');

const widgetHost = document.createElement('div');
widgetHost.id = 'widgetHost';
const error = document.createElement('div');
error.className = 'demoError';
error.hidden = true;
error.setAttribute('role', 'alert');
app.append(widgetHost, error);

const urlOptions = window.location.search ? parseOEMUrlPatch(window.location.search) : {};
const usesLocalResources = import.meta.env.DEV;
const candidate = usesLocalResources && import.meta.env.MODE === 'candidate';
const stableResources: OEMResources = usesLocalResources
  ? { ...defaultOEMResources, baseUrl: window.location.origin }
  : defaultOEMResources;
type ReleaseHistory = {
  schemaVersion: number;
  versions: Array<{
    id: string;
    gameVersion: string;
    gameBuild: string;
    manifestPath: string;
    generatedAt: string;
  }>;
  previous?: ReleaseHistory['versions'][number];
};

const loadHistory = async (): Promise<ReleaseHistory['versions']> => {
  try {
    const history = await fetchOEMJson<ReleaseHistory>(
      resolveOEMAsset(defaultOEMResources.baseUrl, '/channels/history.json'),
      AbortSignal.timeout(5000),
    );
    if (history.schemaVersion !== 1 || !Array.isArray(history.versions)) return [];
    const entries = history.previous ? [...history.versions, history.previous] : history.versions;
    return entries.filter(
      (entry) =>
        entry &&
        /^atlos-[a-f0-9]{7}$/.test(entry.id) &&
        /^\d+_\d+_\d+$/.test(entry.gameVersion) &&
        /^\d+-\d+$/.test(entry.gameBuild) &&
        entry.manifestPath === `/releases/${entry.id}/manifest.json`,
    );
  } catch {
    return [];
  }
};
const defaultMarkerTypes = ['aurylene', 'crate_i', 'crate_ii', 'crate_iii', 'cratesurprise', 'cratelocked'];
const defaultLayers = { locale: 'en-US', markerTypes: defaultMarkerTypes };
const defaultConfig: OEMWidgetConfig = {
  ...defaultLayers,
  region: 'VL',
  subregion: 'VL_1',
  center: { x: 3848, z: -5072 },
};
const defaultCreation: DemoCreationConfig = {
  ...OEM_WIDGET_CONTROL_DEFAULTS,
  lockDrag: OEM_MAP_DEFAULTS.lockDrag,
  lockZoom: OEM_MAP_DEFAULTS.lockZoom,
  theme: OEM_MAP_DEFAULTS.theme,
  showFloorSelector: true,
};
const instanceIcon = new URL('../assets/instance.webp', import.meta.url).href;
// Bump this key whenever the demo's custom-point JSON schema/content changes.
const customPointsCacheKey = 'xz-v2';
const defaultCustomPointsUrl = usesLocalResources
  ? `${new URL('/examples/basic/custom-points.json', document.baseURI).href}?v=${customPointsCacheKey}`
  : `${new URL('assets/custom-points.json', document.baseURI).href}?v=${customPointsCacheKey}`;
const defaultCustomPoints: OEMCustomPoint[] = [
  {
    id: 'custom-instance-1',
    position: { regionId: 'Valley_4', x: 400, z: -562.5, floorId: 'M' },
    style: 'framed',
    icon: instanceIcon,
  },
  {
    id: 'custom-instance-2',
    position: { regionId: 'Valley_4', x: 500, z: -631.25, floorId: 'M' },
    style: 'framed',
    icon: instanceIcon,
  },
  {
    id: 'custom-instance-3',
    position: { regionId: 'Valley_4', x: 575, z: -712.5, floorId: 'M' },
    style: 'framed',
    icon: instanceIcon,
  },
];

let widget: OEMWidget | undefined;
let panel: DemoConfigPanel | undefined;
let customPointsPanel: DemoCustomPointsPanel | undefined;
let clickPointsPanel: DemoClickPointsPanel | undefined;
let manifest: OEMManifest;
let versions: readonly DemoVersionOption[] = [];
let selectedVersion: DemoVersionOption;
let creation = {
  ...defaultCreation,
  theme: urlOptions.theme ?? defaultCreation.theme,
  lockDrag: urlOptions.lockDrag ?? defaultCreation.lockDrag,
  lockZoom: urlOptions.lockZoom ?? defaultCreation.lockZoom,
  showScaleBar: urlOptions.showScaleBar ?? defaultCreation.showScaleBar,
  showRegionSelector: urlOptions.showRegionSelector ?? defaultCreation.showRegionSelector,
  showFloorSelector: urlOptions.showFloorSelector ?? defaultCreation.showFloorSelector,
  horizontalSelectors: urlOptions.horizontalSelectors ?? defaultCreation.horizontalSelectors,
};
let customPoints: OEMCustomPoint[] = defaultCustomPoints.map((point) => ({
  ...point,
  position: { ...point.position },
}));
let customPointsUrl: string | undefined = defaultCustomPointsUrl;
let clickPointMode: OEMClickPointMode = 'multiple';
let clickTool: OEMClickPointTool | undefined;
let operation = Promise.resolve();
let layers: ReturnType<typeof createDemoLayers>;

const reportError = (cause?: unknown) => {
  error.hidden = cause === undefined;
  error.textContent = cause instanceof Error ? cause.message : String(cause ?? '');
};

const handleMapClick = (click: OEMMapClick): void => {
  customPointsPanel?.setPickStatus(click);
};

const applyClickPointMode = (mode: OEMClickPointMode): void => {
  clickPointMode = mode;
  clickPointsPanel?.setMode(mode);
  const tool = clickTool;
  void tool?.setMode(mode).catch((error) => {
    if (!tool.destroyed) reportError(error);
  });
};

const toConfig = (state: OEMWidgetState): OEMWidgetConfig => ({
  region: state.regionId,
  subregion: state.subregionId,
  floor: state.floorId,
  locale: state.locale,
  markerTypes: state.markerTypes === '*' ? '*' : [...state.markerTypes],
  labels: state.labels,
  boundaries: state.boundaries,
  boundarySource: state.boundarySource,
  satellite: state.satellite,
  markerClustering: state.markerClustering,
  zoom: state.zoom,
  center: { ...state.center },
});

const loadVersion = async (
  version: DemoVersionOption,
  config: OEMWidgetConfig,
  preloadedManifest?: OEMManifest,
): Promise<void> => {
  const resources: OEMResources = { baseUrl: version.baseUrl, manifestPath: version.manifestPath };
  const nextManifest = preloadedManifest ?? (await loadOEMManifest(resources));
  const pointTypes = await fetchOEMJson<Record<string, OEMPointType>>(
    resolveOEMAsset(resources.baseUrl, nextManifest.types.path),
  );
  // A historical release may predate the current district, floor, or satellite imagery.
  if (!preloadedManifest && widget) {
    const region = nextManifest.regions.find((item) => item.id === config.region);
    const keepArea =
      region && (!config.subregion || region.subregions.some((item) => item.id === config.subregion));
    config = {
      ...config,
      region: region?.id ?? nextManifest.defaultRegionId,
      subregion: keepArea ? config.subregion : null,
      center: keepArea ? config.center : undefined,
      zoom: keepArea ? config.zoom : undefined,
      floor: keepArea && region.floors.some((floor) => floor.id === config.floor) ? config.floor : undefined,
      satellite: !!region?.satellite && config.satellite,
    };
  }
  // Mount offscreen at the real viewport size so a failed version change keeps the working map intact.
  const slot = document.createElement('div');
  slot.style.cssText = 'position:absolute;inset:0;visibility:hidden';
  widgetHost.append(slot);
  const nextLayers = createDemoLayers(app, resources, nextManifest, pointTypes, reportError, (active) =>
    panel?.setPreview(active),
  );
  let next: OEMWidget | undefined;
  let nextPanel: DemoConfigPanel;
  try {
    next = await createOEMWidget(slot, {
      resources,
      manifest: nextManifest,
      layersView: nextLayers?.layersView,
      ...config,
      markerTypes: Array.isArray(config.markerTypes)
        ? config.markerTypes.filter((type) => Object.hasOwn(pointTypes, type))
        : config.markerTypes,
      ...(customPointsUrl ? { customPointsUrl } : { customPoints }),
      ...creation,
      onStateChange: (state) => {
        if (next && next === widget) panel?.sync(state, creation, customPoints, customPointsUrl);
      },
      onError: reportError,
    });
    nextPanel = createDemoConfigPanel(nextManifest, pointTypes, defaultMarkerTypes, panelCallbacks, {
      selected: version.id,
      options: versions,
    });
  } catch (cause) {
    next?.destroy();
    slot.remove();
    throw cause;
  }
  layers?.destroy();
  widget?.destroy();
  panel?.destroy();
  panel?.element.remove();
  widgetHost.replaceChildren(slot);
  slot.style.visibility = '';
  manifest = nextManifest;
  selectedVersion = version;
  widget = next;
  layers = nextLayers;
  panel = nextPanel;
  app.append(panel.element);
  clickTool = createClickPointTool(widget.map, { mode: clickPointMode, style: 'framed', icon: instanceIcon });
  customPoints = widget.map.getCustomPoints();
  widget.on('custompointschange', () => {
    customPoints = widget!.map.getCustomPoints();
    customPointsUrl = undefined;
    customPointsPanel?.setPoints(customPoints);
    panel?.sync(widget!.getState(), creation, customPoints, customPointsUrl);
  });
  layers?.bind(widget);
  widget.on('regionchange', () => reportError());
  widget.on('click', handleMapClick);
  panel.sync(widget.getState(), creation, customPoints, customPointsUrl);
};

/** Serializes Demo operations so expensive layer updates cannot overlap. */
const enqueue = (task: () => Promise<void>): Promise<boolean> => {
  const result = operation.then(async () => {
    error.hidden = true;
    panel?.setBusy(true);
    customPointsPanel?.setBusy(true);
    clickPointsPanel?.setBusy(true);
    try {
      await task();
      return true;
    } catch (cause) {
      reportError(cause);
      return false;
    } finally {
      panel?.setBusy(false);
      customPointsPanel?.setBusy(false);
      clickPointsPanel?.setBusy(false);
    }
  });
  operation = result.then(() => undefined);
  return result;
};

customPointsPanel = createDemoCustomPointsPanel(defaultCustomPoints, {
  apply(points) {
    return enqueue(async () => {
      await widget?.setCustomPoints(points);
      customPointsUrl = undefined;
      customPoints = points.map((point) => ({ ...point, position: { ...point.position } }));
      customPointsPanel?.setPoints(customPoints);
      if (widget) panel?.sync(widget.getState(), creation, customPoints, customPointsUrl);
    });
  },
});
app.append(customPointsPanel.element);

clickPointsPanel = createDemoClickPointsPanel(clickPointMode, {
  setMode: applyClickPointMode,
});
app.append(clickPointsPanel.element);

function locatePoint(id: string, openIn3D: boolean) {
  enqueue(async () => {
    if (!widget) return;
    // A link may still be resolving while the user chooses a different region or view.
    const instance = widget;
    const controller = new AbortController();
    const { signal } = controller;
    for (const event of ['pointerdown', 'keydown', 'wheel', 'click']) {
      widgetHost.addEventListener(event, () => controller.abort(), { capture: true, once: true, signal });
    }
    try {
      const point = await withOEMAbort(instance.loadPoint(id), signal);
      if (!point || instance.destroyed || instance !== widget) return;
      const region = getOEMRegion(manifest, point.regionId);
      const { markerTypes, zoom } = instance.getState();
      await instance.setOptions({
        region: point.regionId,
        subregion: point.subregionId,
        floor: point.position.floorId ?? getOEMDefaultFloor(region),
        center: { x: point.position.x, z: point.position.z },
        zoom: Math.max(zoom, region.maxNativeZoom),
        markerTypes:
          markerTypes === '*' || markerTypes.includes(point.type)
            ? markerTypes
            : [...markerTypes, point.type],
      });
      if (signal.aborted || instance.destroyed || instance !== widget) return;
      const live = instance.getState();
      if (live.regionId !== point.regionId || live.subregionId !== point.subregionId) return;
      await layers?.locate(point, openIn3D);
    } catch (cause) {
      if (!signal.aborted) throw cause;
    } finally {
      controller.abort();
    }
  });
}

const panelCallbacks = {
  selectView(view: 'map' | 'satellite' | 'layers') {
    layers?.selectView(view);
  },
  update(update: OEMWidgetConfig) {
    enqueue(async () => {
      await widget?.setOptions(update);
      if (widget) panel?.sync(widget.getState(), creation, customPoints, customPointsUrl);
    });
  },
  configure(update: Partial<DemoCreationConfig>) {
    enqueue(async () => {
      await widget?.setOptions(update);
      creation = { ...creation, ...update };
      if (widget) panel?.sync(widget.getState(), creation, customPoints, customPointsUrl);
    });
  },
  selectVersion(id: string) {
    const version = versions.find((entry) => entry.id === id);
    if (!version || version.id === selectedVersion.id) return;
    enqueue(async () => {
      const config = widget ? toConfig(widget.getState()) : defaultConfig;
      try {
        await loadVersion(version, config);
      } catch (cause) {
        if (widget) panel?.sync(widget.getState(), creation, customPoints, customPointsUrl);
        throw cause;
      }
    });
  },
  reset() {
    creation = { ...defaultCreation };
    clickPointMode = 'multiple';

    clickPointsPanel?.setMode(clickPointMode);
    enqueue(async () => {
      customPoints = defaultCustomPoints.map((point) => ({ ...point, position: { ...point.position } }));
      customPointsUrl = defaultCustomPointsUrl;
      customPointsPanel?.setPoints(customPoints);
      await loadVersion(versions[0], defaultConfig);
    });
  },
};

const initialize = async () => {
  // Candidate reviews compare against the existing local channel, even for the same game build.
  const previousResources = {
    ...defaultOEMResources,
    baseUrl: resolveOEMAsset(window.location.origin, '/public'),
  };
  const [stableManifest, history, previous] = await Promise.all([
    loadOEMManifest(stableResources),
    loadHistory(),
    candidate ? loadOEMManifest(previousResources).catch(() => undefined) : undefined,
  ]);
  versions = [
    {
      id: stableManifest.releaseId,
      label: candidate
        ? stableManifest.gameVersion.replaceAll('_', '.')
        : (stableManifest.gameVersionLabel ?? stableManifest.gameVersion.replaceAll('_', '.')),
      baseUrl: stableResources.baseUrl,
      manifestPath: stableResources.manifestPath,
    },
    ...(previous && previous.releaseId !== stableManifest.releaseId
      ? [
          {
            id: previous.releaseId,
            label: previous.gameVersion.replaceAll('_', '.') + ' · Stable',
            ...previousResources,
          },
        ]
      : []),
    ...history
      .filter((entry) => entry.id !== stableManifest.releaseId && entry.id !== previous?.releaseId)
      .map((entry) => ({
        id: entry.id,
        label:
          entry.gameVersion === stableManifest.gameVersion && entry.gameBuild === stableManifest.gameBuild
            ? `${entry.gameVersion.replaceAll('_', '.')} · ${entry.generatedAt.slice(0, 10)}`
            : `${entry.gameVersion.replaceAll('_', '.')} (${entry.gameBuild})`,
        baseUrl: defaultOEMResources.baseUrl,
        manifestPath: entry.manifestPath,
      })),
  ];
  selectedVersion = versions[0];
  // A linked region or subregion needs its own view preset from the selected release.
  const defaults = urlOptions.region || urlOptions.subregion !== undefined ? defaultLayers : defaultConfig;
  await loadVersion(selectedVersion, { ...defaults, ...urlOptions }, stableManifest);
  const query = new URLSearchParams(location.search);
  const openIn3D = query.get('view') === '3d' && !!manifest.layers;
  const pointId = query.get('point');
  if (pointId && manifest.pointIndex) locatePoint(pointId, openIn3D);
  else if (openIn3D) void layers?.display();

  window.addEventListener(
    'beforeunload',
    () => {
      layers?.destroy();
      panel?.destroy();
      customPointsPanel?.destroy();
      clickPointsPanel?.destroy();
      widget?.destroy();
    },
    { once: true },
  );
};

void initialize().catch(reportError);
