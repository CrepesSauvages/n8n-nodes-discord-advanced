import { createHash } from 'node:crypto';
import { UserError } from 'n8n-workflow';
import { Hub } from './Hub';

/** À augmenter si l'interface de `Hub` change : un hub déjà ouvert survit à la mise à jour du paquet. */
const FORMAT = 1;
const STORE = Symbol.for('n8n-nodes-discord-advanced.hubs');

/** n8n recharge nos modules à chaque mise à jour : une variable de module ouvrirait une seconde connexion. */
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
