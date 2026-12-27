import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { sendDiscordRequest, type DiscordRequest } from './http';

export async function discordApi<T>(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	request: DiscordRequest,
): Promise<T> {
	// Hors du transport : une erreur de credential serait sinon prise pour une panne réseau.
	await this.getCredentials('discordBotApi');
	return await sendDiscordRequest<T>(
		async (options) =>
			await this.helpers.httpRequestWithAuthentication.call(this, 'discordBotApi', options),
		request,
	);
}

/** Réponses aux interactions : le token est dans l'URL, celui du bot n'est pas envoyé. */
export async function webhookApi<T>(this: IExecuteFunctions, request: DiscordRequest): Promise<T> {
	return await sendDiscordRequest<T>(
		async (options) => await this.helpers.httpRequest(options),
		request,
	);
}
