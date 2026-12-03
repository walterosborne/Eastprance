import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

let claims;
await mock.module('../requestIdentity.js', { namedExports: { resolveRequestIdentity: async () => claims } });
const { readCurrentUser } = await import('../currentUserRepository.js');
const { readDashboardPresetsOverview, saveDashboardPreset } = await import('../dashboardPresetsRepository.js');

test('Graph employeeId owns presets, independently of network login and name', async () => {
  claims = { source: 'entra-graph', employeeId: '001234', onPremisesSamAccountName: 'login1',
    displayName: 'Test User', email: 'test@example.org' };
  const user = await readCurrentUser({});
  assert.equal(user.my_id, '001234');
  assert.equal(user.network_id, 'login1');
  assert.equal(user.name, 'Test User');
  assert.equal(user.email, claims.email);
  claims = { ...claims, employeeId: '' };
  const missing = await readCurrentUser({});
  assert.equal(missing.name, 'Test User');
  assert.equal((await readDashboardPresetsOverview(missing)).storageAvailable, false);
  await assert.rejects(saveDashboardPreset(missing, 1, 'example', {}), /employeeId/);
});
