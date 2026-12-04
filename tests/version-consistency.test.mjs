import assert from 'node:assert/strict'
import test from 'node:test'
import { checkVersionConsistency } from '../scripts/check-version-consistency.mjs'

test('all public version metadata stays aligned', async () => {
  const result = await checkVersionConsistency()
  assert.equal(result.version, '0.3.4')
  assert.ok(Object.values(result.versions).every(version => version === result.version))
})
