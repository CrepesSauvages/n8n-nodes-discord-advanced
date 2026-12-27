import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { sendDiscordRequest, type DiscordRequest } from './http';

export async function discordApi<T>(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	request: DiscordRequest,
): Promise<T> {
	// Outside the transport: a credential error would otherwise be mistaken for a network failure.
	await this.getCredentials('discordBotApi');
	return await sendDiscordRequest<T>(
		async (options) =>
			await this.helpers.httpRequestWithAuthentication.call(this, 'discordBotApi', options),
		request,
	);
}

/** Interaction responses: the token is in the URL, the bot token is not sent. */
export async function webhookApi<T>(this: IExecuteFunctions, request: DiscordRequest): Promise<T> {
	return await sendDiscordRequest<T>(
		async (options) => await this.helpers.httpRequest(options),
		request,
	);
}
