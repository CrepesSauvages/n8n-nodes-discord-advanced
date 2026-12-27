import { NodeApiError, type IExecuteFunctions, type INode, type JsonObject } from 'n8n-workflow';
import { USER_AGENT } from '../../nodes/shared/constants';
import { DiscordApiError } from '../../nodes/shared/errors';
import { route, sendDiscordRequest } from '../../nodes/shared/http';
import { discordApi, webhookApi } from '../../nodes/shared/nodeApi';
import { fakeSend } from '../helpers/contexts';

afterEach(() => {
	vi.useRealTimers();
});

const get = { method: 'GET', path: '/x' } as const;

const failure = async (statusCode: number, body?: unknown) =>
	sendDiscordRequest<never>(fakeSend({ statusCode, body }), get).catch((e) => e);

describe('sendDiscordRequest', () => {
	it('devrait envoyer le User-Agent et ne jamais laisser le client HTTP lever une erreur brute', async () => {
		const send = fakeSend({ statusCode: 200, body: { id: '1' } });
		await sendDiscordRequest(send, { method: 'GET', path: '/channels/1' });
		expect(send.calls[0]).toMatchObject({
			url: 'https://discord.com/api/v10/channels/1',
			headers: { 'User-Agent': USER_AGENT },
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			timeout: 30_000,
		});
	});

	it('devrait rendre { success: true } pour un 204', async () => {
		await expect(sendDiscordRequest(fakeSend({ statusCode: 204, body: '' }), get)).resolves.toEqual(
			{
				success: true,
			},
		);
	});

	it('devrait attendre retry_after puis réussir', async () => {
		vi.useFakeTimers();
		const send = fakeSend(
			{ statusCode: 429, body: { retry_after: 2 } },
			{ statusCode: 200, body: 'ok' },
		);
		const result = sendDiscordRequest(send, get);
		await vi.advanceTimersByTimeAsync(1999);
		expect(send.calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		await expect(result).resolves.toBe('ok');
	});

	it("devrait lire l'en-tête retry-after quand le corps n'est pas du JSON", async () => {
		vi.useFakeTimers();
		const send = fakeSend(
			{ statusCode: 429, body: '<html></html>', headers: { 'retry-after': '3' } },
			{ statusCode: 200, body: 'ok' },
		);
		const result = sendDiscordRequest(send, get);
		await vi.advanceTimersByTimeAsync(2999);
		expect(send.calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		await expect(result).resolves.toBe('ok');
	});

	it.each([
		['3 réponses 429 de suite', [429, 429, 429], 1, 3],
		['une attente de plus de 60 s', [429], 61, 1],
		['un 403', [403], 0, 1],
		['un 401', [401], 0, 1],
	])('devrait abandonner après %s', async (_titre, statuts, retryAfter, appels) => {
		vi.useFakeTimers();
		const send = fakeSend(
			...statuts.map((statusCode) => ({ statusCode, body: { retry_after: retryAfter } })),
		);
		const rejection = expect(sendDiscordRequest(send, get)).rejects.toBeInstanceOf(DiscordApiError);
		await vi.advanceTimersByTimeAsync(60_000);
		await rejection;
		expect(send.calls).toHaveLength(appels);
	});

	it('devrait donner le délai demandé quand il dépasse 60 s', async () => {
		const error = await failure(429, { retry_after: 61 });
		expect(error.message).toContain('61 seconds');
	});

	it.each([
		[50013, 'The bot lacks the permission required for this action'],
		[50001, 'The bot cannot access this channel or server'],
		[160004, 'This message already has a thread'],
		[50083, 'This thread is archived. Also set Archived to false in the same update'],
		[10008, 'Message not found'],
		[50027, 'This interaction has expired (15 minutes). Use Message > Send instead'],
		[10062, 'Discord no longer knows this interaction: it was not acknowledged within 3 seconds'],
	])('devrait traduire le code %i', async (code, texte) => {
		const error = await failure(400, { code, message: 'brut' });
		expect(error.message).toContain(texte);
		expect(error.message).toContain(`(Discord code ${code})`);
		expect(error).toMatchObject({ status: 400, code });
	});

	it('devrait reprendre le message de Discord pour un code sans traduction', async () => {
		const error = await failure(400, { code: 30003, message: 'Maximum pins reached' });
		expect(error.message).toBe('Maximum pins reached (Discord code 30003)');
	});

	it('devrait donner le statut HTTP quand la réponse n’a pas de corps JSON', async () => {
		const error = await failure(502, '<html></html>');
		expect(error.message).toContain('502');
		expect(error).toMatchObject({ status: 502, code: undefined });
	});

	it('devrait dire quoi corriger quand le token est refusé, sans afficher le code 0', async () => {
		const error = await failure(401, { code: 0, message: '401: Unauthorized' });
		expect(error.message).toBe('Discord rejected the bot token. Check the credential');
		expect(error).toMatchObject({ status: 401, code: 0 });
	});

	it('devrait garder la traduction d’un code Discord connu sur un 401', async () => {
		const error = await failure(401, { code: 50027, message: 'Invalid Webhook Token' });
		expect(error.message).toContain('This interaction has expired');
	});

	it('devrait garder et afficher le code Discord d’un 429', async () => {
		const error = await failure(429, { code: 20028, retry_after: 90 });
		expect(error).toMatchObject({ status: 429, code: 20028 });
		expect(error.message).toBe('Discord rate limit: retry after 90 seconds (Discord code 20028)');
	});

	it.each([undefined, 0])('ne devrait afficher aucun code sur un 429 de code %o', async (code) => {
		const error = await failure(429, { code, retry_after: 90 });
		expect(error.message).toBe('Discord rate limit: retry after 90 seconds');
	});

	it('devrait détailler un formulaire invalide', async () => {
		const detail = { _errors: [{ message: 'Must be between 1 and 100 in length.' }] };
		const error = await failure(400, {
			code: 50035,
			message: 'Invalid Form Body',
			errors: { name: detail, embeds: { '0': { title: detail } } },
		});
		expect(error.message).toContain('name: Must be between 1 and 100 in length.');
		expect(error.message).toContain('embeds.0.title: Must be between 1 and 100 in length.');
	});

	it('ne devrait pas réessayer une erreur réseau sans échéance, ni recopier son message', async () => {
		const brute = Object.assign(new Error('POST /webhooks/1/TOKEN'), { code: 'ECONNRESET' });
		const send = fakeSend(brute);
		const error = await sendDiscordRequest<never>(send, get).catch((e) => e);
		expect(error).toBeInstanceOf(DiscordApiError);
		expect(error).toMatchObject({ status: 0, code: undefined });
		expect(error.message).toContain('ECONNRESET');
		expect(error.message).not.toContain('TOKEN');
		expect(send.calls).toHaveLength(1);
	});

	it('devrait respecter une échéance, avec un seul nouvel essai réseau', async () => {
		vi.useFakeTimers();
		const deadlineAt = Date.now() + 2500;
		const network = fakeSend(new Error('a'), new Error('b'), { statusCode: 200 });
		await expect(sendDiscordRequest(network, get, { deadlineAt })).rejects.toBeInstanceOf(
			DiscordApiError,
		);
		expect(network.calls).toHaveLength(2);
		expect(network.calls[0].timeout).toBeLessThanOrEqual(2500);

		// Aucune horloge avancée : le rejet doit être immédiat.
		const limited = fakeSend({ statusCode: 429, body: { retry_after: 5 } });
		await expect(sendDiscordRequest(limited, get, { deadlineAt })).rejects.toBeInstanceOf(
			DiscordApiError,
		);
		expect(limited.calls).toHaveLength(1);

		const late = fakeSend();
		await expect(sendDiscordRequest(late, get, { deadlineAt: Date.now() })).rejects.toBeInstanceOf(
			DiscordApiError,
		);
		expect(late.calls).toHaveLength(0);
	});
});

describe('route', () => {
	it("devrait encoder les valeurs d'une route", () => {
		expect(route`/a/${'x/y'}/b/${'👷'}/@me`).toBe('/a/x%2Fy/b/%F0%9F%91%B7/@me');
	});

	it.each([
		['vide', ''],
		['faite d’espaces', '  '],
		['« . »', '.'],
		['« .. »', '..'],
		['liste vide', []],
		['liste « .. »', ['..']],
		['undefined', undefined],
		['null', null],
		['objet', {}],
	])('devrait refuser une valeur qui n’est pas un ID exploitable : %s', (_titre, value) => {
		expect(() => route`/channels/1/messages/${value}`).toThrow(DiscordApiError);
	});

	it('devrait accepter un nombre sûr et refuser un nombre arrondi', () => {
		expect(route`/channels/${42}`).toBe('/channels/42');
		expect(() => route`/channels/${Number('1234567890123456789')}`).toThrow(
			'Invalid ID: pass it as text, not as a number',
		);
	});
});

describe('discordApi et webhookApi', () => {
	const context = () => {
		const helpers = {
			httpRequestWithAuthentication: vi.fn(async () => ({ statusCode: 200, body: 'bot' })),
			httpRequest: vi.fn(async () => ({ statusCode: 200, body: 'webhook' })),
		};
		const getCredentials = vi.fn(async () => ({}));
		return {
			helpers,
			getCredentials,
			self: { helpers, getCredentials } as unknown as IExecuteFunctions,
		};
	};

	it('devrait authentifier discordApi avec le credential du bot', async () => {
		const { helpers, self } = context();
		await expect(discordApi.call(self, get)).resolves.toBe('bot');
		expect(helpers.httpRequestWithAuthentication).toHaveBeenCalledWith(
			'discordBotApi',
			expect.objectContaining({ url: 'https://discord.com/api/v10/x' }),
		);
		expect(helpers.httpRequest).not.toHaveBeenCalled();
	});

	it('ne devrait envoyer aucun token de bot avec webhookApi', async () => {
		const { helpers, self } = context();
		await expect(webhookApi.call(self, get)).resolves.toBe('webhook');
		expect(helpers.httpRequestWithAuthentication).not.toHaveBeenCalled();
		expect(helpers.httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({ headers: { 'User-Agent': USER_AGENT } }),
		);
	});

	it("devrait garder l'erreur de n8n sur le credential, sans rien envoyer", async () => {
		const { helpers, getCredentials, self } = context();
		getCredentials.mockRejectedValue(new Error('Credentials could not be decrypted.'));
		await expect(discordApi.call(self, get)).rejects.toThrow('Credentials could not be decrypted.');
		expect(helpers.httpRequestWithAuthentication).not.toHaveBeenCalled();
	});

	it('devrait donner le code système emballé par n8n, sans rien recopier d’autre', async () => {
		const { helpers, self } = context();
		const raw = Object.assign(new Error('socket hang up Bot SECRET'), {
			code: 'ECONNRESET',
			config: { headers: { Authorization: 'Bot SECRET' } },
		});
		helpers.httpRequestWithAuthentication.mockRejectedValue(
			new NodeApiError({ name: 'Discord' } as INode, raw as unknown as JsonObject),
		);
		const error = (await discordApi.call(self, get).catch((e) => e)) as Error;
		expect(error).toBeInstanceOf(DiscordApiError);
		expect(error.message).toContain('(ECONNRESET)');
		expect(JSON.stringify(error, Object.getOwnPropertyNames(error)) + error.stack).not.toContain(
			'SECRET',
		);
		expect(error.cause).toBeUndefined();
	});
});
