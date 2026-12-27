import type { HubApi } from './gateway/hubApi';

/** Fil d'annonces, fil public, fil privé. */
export const THREAD_TYPES: readonly unknown[] = [10, 11, 12];
const MAX_CHANNELS = 5000;

async function findParent(channelId: string, api: HubApi): Promise<string | undefined> {
	const { type, parent_id: parentId } = await api.getChannel(channelId);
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
