import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { atomicRename } from './store.js';

const fileVersion = 1;
// Advance when component validation or the shared provider prompt contract changes.
const validatorVersion = 1;
const limit = 128;
const outputBytes = 32 * 1024;
const fileBytes = 5 * 1024 * 1024;
const fingerprint = /^[a-f0-9]{64}$/;

export function checkpointFingerprint(parts) {
  return createHash('sha256').update(JSON.stringify([validatorVersion, parts])).digest('hex');
}

export class ComponentCheckpointStore {
  constructor(directory) {
    this.file = path.join(directory, 'component-checkpoints.json');
    this.entries = new Map();
    this.queue = Promise.resolve();
  }

  async init() {
    try {
      if ((await fs.stat(this.file)).size > fileBytes) return this;
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (saved.version !== fileVersion || !Array.isArray(saved.entries) || saved.entries.length > limit) return this;
      for (const { slot, owner, key, output, checksum } of saved.entries) {
        if (fingerprint.test(slot) && fingerprint.test(owner) && fingerprint.test(key) && output && checksum === checkpointFingerprint(output)) {
          this.entries.set(slot, { slot, owner, key, output, checksum });
        }
      }
    } catch {
      // Missing, unreadable and malformed checkpoints are expendable.
      this.entries.clear();
    }
    return this;
  }

  read(slot, key, validate) {
    const entry = this.entries.get(slot);
    if (!entry) return { status: 'miss' };
    const output = structuredClone(entry.output);
    try {
      if (entry.key === key && !validate(output).length) return { status: 'hit', output };
    } catch { /* Treat an incompatible payload as expendable. */ }
    return { status: 'invalidated' };
  }

  save(slot, decisionId, key, output, active) {
    if (Buffer.byteLength(JSON.stringify(output)) > outputBytes) return;
    return this.update((next) => {
      const entry = { slot, owner: checkpointFingerprint(decisionId), key, output: structuredClone(output), checksum: checkpointFingerprint(output) };
      next.delete(slot);
      next.set(slot, entry);
      if (next.size > limit) next.delete(next.keys().next().value);
      return true;
    }, active);
  }

  discard(slots) {
    return this.update((next) => slots.map((slot) => next.delete(slot)).some(Boolean));
  }

  discardDecision(decisionId) {
    const owner = checkpointFingerprint(decisionId);
    return this.update((next) => {
      const slots = [...next.values()].filter((entry) => entry.owner === owner).map((entry) => entry.slot);
      return slots.map((slot) => next.delete(slot)).some(Boolean);
    });
  }

  update(change, active = () => true) {
    const write = async () => {
      if (!active()) return;
      const next = new Map(this.entries);
      if (!change(next)) return;
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      try {
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        await fs.writeFile(temporary, JSON.stringify({ version: fileVersion, entries: [...next.values()] }), { mode: 0o600, flag: 'wx' });
        if (!active()) return;
        await atomicRename(temporary, this.file);
        if (active()) this.entries = next;
      } catch {
        // Inference proceeds even if the cache could not be persisted.
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
    };
    this.queue = this.queue.then(write, write);
    return this.queue;
  }
}
