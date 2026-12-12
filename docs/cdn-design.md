# Static Resource Protocol

Languages: English · [简体中文](cdn-design.zh-CN.md) · [繁體中文（香港）](cdn-design.zh-HK.md)

The SDK loads static content from one configurable origin. The default is `https://data.opendfieldmap.org`; no DNS, storage, or Cloudflare configuration is changed by this repository.

## Resolution Model

```text
/channels/stable.json
  → /releases/{releaseId}/manifest.json
      → immutable marker and map objects
      → stable tile objects with per-tile cache versions
```

The channel is a small updateable pointer. The schema v1 release manifest selects a complete resource set. All paths inside the manifest are relative to the configured origin.

The Demo reads `/channels/history.json` for the newest generated release of each game version and hotfix pair. Data publication refreshes this index after preflight. `pnpm deploy:data -- --confirm-release <releaseId> --history-only` rebuilds the index from the published manifests.

The optional `previous` entry identifies the preceding snapshot of the current hotfix for comparison.

## Public Paths

```text
/channels/stable.json
/channels/history.json
/releases/{releaseId}/manifest.json
/marker/{gameVersion}/{releaseId}/points/{subregionId}.json
/marker/{gameVersion}/{releaseId}/locales/{locale}/places.json
/marker/{gameVersion}/{releaseId}/type.json
/marker/{gameVersion}/{releaseId}/point-index.json
/marker/{gameVersion}/{releaseId}/behavior/{subregionId}.json
/marker/assets/{sha256}/{assetPath}.webp
/map/{gameVersion}/{releaseId}/labels/{regionId}.json
/map/{gameVersion}/{releaseId}/boundaries/{regionId}.json
/map/{gameVersion}/{releaseId}/boundaries/{regionId}.game.json
/map/{gameVersion}/{releaseId}/supplements/{regionId}.json
/tiles/{gameVersion}/{gameBuild}/{regionId}/{z}/{x}/{y}.webp?v={tileHash}
/tiles/{gameVersion}/{gameBuild}/{regionId}/{z}/{x}/{y}_{floorId}.webp?v={tileHash}
/fonts/harmony/{sha256}/HMSans.woff2
/fonts/novecento/{sha256}/{filename}.woff2
```

`gameVersion` uses the path-safe form of the game version, such as `1_5_3`, and `gameBuild` is the resource build, such as `10506507-7`.
`gameBuild` records the AKEData main-resource build, and `gameVersionLabel` combines both for display, such as `1.5.3 (10506507-7)`.
`releaseId` makes the manifest, marker data, labels, and boundaries immutable.
Marker images are shared content-addressed assets under `/marker/assets/{sha256}/`; releases reference them without duplicating them.
`type.json` preserves regular marker types and exposes all source NPC and archive entries as the aggregate `npc` and `files` types respectively.
Tile object paths remain stable within a game build. The SDK adds a short
content-derived `v` value for each tile, so unchanged tiles retain their CDN
cache key across releases with the same build and only changed tiles return to origin. Builds with the same game version use separate object prefixes. Omitting
`v` addresses the latest object at that stable path. Main-floor tile names have
no floor suffix; additional floors use a lowercase suffix such as `_l1`.

Consumers should provide only `baseUrl` and `manifestPath`. They should not construct individual content paths.

OEM and game boundary files share the same readable collection shape: `{ count, boundaries }`. Each boundary has an `id` and polygon `rings` made of `{ x, z }` points. The owning `regionId` is supplied by the manifest reference and is not repeated at every point. Game level-grid cells are merged by level before publication; shared internal edges are removed while the exact grid coverage remains recoverable from the merged rings.

The optional `regions[].walls` reference contains wall segments grouped by subregion ID. Each row is `[wallId, tier, [[z1, x1], [z2, x2]]]` in normalized map coordinates, with tier `0` denoting the main floor. The segments provide static geometry for overlays.

## Hosting Contract

- Serve channel files with short-lived revalidation.
- Serve release manifests, versioned objects, and tiles requested with `v` as immutable content.
- Preserve the published `Content-Type` and object bytes.
- Allow cross-origin `GET`, `HEAD`, and `OPTIONS` requests when used by third-party sites.
- Do not replace missing tiles with opaque images; uncovered coordinates must remain transparent.

Published release directories are immutable. Tile objects are updated in place before the stable channel changes; per-tile `v` values prevent stale CDN reuse.

## R2 Release Validation

`pnpm version:game` pairs the launcher version with the latest AKEData commit whose subject is a numeric build ID such as `10506507-7`. Set `OEM_GAME_BUILD` to label a manually pinned AKEData snapshot.

Run `pnpm update:local` to export and validate data, build the demo, and prepare one deterministic R2 plan. The generated plan records channel and manifest hashes, so `pnpm deploy:data -- --confirm-release <releaseId>` refuses stale or mixed batches. `pnpm update:demo` is the only standalone demo path; it never changes the manifest or channel. After publication, the publisher runs `pnpm validate:r2`. It compares every local object with the R2 bucket by size, fetches all manifest-declared assets through the configured CDN, verifies their bytes and SHA-256 values, and checks `Content-Type`, `Cache-Control`, and representative tile headers. It does not open a browser or perform an online smoke test.

R2 credentials may be supplied through `OEM_R2_ACCESS_KEY_ID`, `OEM_R2_ACCESS_KEY_SECRET`, and `OEM_R2_ENDPOINT`; environment variables take precedence over local configuration. Keep credentials out of the repository and CI logs.

## Custom Origins

A custom origin must mirror the same channel and manifest contract:

```ts
resources: {
  baseUrl: 'https://maps.example.com',
  manifestPath: '/channels/stable.json',
}
```

The SDK rejects absolute, protocol-relative, and parent-traversal asset paths inside manifests.

## Optional behavior sidecars

Schema v1 manifests may include `behaviors: { schemaVersion: 6, encoding: 'tuple-v1', layout, files, unlockIcon? }`. `files` maps subregion IDs to the usual `{ path, sha256, bytes }` references under `/marker/{gameVersion}/{releaseId}/behavior/`. The export preserves Atlos tuples and their provenance; the complete catalog and sidecar hashes contribute to the release identity. `unlockIcon` uses the existing content-addressed shared marker assets. Older manifests may omit the catalog.

Each authored point is normalized map `[z, x]`, with no native-zoom scaling. Records are `r` (relation), `b` (butterfly path), `u` (three helper bubbles) and `t` (trajectory), with their codes and stage modes declared by `layout`. Export and runtime use the same strict decoder. A missing sidecar is an empty optional capability; an advertised but corrupt or unsupported sidecar is an error and can be retried. Adding this protocol support does not regenerate, modify or publish an existing data release.
