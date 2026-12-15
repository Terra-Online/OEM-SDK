import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { historyEntry, releaseHistory } from './release-history.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const wrangler = require.resolve('wrangler');
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const refreshPlan = args.includes('--refresh-plan');
const historyOnly = args.includes('--history-only');
const confirmationIndex = args.indexOf('--confirm-release');
const confirmedRelease = confirmationIndex >= 0 ? args[confirmationIndex + 1] : undefined;
const localBuildConfig = JSON.parse(await fs.readFile(path.join(root, 'config/config.r2.json'), 'utf8'))?.web
  ?.build;
const localR2Config = localBuildConfig?.r2;
if (!localR2Config?.bucket) throw new Error('R2 bucket is missing from config/config.r2.json');
const accessKeyId = process.env.OEM_R2_ACCESS_KEY_ID ?? localR2Config.accessKeyId;
const accessKeySecret = process.env.OEM_R2_ACCESS_KEY_SECRET ?? localR2Config.accessKeySecret;
const endpointValue = process.env.OEM_R2_ENDPOINT ?? localR2Config.endpoint;

const runCommand = (command, commandArgs, capture = false, env = process.env) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: root,
      env,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let stdout = '';
    let stderr = '';
    if (capture) {
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
    }
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else
        reject(new Error(`${path.basename(command)} exited with code ${code}${stderr ? `\n${stderr}` : ''}`));
    });
  });
const runWrangler = (wranglerArgs, capture = false) =>
  runCommand(process.execPath, [wrangler, ...wranglerArgs], capture);

await runWrangler(['r2', 'bucket', 'info', localR2Config.bucket], true);
if (refreshPlan) await runCommand(process.execPath, [path.join(root, 'scripts/prepare-r2-upload.mjs')]);
const plan = JSON.parse(await fs.readFile(path.join(root, 'artifacts/r2/plan.json'), 'utf8'));

const channelBytes = await fs.readFile(path.join(root, 'public/channels/stable.json'));
const channel = JSON.parse(channelBytes.toString());
const manifestPath = channel.manifest?.path?.replace(/^\//, '');
if (!manifestPath) throw new Error('Stable channel manifest path is missing');
const manifestBytes = await fs.readFile(path.join(root, 'public', manifestPath));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
if (plan.channelSha256 !== digest(channelBytes) || plan.manifestSha256 !== digest(manifestBytes)) {
  throw new Error('Prepared release plan is stale; run pnpm update:local before publishing');
}

if (!apply) {
  console.log(`Prepared ${plan.objects} objects (${plan.bytes} bytes) for ${plan.domain}.`);
  console.log(`Publish with: pnpm deploy:data -- --confirm-release ${plan.releaseId}`);
  process.exit(0);
}
if (confirmedRelease !== plan.releaseId) {
  throw new Error(`Refusing to publish: pass --confirm-release ${plan.releaseId}`);
}

let endpoint;
try {
  endpoint = new URL(endpointValue);
} catch {
  throw new Error('Invalid R2 S3 endpoint in R2 configuration');
}
if (
  endpoint.protocol !== 'https:' ||
  !endpoint.hostname.endsWith('.r2.cloudflarestorage.com') ||
  localR2Config.bucket !== plan.bucket ||
  !accessKeyId ||
  !accessKeySecret
) {
  throw new Error('R2 S3 credentials are missing or do not match the prepared bucket');
}
const remoteName = 'oempubsdk';
const remoteRoot = `${remoteName}:${plan.bucket}`;
const rcloneEnv = {
  ...process.env,
  [`RCLONE_CONFIG_${remoteName.toUpperCase()}_TYPE`]: 's3',
  [`RCLONE_CONFIG_${remoteName.toUpperCase()}_PROVIDER`]: 'Cloudflare',
  [`RCLONE_CONFIG_${remoteName.toUpperCase()}_ACCESS_KEY_ID`]: accessKeyId,
  [`RCLONE_CONFIG_${remoteName.toUpperCase()}_SECRET_ACCESS_KEY`]: accessKeySecret,
  [`RCLONE_CONFIG_${remoteName.toUpperCase()}_ENDPOINT`]: endpointValue,
  [`RCLONE_CONFIG_${remoteName.toUpperCase()}_REGION`]: localR2Config.region || 'auto',
};
const runRclone = (rcloneArgs, capture = false) => runCommand('rclone', rcloneArgs, capture, rcloneEnv);
const revalidateCacheControl = 'Cache-Control: public, no-cache, must-revalidate';
const historyPath = 'channels/history.json';

async function verifyPublishedChannel() {
  const remoteChannel = await runRclone(
    ['cat', `${remoteRoot}/channels/stable.json`, '--s3-no-check-bucket'],
    true,
  );
  if (digest(remoteChannel.stdout) !== digest(channelBytes))
    throw new Error('Published stable channel differs from the prepared release');
}

async function updateHistory(rebuild = false) {
  const origin = `https://${plan.domain}`;
  let entries;
  if (!rebuild) {
    const response = await fetch(`${origin}/${historyPath}`, { signal: AbortSignal.timeout(15000) });
    if (response.ok) {
      const previous = await response.json();
      if (previous.schemaVersion !== 1 || !Array.isArray(previous.versions))
        throw new Error('Invalid published release history');
      entries = previous.previous ? [...previous.versions, previous.previous] : previous.versions;
    } else if (response.status !== 404) {
      throw new Error(`Could not read published release history (${response.status})`);
    }
  }
  if (!entries) {
    const listing = await runRclone(
      ['lsf', `${remoteRoot}/releases`, '--dirs-only', '--s3-no-check-bucket'],
      true,
    );
    const ids = listing.stdout
      .split(/\r?\n/)
      .filter((directory) => /^atlos-[a-f0-9]{7}\/$/.test(directory))
      .map((directory) => directory.slice(0, -1));
    const archived = await Promise.all(
      ids.map(async (id) => {
        const response = await fetch(`${origin}/releases/${id}/manifest.json`, {
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error(`Could not read archived release ${id} (${response.status})`);
        return historyEntry(await response.json(), id);
      }),
    );
    entries = archived.filter(Boolean);
  }
  const active = historyEntry(JSON.parse(manifestBytes), plan.releaseId);
  if (!active) throw new Error('The prepared release has no hotfix build');
  const history = releaseHistory(entries, active);
  const bytes = `${JSON.stringify(history)}\n`;
  const filename = 'artifacts/r2/history.json';
  await fs.writeFile(path.join(root, filename), bytes);
  await runRclone([
    'copyto',
    filename,
    `${remoteRoot}/${historyPath}`,
    '--s3-no-check-bucket',
    '--header-upload',
    revalidateCacheControl,
  ]);
  const verified = await runRclone(['cat', `${remoteRoot}/${historyPath}`, '--s3-no-check-bucket'], true);
  if (verified.stdout !== bytes)
    throw new Error('Published release history differs from the generated index');
  console.log(`Published history for ${history.versions.length} hotfixes to ${origin}/${historyPath}`);
}

if (historyOnly) {
  await verifyPublishedChannel();
  await updateHistory(true);
  process.exit(0);
}

const commonRcloneArgs = [
  '--s3-no-check-bucket',
  '--header-upload',
  'Cache-Control: public, max-age=31536000, immutable',
  '--transfers',
  String(plan.concurrency),
  '--checkers',
  '32',
  '--fast-list',
  '--stats',
  '10s',
  '--stats-one-line',
];
if (plan.groups.some((group) => group.name === 'blobs')) {
  // Compare R2 ETags before skipping existing keys. Never overwrite a prefix collision.
  await runRclone([
    'copy',
    'public/tiles/blobs',
    `${remoteRoot}/tiles/blobs`,
    '--immutable',
    '--checksum',
    '--header-upload',
    'Content-Type: image/webp',
    ...commonRcloneArgs,
  ]);
}
await runRclone([
  'copy',
  'public',
  remoteRoot,
  '--exclude',
  'channels/stable.json',
  '--exclude',
  '/tiles/blobs/**',
  '--ignore-times',
  ...commonRcloneArgs,
]);
await runRclone(['copy', 'public/fonts', `${remoteRoot}/fonts`, '--ignore-times', ...commonRcloneArgs]);

await runWrangler(['r2', 'bucket', 'cors', 'set', plan.bucket, '--file', localR2Config.corsFile, '--force']);
const domains = await runWrangler(['r2', 'bucket', 'domain', 'list', plan.bucket], true);
if (!domains.stdout.includes(`domain:            ${plan.domain}`)) {
  await runWrangler([
    'r2',
    'bucket',
    'domain',
    'add',
    plan.bucket,
    '--domain',
    plan.domain,
    '--zone-id',
    plan.zoneId,
    '--min-tls',
    localR2Config.minimumTlsVersion ?? '1.2',
    '--force',
  ]);
}

await runCommand(process.execPath, [path.join(root, 'scripts/validate-r2.mjs'), '--preflight']);
await updateHistory();
await runRclone([
  'copyto',
  'public/channels/stable.json',
  `${remoteRoot}/channels/stable.json`,
  '--s3-no-check-bucket',
  '--header-upload',
  revalidateCacheControl,
]);

await verifyPublishedChannel();
await runCommand(process.execPath, [path.join(root, 'scripts/validate-r2.mjs')]);
console.log(`Published ${plan.releaseId} to https://${plan.domain}/channels/stable.json`);
