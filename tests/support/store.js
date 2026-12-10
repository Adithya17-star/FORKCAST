import { defaultStoreSettings } from '../../backend/config.js';
import { JsonStore } from '../../backend/store.js';

export function testStore(directory) {
  return new JsonStore(directory, { settings: defaultStoreSettings, timeoutOverrideMs: null });
}
