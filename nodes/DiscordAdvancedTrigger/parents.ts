import { sleep } from 'n8n-workflow';
import { isDiscordApiError } from '../shared/errors';
import type { HubApi } from './gateway/hubApi';

/** Announcement thread, public thread, private thread. */
export const THREAD_TYPES: readonly unknown[] = [10, 11, 12];
const MAX_CHANNELS = 5000;
const RETRY_DELAY_MS = 1000;

/** A second try after a temporary failure: network (status 0) or server error. */
async function getChannel(channelId: string, api: HubApi) {
	return await api.getChannel(channelId).catch(async (error: unknown) => {
		if (!isDiscordApiError(error) || (error.status !== 0 && error.status < 500)) throw error;
		await sleep(RETRY_DELAY_MS);
		return await api.getChannel(channelId);
	});
}

async function findParent(channelId: string, api: HubApi): Promise<string | undefined> {
	const { type, parent_id: parentId } = await getChannel(channelId, api);
	// The parent of an ordinary channel is its category.
	return THREAD_TYPES.includes(type) ? (parentId ?? undefined) : undefined;
}

/** Bounded memory of the parent channel of each thread. */
export class ParentChannels {
	/** Keeps the promises: two messages received back to back share the same lookup. */
	private readonly lookups = new Map<string, Promise<string | undefined>>();

	/** Returns undefined if it is not a thread. */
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
