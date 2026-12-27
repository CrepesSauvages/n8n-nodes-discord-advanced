import { isDiscordApiError } from '../../shared/errors';
import { route, sendDiscordRequest, type Send } from '../../shared/http';

/** Discord réinitialise le token quand le quota d'IDENTIFY est épuisé. */
const QUOTA_RESERVE = 50;

export interface GatewayBotInfo {
	url: string;
	session_start_limit: { remaining: number; reset_after: number };
}

export interface HubApi {
	getGatewayBot(): Promise<GatewayBotInfo>;
	getApplicationFlags(): Promise<number>;
	getChannel(channelId: string): Promise<{ id: string; type: number; parent_id?: string | null }>;
}

/** Rend la raison d'attendre s'il reste trop peu de connexions pour en ouvrir une. */
export function lowQuotaReason({ session_start_limit: limit }: GatewayBotInfo): string | undefined {
	if (limit.remaining > QUOTA_RESERVE) return undefined;
	const resetAt = new Date(Date.now() + limit.reset_after).toISOString();
	return `Only ${limit.remaining} Discord connections left for this bot: waiting until ${resetAt} so that Discord does not reset its token`;
}

/** Le message d'une autre erreur pourrait contenir le token. */
export function safeReason(error: unknown): string {
	return isDiscordApiError(error) ? error.message : 'Unexpected error while connecting to Discord';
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
