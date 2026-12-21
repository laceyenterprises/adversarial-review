import os from 'node:os';
import { openFinalizationQueueStore } from './queue-fixture-store.mjs';
import { createQueueOwner } from '../../src/finalization/executor-lease-store.mjs';
os.loadavg = () => [0, 0, 0];
const data = JSON.parse(process.argv[2]);
const store = openFinalizationQueueStore({ rootDir: data.root });
const owner = createQueueOwner({ store, now: () => data.now });
process.once('message', () => process.exit(0));
await owner.issue({ fence: data.fence, entryId: data.entryId ?? 'q-101', operationId: data.operationId ?? 'crash-push',
  kind: data.kind ?? 'push', deferInvocation: data.deferInvocation, invoke: async () => {
    process.send('intent-durable');
    await new Promise(() => {});
  },
});
