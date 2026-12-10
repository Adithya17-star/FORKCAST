import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkpointFingerprint, ComponentCheckpointStore } from '../backend/component-checkpoints.js';

test('checkpoint validation, checksums, ownership and cancelled writes are enforced on the local sidecar', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-checkpoints-'));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  const store = await new ComponentCheckpointStore(directory).init();
  const first = checkpointFingerprint('first');
  const second = checkpointFingerprint('second');
  const key = checkpointFingerprint('compatible input');
  const value = { outcome: 'Orders need more review.' };
  await store.save(first, 'first-decision', key, value, () => true);
  await store.save(second, 'second-decision', key, value, () => false);
  const reopened = await new ComponentCheckpointStore(directory).init();
  assert.equal(reopened.read(second, key, () => []).status, 'miss');
  assert.equal(reopened.read(first, key, () => ['new validator rejects this']).status, 'invalidated');
  assert.equal(reopened.read(first, checkpointFingerprint('different input'), () => []).status, 'invalidated');
  const hit = reopened.read(first, key, () => []);
  hit.output.outcome = 'Modified by caller';
  assert.deepEqual(reopened.read(first, key, () => []).output, value);

  await reopened.save(second, 'second-decision', key, value, () => true);
  await reopened.discardDecision('first-decision');
  assert.equal(reopened.read(first, key, () => []).status, 'miss');
  assert.equal(reopened.read(second, key, () => []).status, 'hit');
  const edited = JSON.parse(await fs.readFile(reopened.file, 'utf8'));
  edited.entries[0].output.outcome = 'Corrupt component contents.';
  await fs.writeFile(reopened.file, JSON.stringify(edited));
  const damaged = await new ComponentCheckpointStore(directory).init();
  assert.equal(damaged.read(second, key, () => []).status, 'miss');
});
