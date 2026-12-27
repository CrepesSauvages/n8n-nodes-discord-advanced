import { createHash } from 'node:crypto';
import { UserError } from 'n8n-workflow';
import { Hub } from './Hub';

/** Bump if the `Hub` interface changes: an already open hub survives the package update. */
const FORMAT = 1;
const STORE = Symbol.for('n8n-nodes-discord-advanced.hubs');

/** n8n reloads our modules on every update: a module variable would open a second connection. */
const globals = globalThis as { [STORE]?: { format: number; hubs: Map<string, Hub> } };

export function getHub(token: string): Hub {
	const { format, hubs } = (globals[STORE] ??= { format: FORMAT, hubs: new Map() });
	if (format !== FORMAT) {
		throw new UserError('Restart n8n to finish updating n8n-nodes-discord-advanced');
	}
	const key = createHash('sha256').update(token).digest('hex');
	const existing = hubs.get(key);
	if (existing) return existing;
	const hub = new Hub(token, () => hubs.delete(key));
	hubs.set(key, hub);
	return hub;
}
