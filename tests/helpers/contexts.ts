import type { IDataObject, IHttpRequestOptions, IN8nHttpFullResponse } from 'n8n-workflow';
import type { HubApi } from '../../nodes/DiscordAdvancedTrigger/gateway/hubApi';
import type { TriggerSettings } from '../../nodes/DiscordAdvancedTrigger/settings';
import type { Send } from '../../nodes/shared/http';

export function fakeHubApi(overrides: Partial<HubApi> = {}): HubApi {
	return {
		getGatewayBot: async () => ({
			url: 'wss://gateway.discord.gg',
			session_start_limit: { remaining: 1000, reset_after: 0 },
		}),
		getApplicationFlags: async () => 0,
		getChannel: async (channelId) => ({ id: channelId, type: 0, parent_id: null }),
		...overrides,
	};
}

/** Les réglages d'un node neuf. */
export function triggerSettings(overrides: Partial<TriggerSettings> = {}): TriggerSettings {
	return {
		event: 'messageCreated',
		guildId: '',
		channelIds: [],
		includeThreads: true,
		ignoreBots: true,
		includeSystem: false,
		readContent: true,
		emoji: '',
		...overrides,
	};
}

export const message = {
	id: 'm',
	type: 0,
	guild_id: 'g',
	channel_id: 'c',
	content: '!idée test',
	author: { id: 'u' },
};
export const reaction = {
	user_id: 'u',
	guild_id: 'g',
	channel_id: 'c',
	message_id: 'm',
	member: { user: { id: 'u' } },
	emoji: { id: null, name: '👍' },
};
export const thread = { id: 't', type: 11, guild_id: 'g', parent_id: 'c', newly_created: true };
export const without = (data: IDataObject, field: string): IDataObject => ({
	...data,
	[field]: undefined,
});

type FakeResponse = { statusCode: number; body?: unknown; headers?: IDataObject } | Error;

/** Rend les réponses dans l'ordre ; une `Error` est levée telle quelle. */
export function fakeSend(...responses: FakeResponse[]): Send & { calls: IHttpRequestOptions[] } {
	const calls: IHttpRequestOptions[] = [];
	const send = async (options: IHttpRequestOptions) => {
		calls.push(options);
		const response = responses.shift();
		if (!response) throw new Error('fakeSend : plus de réponse prévue');
		if (response instanceof Error) throw response;
		return { headers: {}, ...response } as IN8nHttpFullResponse;
	};
	return Object.assign(send, { calls });
}
