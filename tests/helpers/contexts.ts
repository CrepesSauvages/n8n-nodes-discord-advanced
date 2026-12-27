import type { IDataObject, IHttpRequestOptions, IN8nHttpFullResponse } from 'n8n-workflow';
import type { HubApi } from '../../nodes/DiscordAdvancedTrigger/gateway/hubApi';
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
