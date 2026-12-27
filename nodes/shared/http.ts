import {
	sleep,
	type IDataObject,
	type IHttpRequestMethods,
	type IHttpRequestOptions,
	type IN8nHttpFullResponse,
} from 'n8n-workflow';
import { API_BASE, USER_AGENT } from './constants';
import { codeSuffix, DiscordApiError, errorFromResponse } from './errors';

export interface DiscordRequest {
	method: IHttpRequestMethods;
	path: string;
	body?: IDataObject;
	qs?: IDataObject;
}

export type Send = (options: IHttpRequestOptions) => Promise<IN8nHttpFullResponse>;

const TIMEOUT_MS = 30_000;
const MAX_WAIT_S = 60;
const MAX_RATE_LIMITED = 3;

/** Vérifie un ID, qui peut venir d'une expression et avoir n'importe quel type. */
export function idText(value: unknown): string {
	// Au-delà de 2^53, le nombre est arrondi : il désignerait autre chose.
	if (typeof value === 'number' && !Number.isSafeInteger(value)) {
		throw new DiscordApiError('Invalid ID: pass it as text, not as a number', 0);
	}
	const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
	// Ces valeurs survivent à l'encodage et changent la route (DELETE d'un salon au lieu d'un message).
	if (text === '' || text === '.' || text === '..') {
		throw new DiscordApiError('Invalid ID: it cannot be empty, "." or ".."', 0);
	}
	return text;
}

/** Construit un chemin en encodant chaque valeur. */
export function route(parts: TemplateStringsArray, ...values: unknown[]): string {
	return values.reduce<string>(
		(path, value, index) => path + encodeURIComponent(idText(value)) + parts[index + 1],
		parts[0],
	);
}

/** Seul le code système est repris : le reste de l'erreur brute contient le token. */
function networkError(error: unknown): DiscordApiError {
	// n8n emballe l'erreur dans un NodeApiError : le code passe alors dans httpCode (ou cause.code).
	const raw = error as { code?: unknown; httpCode?: unknown; cause?: { code?: unknown } } | null;
	const code = [raw?.code, raw?.httpCode, raw?.cause?.code].find(
		(value) => typeof value === 'string' && /^[A-Z][A-Z0-9_]+$/.test(value),
	);
	const known = code ? ` (${code})` : '';
	return new DiscordApiError(`Discord request failed before a response was received${known}`, 0);
}

export async function sendDiscordRequest<T>(
	send: Send,
	request: DiscordRequest,
	options: { headers?: IDataObject; deadlineAt?: number } = {},
): Promise<T> {
	const { headers, deadlineAt = Infinity } = options;
	let rateLimited = 0;
	let networkRetried = false;

	for (;;) {
		const remaining = deadlineAt - Date.now();
		if (remaining <= 0) {
			throw new DiscordApiError('No time left to send the request to Discord', 0);
		}

		let response: IN8nHttpFullResponse;
		try {
			response = await send({
				method: request.method,
				url: API_BASE + request.path,
				body: request.body,
				qs: request.qs,
				headers: { 'User-Agent': USER_AGENT, ...headers },
				json: true,
				returnFullResponse: true,
				ignoreHttpStatusErrors: true,
				timeout: Math.min(TIMEOUT_MS, remaining),
			});
		} catch (error) {
			// Sans échéance, pas de nouvel essai : un POST pourrait être doublé.
			if (deadlineAt === Infinity || networkRetried) throw networkError(error);
			networkRetried = true;
			continue;
		}

		const status = response.statusCode;
		if (status === 204) return { success: true } as T;
		if (status < 300) return response.body as T;

		const body = (
			typeof response.body === 'object' && response.body ? response.body : {}
		) as IDataObject;
		if (status !== 429) throw errorFromResponse(status, body);

		const seconds = Number(body.retry_after ?? response.headers['retry-after'] ?? 1) || 1;
		rateLimited++;
		if (
			rateLimited >= MAX_RATE_LIMITED ||
			seconds > MAX_WAIT_S ||
			seconds * 1000 >= deadlineAt - Date.now()
		) {
			const code = typeof body.code === 'number' ? body.code : undefined;
			throw new DiscordApiError(
				`Discord rate limit: retry after ${Math.ceil(seconds)} seconds${codeSuffix(code)}`,
				status,
				code,
			);
		}
		await sleep(seconds * 1000);
	}
}
