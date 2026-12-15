import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, userDataDir } from './helpers.ts';

test('A database that cannot be opened is named in the banner, not an endless "Reconnecting"', async () => {
  const data = userDataDir();
  writeFileSync(join(data, 'ade.db'), 'this is not SQLite '.repeat(100));
  const { app, page } = await launch(data);
  const alert = page.getByRole('alert').filter({ hasText: 'The host process cannot start.' });
  // The first report arrives with the first restart (the window may load after the first failure).
  await expect(alert).toContainText(`ADE could not open its database ${join(data, 'ade.db')}: file is not a database. ADE keeps trying.`, { timeout: 30_000 });
  await app.close();
});
