import type { IDataObject } from 'n8n-workflow';

/** Ne porte jamais l'erreur d'origine : elle contient le token. */
export class DiscordApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code?: number,
	) {
		super(message);
		this.name = 'DiscordApiError';
	}
}

/** Par le nom : après une mise à jour du paquet, l'erreur peut venir d'un module rechargé. */
export function isDiscordApiError(error: unknown): error is DiscordApiError {
	return error instanceof Error && error.name === 'DiscordApiError';
}

const TRANSLATIONS: Record<number, string> = {
	10008: 'Message not found',
	10062: 'Discord no longer knows this interaction: it was not acknowledged within 3 seconds',
	50001: 'The bot cannot access this channel or server',
	50013: 'The bot lacks the permission required for this action',
	50027: 'This interaction has expired (15 minutes). Use Message > Send instead',
	50083: 'This thread is archived. Also set Archived to false in the same update',
	160004: 'This message already has a thread',
};

/** Aplatit l'arbre `errors` de Discord en « champ.sous_champ: message ». */
function formErrors(node: unknown, path: string[] = []): string[] {
	if (typeof node !== 'object' || node === null) return [];
	return Object.entries(node).flatMap(([key, value]) =>
		key === '_errors' && Array.isArray(value)
			? value.map((e: IDataObject) => `${path.join('.') || 'body'}: ${String(e.message)}`)
			: formErrors(value, [...path, key]),
	);
}

/** Le code 0 est l'erreur générique de Discord : il n'apprend rien. */
export const codeSuffix = (code?: number) => (code ? ` (Discord code ${code})` : '');

export function errorFromResponse(status: number, body: IDataObject): DiscordApiError {
	const code = typeof body.code === 'number' ? body.code : undefined;
	const text =
		(code && TRANSLATIONS[code]) ||
		(status === 401 && 'Discord rejected the bot token. Check the credential') ||
		(typeof body.message === 'string' && body.message) ||
		`Discord request failed with HTTP status ${status}`;
	const details = formErrors(body.errors).join('; ');
	return new DiscordApiError(
		`${text}${details && ` - ${details}`}${codeSuffix(code)}`,
		status,
		code,
	);
}
