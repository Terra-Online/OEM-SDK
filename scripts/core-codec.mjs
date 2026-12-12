import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// Export and diagnostics use the runtime codecs without requiring a package build.
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../packages/core/src/', import.meta.url)),
    contents: `
      export { decodeOEMBehaviors, findOEMBehaviors, gameToOEMPosition, mapToGameXZPosition } from './index';
      export { validateLayerCatalog } from './validation';
      export { layerRegionKey, parseLayerJson, prepareLayerGeometry, validateLayerMetadata } from './layers';
    `,
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});
export const {
  decodeOEMBehaviors,
  findOEMBehaviors,
  gameToOEMPosition,
  mapToGameXZPosition,
  validateLayerCatalog,
  layerRegionKey,
  parseLayerJson,
  prepareLayerGeometry,
  validateLayerMetadata,
} = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
);
