import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const {
  MINIO_PROVISION_RUNTIME: enabled,
  MINIO_ROOT_USER: admin,
  MINIO_ROOT_PASSWORD: adminSecret,
  S3_ENDPOINT: endpoint,
  S3_BUCKET: bucket,
  S3_RUNTIME_ACCESS_KEY_ID: username,
  S3_RUNTIME_SECRET_ACCESS_KEY: password,
} = process.env;

function mc(...args) {
  const output = execFileSync('mc', ['--json', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(output.toString());
}

function provision() {
  if (!admin || !adminSecret || !username || !password || username === admin || password === adminSecret) {
    throw new Error('Runtime and initializer must have distinct storage credentials');
  }
  if (enabled === 'false') return;
  if (enabled !== 'true' || endpoint !== 'http://minio:9000' || !bucket ||
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error('Invalid local MinIO provisioning configuration');
  }

  const policy = 'game-runtime-read';
  mc('alias', 'set', 'local', endpoint, admin, adminSecret);
  const policyFile = '/tmp/runtime-policy.json';
  writeFileSync(policyFile, JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      { Effect: 'Allow', Action: ['s3:GetObject'], Resource: [`arn:aws:s3:::${bucket}/games/*`] },
      // MinIO returns an explicit NoSuchKey only to identities with ListBucket.
      { Effect: 'Allow', Action: ['s3:ListBucket'], Resource: [`arn:aws:s3:::${bucket}`] },
    ],
  }));
  mc('admin', 'policy', 'create', 'local', policy, policyFile);
  mc('admin', 'user', 'add', 'local', username, password);
  const identity = mc('admin', 'user', 'info', 'local', username);
  const policies = (identity.policyName ?? '').split(',').map(name => name.trim()).filter(Boolean);
  if (policies.some(name => name !== policy) || identity.memberOf?.length) {
    throw new Error('Runtime user has unexpected MinIO policies or groups');
  }
  if (!policies.includes(policy)) mc('admin', 'policy', 'attach', 'local', policy, '--user', username);
  console.info('Provisioned MinIO Runtime read policy');
}

try {
  provision();
} catch {
  console.error('Runtime storage identity provisioning failed. Check credentials, endpoint and existing policies.');
  process.exitCode = 1;
}
