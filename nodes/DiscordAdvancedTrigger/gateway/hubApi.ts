import { route, sendDiscordRequest, type Send } from '../../shared/http';

export interface GatewayBotInfo {
	url: string;
	session_start_limit: { remaining: number; reset_after: number };
}

export interface HubApi {
	getGatewayBot(): Promise<GatewayBotInfo>;
	getApplicationFlags(): Promise<number>;
	getChannel(channelId: string): Promise<{ id: string; type: number; parent_id?: string | null }>;
}

export function createHubApi(send: Send, token: string): HubApi {
	const get = async <T>(path: string) =>
		await sendDiscordRequest<T>(
			send,
			{ method: 'GET', path },
			{ headers: { Authorization: `Bot ${token}` } },
		);

	return {
		getGatewayBot: async () => await get<GatewayBotInfo>('/gateway/bot'),
		getApplicationFlags: async () =>
			(await get<{ flags?: number }>('/applications/@me')).flags ?? 0,
		getChannel: async (channelId) => await get(route`/channels/${channelId}`),
	};
}
