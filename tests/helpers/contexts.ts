import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
	ITriggerFunctions,
} from 'n8n-workflow';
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

/** The settings of a new node. */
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
	content: '!idea test',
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

/** Returns the responses in order; an `Error` is thrown as is. */
export function fakeSend(...responses: FakeResponse[]): Send & { calls: IHttpRequestOptions[] } {
	const calls: IHttpRequestOptions[] = [];
	const send = async (options: IHttpRequestOptions) => {
		calls.push(options);
		const response = responses.shift();
		if (!response) throw new Error('fakeSend: no response left');
		if (response instanceof Error) throw response;
		return { headers: {}, ...response } as IN8nHttpFullResponse;
	};
	return Object.assign(send, { calls });
}

const ok = (body: unknown) => ({ statusCode: 200, body, headers: {} }) as IN8nHttpFullResponse;

/** Discord as seen by the trigger: any requested channel is a thread of channel `222`. */
async function discordApiStub({ url }: IHttpRequestOptions) {
	if (url.endsWith('/applications/@me')) return ok({ flags: 1 << 19 });
	if (url.endsWith('/gateway/bot')) {
		const session_start_limit = { remaining: 1000, reset_after: 0 };
		return ok({ url: 'wss://gateway.discord.gg', session_start_limit });
	}
	return ok({ id: url.split('/').pop(), type: 11, parent_id: '222' });
}

interface FakeTrigger {
	params?: Record<string, unknown>;
	token?: string;
	mode?: 'trigger' | 'manual';
	workflowId?: string;
}

export function fakeTrigger(options: FakeTrigger = {}) {
	const { token = 'T0KEN', mode = 'trigger', workflowId = 'wf1' } = options;
	// The server is required: "All Servers" unless stated otherwise.
	const params: Record<string, unknown> = { guildId: 'all', ...options.params };
	const fake = {
		/** Like n8n: throws without value or fallback; an expression may give `undefined`. */
		getNodeParameter: (name: string, fallback?: unknown) => {
			if (name in params) return params[name];
			if (fallback === undefined) throw new Error(`Could not get parameter "${name}"`);
			return fallback;
		},
		getCredentials: async () => ({ botToken: token }),
		getMode: () => mode,
		getWorkflow: () => ({ id: workflowId }),
		getNode: () => ({ id: 'node1', name: 'Discord Advanced Trigger' }),
		logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
		emit: vi.fn(),
		emitError: vi.fn(),
		helpers: { httpRequest: vi.fn(discordApiStub) },
	};
	return Object.assign(fake, { context: fake as unknown as ITriggerFunctions });
}

export function fakeLoadOptions(guildId: unknown, body: unknown) {
	const request = vi.fn<
		(credential: string, options: IHttpRequestOptions) => Promise<IN8nHttpFullResponse>
	>(async () => ok(body));
	const context = {
		getCurrentNodeParameter: () => guildId,
		getCredentials: async () => ({ botToken: 'T0KEN' }),
		helpers: { httpRequestWithAuthentication: request },
	} as unknown as ILoadOptionsFunctions;
	return { context, request };
}

export const channel = (value: unknown) => ({ __rl: true, mode: 'id', value });

interface FakeExecute {
	/** The parameters of each item. */
	items: Array<Record<string, unknown>>;
	responses?: FakeResponse[];
	continueOnFail?: boolean;
}

export function fakeExecute({ items, responses = [], continueOnFail = false }: FakeExecute) {
	const send = fakeSend(...responses);
	const context = {
		/**
		 * Like n8n: throws without value or fallback, unwraps a resourceLocator only with
		 * `extractValue`.
		 */
		getNodeParameter: (
			name: string,
			i: number,
			fallback?: unknown,
			options?: { extractValue?: boolean },
		) => {
			const params = items[i];
			if (!(name in params)) {
				if (fallback === undefined) throw new Error(`Could not get parameter "${name}"`);
				return fallback;
			}
			const value = params[name] as { __rl?: boolean; value?: unknown } | null | undefined;
			return value?.__rl && options?.extractValue ? value.value : value;
		},
		getInputData: () => items.map(() => ({ json: {} })),
		getCredentials: async () => ({ botToken: 'T0KEN' }),
		getNode: () => ({ id: 'node1', name: 'Discord Advanced' }),
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: async (_credential: string, options: IHttpRequestOptions) =>
				await send(options),
		},
	} as unknown as IExecuteFunctions;
	return { context, calls: send.calls };
}
