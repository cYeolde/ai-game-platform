import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const {
  MINIO_PROVISION_RUNTIME: enabled,
  MINIO_ROOT_USER: admin,
  MINIO_ROOT_PASSWORD: adminSecret,
  S3_ENDPOINT: endpoint,
  S3_BUCKET: bucket,
} = process.env;

function mc(...args) {
  const output = execFileSync('mc', ['--json', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(output.toString());
}

function provision() {
  const identities = [
    { env: 'RUNTIME', policy: 'game-runtime-read', prefix: 'games', actions: ['s3:GetObject'], list: true },
    { env: 'UPLOAD', policy: 'game-asset-upload', prefix: 'uploads', actions: ['s3:PutObject', 's3:GetObject', 's3:DeleteObject'], list: false },
    {
      env: 'WORKER', policy: 'game-asset-read', prefix: 'uploads', actions: ['s3:GetObject'], list: true,
      versions: true,
    },
  ].map((identity) => ({
    ...identity,
    username: process.env['S3_' + identity.env + '_ACCESS_KEY_ID'],
    password: process.env['S3_' + identity.env + '_SECRET_ACCESS_KEY'],
  }));
  const usernames = [admin, ...identities.map(({ username }) => username)];
  const passwords = [adminSecret, ...identities.map(({ password }) => password)];
  if (usernames.some((value) => !value) || passwords.some((value) => !value) ||
      new Set(usernames).size !== usernames.length || new Set(passwords).size !== passwords.length) {
    throw new Error('Storage identities must have distinct credentials');
  }
  if (enabled === 'false') return;
  if (enabled !== 'true' || endpoint !== 'http://minio:9000' || !bucket ||
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error('Invalid local MinIO provisioning configuration');
  }

  mc('alias', 'set', 'local', endpoint, admin, adminSecret);
  for (const { policy, prefix, actions, list, versions, username, password } of identities) {
    const policyFile = '/tmp/' + policy + '.json';
    const statement = [{ Effect: 'Allow', Action: actions, Resource: ['arn:aws:s3:::' + bucket + '/' + prefix + '/*'] }];
    if (versions) statement.push({ Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject'], Resource: ['arn:aws:s3:::' + bucket + '/games/*'] });
    // MinIO needs ListBucket to return NoSuchKey for an absent object.
    if (list) statement.push({ Effect: 'Allow', Action: ['s3:ListBucket'], Resource: ['arn:aws:s3:::' + bucket] });
    writeFileSync(policyFile, JSON.stringify({ Version: '2012-10-17', Statement: statement }));

    mc('admin', 'policy', 'create', 'local', policy, policyFile);
    mc('admin', 'user', 'add', 'local', username, password);
    const identity = mc('admin', 'user', 'info', 'local', username);
    const policies = (identity.policyName ?? '').split(',').map(name => name.trim()).filter(Boolean);
    if (policies.some(name => name !== policy) || identity.memberOf?.length) {
      throw new Error('Storage user has unexpected MinIO policies or groups');
    }
    if (!policies.includes(policy)) mc('admin', 'policy', 'attach', 'local', policy, '--user', username);
    console.info('Provisioned policy ' + policy);
  }
}

try {
  provision();
} catch {
  console.error('Storage identity provisioning failed. Check credentials, endpoint and existing policies.');
  process.exitCode = 1;
}
