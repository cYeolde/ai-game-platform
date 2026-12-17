import { z } from 'zod';
import { connectDatabase } from '../packages/platform/src/config.js';

const request = z.tuple([z.uuid(), z.uuid(), z.string().trim().min(1).max(300)])
  .safeParse(process.argv.slice(2));
if (!request.success) {
  console.error('Usage: npm run revoke-version -- GAME_ID VERSION_ID REASON');
  process.exit(1);
}
const [gameId, versionId, reason] = request.data;
const database = connectDatabase();

async function revoke() {
  const connection = await database.connect();
  try {
    await connection.query('BEGIN');
    const { rows: [game] } = await connection.query<{ published_version_id: string | null }>(
      'SELECT published_version_id FROM games WHERE id = $1 FOR UPDATE', [gameId],
    );
    if (!game) return false;
    const { rowCount } = await connection.query(`
      UPDATE game_versions SET status = 'revoked', revoked_at = clock_timestamp(), revocation_reason = $3
       WHERE game_id = $1 AND id = $2 AND status = 'ready'
    `, [gameId, versionId, reason]);
    if (rowCount !== 1) return false;
    await connection.query(`
      UPDATE games SET published_version_id = NULL, published_at = NULL,
                       publication_revision = publication_revision + 1, publication_updated_at = clock_timestamp()
       WHERE id = $1 AND published_version_id = $2
    `, [gameId, versionId]);
    await connection.query('COMMIT');
    return true;
  } finally {
    await connection.query('ROLLBACK').catch(() => undefined);
    connection.release();
  }
}

try {
  if (await revoke()) console.info('Revoked game version', { gameId, versionId });
  else {
    console.error('Game does not contain the expected ready version');
    process.exitCode = 1;
  }
} catch {
  console.error('Version revocation could not be confirmed');
  process.exitCode = 1;
} finally {
  await database.end();
}
