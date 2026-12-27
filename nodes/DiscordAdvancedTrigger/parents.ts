import { sleep } from 'n8n-workflow';
import { isDiscordApiError } from '../shared/errors';
import type { HubApi } from './gateway/hubApi';

/** Fil d'annonces, fil public, fil privé. */
export const THREAD_TYPES: readonly unknown[] = [10, 11, 12];
const MAX_CHANNELS = 5000;
const RETRY_DELAY_MS = 1000;

/** Un second essai après une panne passagère : réseau (statut 0) ou erreur du serveur. */
async function getChannel(channelId: string, api: HubApi) {
	return await api.getChannel(channelId).catch(async (error: unknown) => {
		if (!isDiscordApiError(error) || (error.status !== 0 && error.status < 500)) throw error;
		await sleep(RETRY_DELAY_MS);
		return await api.getChannel(channelId);
	});
}

async function findParent(channelId: string, api: HubApi): Promise<string | undefined> {
	const { type, parent_id: parentId } = await getChannel(channelId, api);
	// Le parent d'un salon ordinaire est sa catégorie.
	return THREAD_TYPES.includes(type) ? (parentId ?? undefined) : undefined;
}

/** Mémoire bornée du salon parent de chaque fil. */
export class ParentChannels {
	/** Garde les promesses : deux messages reçus à la suite partagent la même recherche. */
	private readonly lookups = new Map<string, Promise<string | undefined>>();

	/** Rend undefined si ce n'est pas un fil. */
	async parentOf(channelId: string, api: HubApi): Promise<string | undefined> {
		let lookup = this.lookups.get(channelId);
		if (!lookup) {
			lookup = findParent(channelId, api);
			this.lookups.set(channelId, lookup);
			lookup.catch(() => this.lookups.delete(channelId));
			const [oldest] = this.lookups.keys();
			if (this.lookups.size > MAX_CHANNELS) this.lookups.delete(oldest);
		}
		return await lookup;
	}
}
