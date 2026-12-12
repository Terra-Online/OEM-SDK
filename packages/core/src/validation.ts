import { invalid } from './errors';
import { validateAssetPath } from './resources';
import { OEM_SCHEMA_VERSION } from './types';
import { decodeOEMBehaviors } from './behavior';
import type { OEMManifest } from './types';

type RecordValue = Record<string, unknown>;
export const isObject = (value: unknown): value is RecordValue =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const isPair = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const isTransform = (value: unknown): boolean =>
  value === undefined ||
  (isObject(value) &&
    ['scaleX', 'scaleZ', 'offsetX', 'offsetZ'].every((key) => Number.isFinite(value[key])) &&
    value.scaleX !== 0 &&
    value.scaleZ !== 0 &&
    (value.rotateClockwise90 === undefined || typeof value.rotateClockwise90 === 'boolean'));

/** Constant-time compatibility check used by trusted resource loading. */
export function checkOEMManifestVersion(value: unknown): OEMManifest {
  if (!isObject(value) || value.schemaVersion !== OEM_SCHEMA_VERSION)
    invalid('manifest.schemaVersion', 'Unsupported or invalid OEM manifest');
  return value as unknown as OEMManifest;
}

export function validateLayerCatalog(
  value: unknown,
  subregions?: ReadonlySet<string>,
): asserts value is NonNullable<OEMManifest['layers']> {
  if (
    !isObject(value) ||
    value.version !== 2 ||
    !isObject(value.regions) ||
    !Object.keys(value.regions).length ||
    !isObject(value.levels)
  )
    invalid('manifest.layers', 'Missing or unsupported layer catalog');
  const { regions, levels } = value;
  for (const [id, level] of Object.entries(regions)) {
    if (
      !id ||
      (subregions && !subregions.has(id)) ||
      !isText(level) ||
      !Object.hasOwn(levels, level) ||
      !isObject(levels[level]) ||
      levels[level].subregion !== id
    )
      invalid(`manifest.layers.regions.${id}`, 'Invalid default level for subregion');
  }
  for (const [level, entry] of Object.entries(levels)) {
    const path = `manifest.layers.levels.${level}`;
    if (!level || !isObject(entry) || !isText(entry.subregion) || !Object.hasOwn(regions, entry.subregion))
      invalid(path, 'Expected a level in a published layer subregion');
    for (const key of ['metadata', 'terrain', 'landmark']) {
      const asset = entry[key];
      if (key === 'landmark' && asset === undefined) continue;
      if (!isObject(asset) || !isText(asset.sha256))
        invalid(`${path}.${key}`, 'Expected a layer asset reference');
      validateAssetPath(asset.path, `${path}.${key}.path`);
      if (typeof asset.bytes !== 'number' || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0)
        invalid(`${path}.${key}.bytes`, 'Invalid layer asset size');
    }
  }
}

/**
 * Opt-in diagnostics for host-supplied data, never called during initialization.
 * Check only the invariants consumed by the renderer. Unknown fields and
 * publication metadata are deliberately left to the export validator.
 */
export function validateOEMManifest(value: unknown): OEMManifest {
  if (!isObject(value) || value.schemaVersion !== OEM_SCHEMA_VERSION)
    invalid('manifest.schemaVersion', 'Unsupported or invalid OEM manifest');
  if (!isText(value.releaseId) || !isText(value.gameVersion)) invalid('manifest', 'Missing release identity');
  if (
    value.gameBuild !== undefined &&
    (typeof value.gameBuild !== 'string' || !/^\d+-\d+$/.test(value.gameBuild))
  )
    invalid('manifest.gameBuild', 'Invalid AKEData build');
  if (
    value.gameVersionLabel !== undefined &&
    (typeof value.gameVersionLabel !== 'string' ||
      value.gameVersionLabel !== `${String(value.gameVersion).replaceAll('_', '.')} (${value.gameBuild})`)
  ) {
    invalid('manifest.gameVersionLabel', 'Combined game and data version does not match');
  }
  if (!Array.isArray(value.regions) || !value.regions.length) invalid('manifest.regions', 'Expected regions');
  const ids = new Set<string>();
  const allSubregions = new Set<string>();
  for (const [index, region] of value.regions.entries()) {
    const path = `manifest.regions[${index}]`;
    if (!isObject(region) || !isText(region.id)) invalid(path, 'Expected a region with an ID');
    if (ids.has(region.id)) invalid(`${path}.id`, 'Duplicate region');
    ids.add(region.id);
    if (!isPair(region.dimensions) || region.dimensions.some((n) => n <= 0))
      invalid(`${path}.dimensions`, 'Expected two positive dimensions');
    if (
      !isObject(region.boundsOffset) ||
      !Number.isFinite(region.boundsOffset.x) ||
      !Number.isFinite(region.boundsOffset.z)
    )
      invalid(`${path}.boundsOffset`, 'Expected finite x/z offsets');
    if (!Number.isFinite(region.tileSize) || (region.tileSize as number) <= 0)
      invalid(`${path}.tileSize`, 'Expected a positive tile size');
    const { minZoom, maxZoom, maxNativeZoom } = region;
    if (
      ![minZoom, maxZoom, maxNativeZoom].every(Number.isFinite) ||
      (minZoom as number) > (maxZoom as number) ||
      (maxNativeZoom as number) > (maxZoom as number) ||
      !Number.isFinite(2 ** (maxNativeZoom as number)) ||
      2 ** (maxNativeZoom as number) === 0
    )
      invalid(path, 'Invalid zoom range');
    if (
      !isObject(region.initialView) ||
      region.initialView.regionId !== region.id ||
      !['x', 'z', 'zoom'].every((key) => Number.isFinite((region.initialView as RecordValue)[key]))
    )
      invalid(`${path}.initialView`, 'Expected a finite view in this region');
    if (!Array.isArray(region.floors) || !region.floors.some((f) => isObject(f) && f.id === 'M'))
      invalid(`${path}.floors`, 'Main floor M is required');
    const floors = new Set<string>();
    for (const [i, floor] of region.floors.entries()) {
      if (!isObject(floor) || !isText(floor.id) || !isText(floor.tileTemplate))
        invalid(`${path}.floors[${i}]`, 'Expected floor ID and tile template');
      if (floors.has(floor.id)) invalid(`${path}.floors[${i}].id`, 'Duplicate floor');
      if (
        floor.maxNativeZoom !== undefined &&
        (!Number.isInteger(floor.maxNativeZoom) || (floor.maxNativeZoom as number) < 0)
      )
        invalid(`${path}.floors[${i}].maxNativeZoom`, 'Expected a native tile zoom');
      floors.add(floor.id);
    }
    if (region.satellite !== undefined) {
      const satellite = region.satellite;
      if (
        !isObject(satellite) ||
        satellite.id !== 'M' ||
        !isText(satellite.tileTemplate) ||
        !isObject(satellite.coverage) ||
        (satellite.maxNativeZoom !== undefined &&
          (!Number.isInteger(satellite.maxNativeZoom) || (satellite.maxNativeZoom as number) < 0))
      )
        invalid(`${path}.satellite`, 'Expected main-floor satellite imagery');
    }
    if (!Array.isArray(region.subregions)) invalid(`${path}.subregions`, 'Expected subregions');
    const subregions = new Set<string>();
    for (const [i, subregion] of region.subregions.entries()) {
      const subpath = `${path}.subregions[${i}]`;
      if (!isObject(subregion) || !isText(subregion.id) || !isText(subregion.key))
        invalid(subpath, 'Expected subregion ID and key');
      if (subregions.has(subregion.id)) invalid(`${subpath}.id`, 'Duplicate subregion');
      subregions.add(subregion.id);
      allSubregions.add(subregion.id);
      if (
        subregion.bounds !== undefined &&
        (!Array.isArray(subregion.bounds) || subregion.bounds.length !== 2 || !subregion.bounds.every(isPair))
      )
        invalid(`${subpath}.bounds`, 'Expected two finite corners');
      if (!isTransform(subregion.gameTransform))
        invalid(`${subpath}.gameTransform`, 'Invalid coordinate transform');
    }
    if (!isTransform(region.gameTransform)) invalid(`${path}.gameTransform`, 'Invalid coordinate transform');
    if (!Array.isArray(region.points)) invalid(`${path}.points`, 'Expected point resource references');
    if (region.walls !== undefined && (!isObject(region.walls) || !isText(region.walls.path)))
      invalid(`${path}.walls`, 'Expected a wall resource reference');
    if (!isObject(region.coverage)) invalid(`${path}.coverage`, 'Expected coverage lookup');
    if (!isObject(region.locales)) invalid(`${path}.locales`, 'Expected region names');
  }
  if (!ids.has(String(value.defaultRegionId))) invalid('manifest.defaultRegionId', 'Unknown OEM region');
  if (value.layers !== undefined) validateLayerCatalog(value.layers, allSubregions);
  if (value.behaviors !== undefined) {
    decodeOEMBehaviors([], value.behaviors);
    const catalog = value.behaviors;
    if (!isObject(catalog) || !isObject(catalog.files))
      invalid('manifest.behaviors.files', 'Expected behavior sidecar references');
    for (const [id, ref] of Object.entries(catalog.files)) {
      if (!allSubregions.has(id) || !isObject(ref) || !isText(ref.path))
        invalid(`manifest.behaviors.files.${id}`, 'Unknown subregion or invalid behavior resource');
    }
    if (catalog.unlockIcon !== undefined && !isText(catalog.unlockIcon))
      invalid('manifest.behaviors.unlockIcon', 'Expected an unlock icon resource path');
  }
  if (!isObject(value.types) || !isText(value.types.path))
    invalid('manifest.types', 'Missing point type resource');
  if (!isObject(value.locales)) invalid('manifest.locales', 'Expected locale resources');
  if (
    !isText(value.fallbackLocale) ||
    !isObject(value.controls) ||
    !Object.hasOwn(value.controls, value.fallbackLocale)
  )
    invalid('manifest.controls', 'Fallback control messages are unavailable');
  const controls = value.controls[value.fallbackLocale];
  if (
    !isObject(controls) ||
    !['layerSelect', 'zoomIn', 'zoomOut', 'brandName', 'termsOfService'].every((key) => isText(controls[key]))
  )
    invalid('manifest.controls', 'Fallback control messages are unavailable');
  if (value.fonts !== undefined && !Array.isArray(value.fonts))
    invalid('manifest.fonts', 'Expected font resources');
  return value as unknown as OEMManifest;
}
