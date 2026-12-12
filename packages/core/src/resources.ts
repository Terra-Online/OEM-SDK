import { withOEMAbort } from './abort';
import { invalid, resourceError } from './errors';

export function validateAssetPath(assetPath: unknown, path = 'resource.path'): void {
  if (typeof assetPath !== 'string' || !assetPath.trim()) invalid(path, 'Expected a relative resource path');
  // Reject literal URL whitespace/control characters before browser normalization.
  if (
    /^[a-z][a-z\d+.-]*:/i.test(assetPath) ||
    assetPath.startsWith('//') ||
    // eslint-disable-next-line no-control-regex
    /[\\\x00-\x20]/.test(assetPath)
  ) {
    invalid(path, 'Resource paths must be relative to their configured origin');
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(assetPath);
  } catch {
    return invalid(path, 'Invalid URL encoding');
  }
  if (decoded.split(/[/?#]/).includes('..') || decoded.includes('\\'))
    invalid(path, 'Resource traversal is not allowed');
}

/**
 * Resolves a manifest asset against one configured CDN origin.
 *
 * Only relative paths are accepted so a manifest cannot redirect requests to
 * an untrusted origin or a parent directory.
 */
export function resolveOEMAsset(base: string, assetPath: string): string {
  if (typeof base !== 'string') invalid('resource.path', 'Expected a relative resource path');
  validateAssetPath(assetPath);
  let origin: URL;
  try {
    origin = new URL(base);
  } catch {
    return invalid('resources.baseUrl', 'Expected an absolute HTTP(S) resource base');
  }
  if (
    !['https:', 'http:'].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash
  )
    invalid('resources.baseUrl', 'Expected an HTTP(S) resource base');
  return `${base.replace(/\/$/, '')}/${assetPath.replace(/^\//, '')}`;
}

/** Cancel both the request and body read, even with a transport that ignores the signal. */
export async function fetchResource<T>(
  url: string,
  signal: AbortSignal | undefined,
  accept: string,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  try {
    const response = await withOEMAbort(
      fetch(url, { signal, credentials: 'omit', headers: { Accept: accept } }),
      signal,
    );
    if (!response.ok)
      throw resourceError('fetch', new Error(`Static resource failed (${response.status}): ${url}`));
    return await withOEMAbort(read(response), signal);
  } catch (error) {
    signal?.throwIfAborted();
    throw resourceError('fetch', error);
  }
}
