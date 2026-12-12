import type { OEMBehaviorCatalog } from './behavior';

/** Current static manifest schema accepted by OEM clients. */
export const OEM_SCHEMA_VERSION = 1 as const;

/**
 * A position in the published region pixel coordinate system.
 *
 * Coordinates are expressed at the region maximum native zoom and are not
 * interchangeable with geographic latitude/longitude values.
 */
export interface OEMPosition {
  space?: 'pixel';
  regionId: string;
  subregionId?: string;
  x: number;
  z: number;
  floorId?: string;
}

/** A normalized map position, equivalent to published coordinates divided by the native scale. */
export interface OEMMapPosition {
  space?: 'map';
  regionId: string;
  subregionId?: string;
  x: number;
  z: number;
  floorId?: string;
}

/** A horizontal map offset in the published region coordinate system. */
export interface OEMMapOffset {
  x: number;
  z: number;
}

/** A game-space position retained alongside its rendered map position. */
export interface OEMGamePosition {
  space?: 'game';
  x: number;
  y: number;
  z: number;
}

/** The horizontal game-space coordinates recoverable from a 2D map position. */
export interface OEMGameXZPosition {
  space?: 'game';
  x: number;
  z: number;
}

/** A pixel position relative to the map host element. */
export interface OEMScreenPosition {
  x: number;
  y: number;
}

/** A map position with a fractional zoom level. */
export interface OEMView extends OEMPosition {
  zoom: number;
}

/** An inclusive rectangular extent in region pixel coordinates. */
export type OEMPixelBounds = [[number, number], [number, number]];

/** Linear transform between Atlos map coordinates and game X/Z coordinates. */
export interface OEMGameTransform {
  scaleX: number;
  scaleZ: number;
  offsetX: number;
  offsetZ: number;
  /** Rotate game X/Z clockwise before applying scale and offset (Dijiang). */
  rotateClockwise90?: boolean;
}

/** A versioned static asset reference with integrity metadata. */
export interface OEMAsset {
  path: string;
  sha256: string;
  bytes: number;
}

/** A published floor and its tile URL template. Versions align with covered x coordinates in each row. */
export interface OEMFloor {
  id: string;
  tileTemplate: string;
  tileVersions?: Record<string, Record<string, string[]>>;
  /** Native imagery level; independent of the region coordinate basis. */
  maxNativeZoom?: number;
}
/** A selectable subregion and its localized display names. */
export interface OEMSubregion {
  id: string;
  key: string;
  bounds?: OEMPixelBounds;
  gameTransform?: OEMGameTransform;
  locales?: Record<string, { name: string; short: string }>;
}
/** A webfont that may be loaded from the static origin after authorization. */
export interface OEMFontAsset extends OEMAsset {
  family: string;
  weight: number;
  /** Variable-font range, when the source font exposes a wght axis. */
  weightRange?: [number, number];
  style: 'normal';
}
/** Complete static configuration for one top-level map region. */
export interface OEMRegion {
  id: string;
  name: string;
  locales: Record<string, string>;
  dimensions: [number, number];
  boundsOffset: OEMMapOffset;
  tileSize: number;
  minZoom: number;
  maxNativeZoom: number;
  maxZoom: number;
  initialView: OEMView;
  floors: OEMFloor[];
  subregions: OEMSubregion[];
  gameTransform?: OEMGameTransform;
  points: OEMAsset[];
  labels?: OEMAsset;
  boundaries?: OEMAsset;
  /** Official game-space level-grid boundaries converted to OEM map coordinates. */
  gameBoundaries?: OEMAsset;
  /** Optional reference wall segments grouped by subregion in Atlos tuple format. */
  walls?: OEMAsset;
  coverage: Record<string, Record<string, Record<string, number[]>>>;
  /** Optional main-floor imagery, using the same coordinates as standard tiles. */
  satellite?: OEMFloor & { coverage: OEMRegion['coverage'] };
}
/** Localized strings used by the Atlos-aligned controls. */
export interface OEMControlMessages {
  layerSelect: string;
  satellite?: string;
  layerPreview?: string;
  mainMap?: string;
  zoomIn: string;
  zoomOut: string;
  /** Localized product name used by the built-in attribution. */
  brandName: string;
  /** Localized label for the built-in terms link. */
  termsOfService: string;
}

/** The versioned static release consumed by the SDK. */
export interface OEMManifest {
  schemaVersion: typeof OEM_SCHEMA_VERSION;
  /** Path-safe Endfield game version, for example 1_5_3. */
  gameVersion: string;
  /** Source build: legacy resource build or official client build for mining snapshots. */
  gameBuild?: string;
  /** Human-readable combined game and data version. */
  gameVersionLabel?: string;
  releaseId: string;
  generatedAt: string;
  defaultRegionId: string;
  regions: OEMRegion[];
  types: OEMAsset;
  pointIndex?: OEMAsset;
  /** Optional behavior sidecars; older releases omit this field. */
  behaviors?: OEMBehaviorCatalog;
  /** Default 3D level per subregion and all loadable levels, including portal interiors. */
  layers?: {
    version: 2;
    regions: Record<string, string>;
    levels: Record<string, { subregion: string; metadata: OEMAsset; terrain: OEMAsset; landmark?: OEMAsset }>;
  };
  fonts?: OEMFontAsset[];
  fontLicense?: OEMAsset;
  fontLicenses?: OEMAsset[];
  locales: Record<string, OEMAsset>;
  controls: Record<string, OEMControlMessages>;
  fallbackLocale: string;
  source: { repository: string; commit: string; usage: string };
}
/** The static origin and release channel used by an OEM client. */
export interface OEMResources {
  baseUrl: string;
  manifestPath: string;
}
/** A normalized published point of interest. */
export interface OEMPoint {
  id: string;
  regionId: string;
  subregionId: string;
  type: string;
  tier: number;
  raw: OEMGamePosition;
  position: OEMPosition;
}
/** Static rendering metadata for one point type. */
export interface OEMPointType {
  key: string;
  noFrame?: boolean;
  icon: string;
  subIcon?: string;
  category: { main: string; sub: string };
}
/** Client-side point filtering applied to loaded region data. */
export interface OEMPointFilter {
  types?: string[];
  subregions?: string[];
  floorOnly?: boolean;
}

/** A non-interactive localized map label. */
export interface OEMLabel {
  id: string;
  type: 'site' | 'sub';
  position: OEMPosition;
  textKey: string;
}

/** One coordinate in a boundary asset; the owning region comes from its manifest reference. */
export interface OEMBoundaryPoint {
  x: number;
  z: number;
}
/** A non-interactive region boundary composed of one or more rings. */
export interface OEMBoundary {
  id: string;
  rings: OEMBoundaryPoint[][];
}
/** Published boundary file shared by OEM and game-derived boundary sources. */
export interface OEMBoundaryCollection {
  count: number;
  boundaries: OEMBoundary[];
}

/** Selects the source used for the optional boundary layer. */
export type OEMBoundarySource = 'oem' | 'game';

/** Flattened locale messages published for labels and static UI. */
export type OEMLocaleMessages = Record<string, string>;

/** Explicit published-pixel coordinate used in reusable position snapshots. */
export interface OEMPixelPosition extends OEMPosition {
  space: 'pixel';
}
/** Preferred normalized coordinate contract; legacy OEMMapPosition inputs remain accepted. */
export interface OEMNormalizedMapPosition extends OEMMapPosition {
  space: 'map';
}
/** A JSON-safe coordinate record independent of a live map or DOM event. */
export interface OEMCoordinateSnapshot {
  readonly mapPosition: Readonly<OEMNormalizedMapPosition>;
  readonly pixelPosition: Readonly<OEMPixelPosition>;
  readonly gamePosition: Readonly<OEMGameXZPosition & { space: 'game' }> | null;
  readonly context: Readonly<{
    schemaVersion: 1;
    releaseId: string;
    gameVersion: string;
    gameBuild?: string;
    gameVersionLabel?: string;
  }>;
  subregionResolution: 'provided' | 'geometry' | 'bounds' | 'unresolved';
  gameResolution: 'resolved' | 'subregion-unresolved' | 'transform-unavailable';
}
