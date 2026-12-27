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
	it('should send the User-Agent and never let the HTTP client throw a raw error', async () => {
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

	it('should return { success: true } for a 204', async () => {
		await expect(sendDiscordRequest(fakeSend({ statusCode: 204, body: '' }), get)).resolves.toEqual(
			{
				success: true,
			},
		);
	});

	it('should wait for retry_after then succeed', async () => {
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

	it('should read the retry-after header when the body is not JSON', async () => {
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
		['three 429 responses in a row', [429, 429, 429], 1, 3],
		['a wait of more than 60 s', [429], 61, 1],
		['a 403', [403], 0, 1],
		['a 401', [401], 0, 1],
	])('should give up after %s', async (_title, statuses, retryAfter, expectedCalls) => {
		vi.useFakeTimers();
		const send = fakeSend(
			...statuses.map((statusCode) => ({ statusCode, body: { retry_after: retryAfter } })),
		);
		const rejection = expect(sendDiscordRequest(send, get)).rejects.toBeInstanceOf(DiscordApiError);
		await vi.advanceTimersByTimeAsync(60_000);
		await rejection;
		expect(send.calls).toHaveLength(expectedCalls);
	});

	it('should give the requested delay when it exceeds 60 s', async () => {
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
	])('should translate code %i', async (code, text) => {
		const error = await failure(400, { code, message: 'raw' });
		expect(error.message).toContain(text);
		expect(error.message).toContain(`(Discord code ${code})`);
		expect(error).toMatchObject({ status: 400, code });
	});

	it('should reuse the Discord message for a code without a translation', async () => {
		const error = await failure(400, { code: 30003, message: 'Maximum pins reached' });
		expect(error.message).toBe('Maximum pins reached (Discord code 30003)');
	});

	it('should give the HTTP status when the response has no JSON body', async () => {
		const error = await failure(502, '<html></html>');
		expect(error.message).toContain('502');
		expect(error).toMatchObject({ status: 502, code: undefined });
	});

	it('should say what to fix when the token is rejected, without showing code 0', async () => {
		const error = await failure(401, { code: 0, message: '401: Unauthorized' });
		expect(error.message).toBe('Discord rejected the bot token. Check the credential');
		expect(error).toMatchObject({ status: 401, code: 0 });
	});

	it('should keep the translation of a known Discord code on a 401', async () => {
		const error = await failure(401, { code: 50027, message: 'Invalid Webhook Token' });
		expect(error.message).toContain('This interaction has expired');
	});

	it('should keep and show the Discord code of a 429', async () => {
		const error = await failure(429, { code: 20028, retry_after: 90 });
		expect(error).toMatchObject({ status: 429, code: 20028 });
		expect(error.message).toBe('Discord rate limit: retry after 90 seconds (Discord code 20028)');
	});

	it.each([undefined, 0])('should show no code on a 429 with code %o', async (code) => {
		const error = await failure(429, { code, retry_after: 90 });
		expect(error.message).toBe('Discord rate limit: retry after 90 seconds');
	});

	it('should give the details of an invalid form', async () => {
		const detail = { _errors: [{ message: 'Must be between 1 and 100 in length.' }] };
		const error = await failure(400, {
			code: 50035,
			message: 'Invalid Form Body',
			errors: { name: detail, embeds: { '0': { title: detail } } },
		});
		expect(error.message).toContain('name: Must be between 1 and 100 in length.');
		expect(error.message).toContain('embeds.0.title: Must be between 1 and 100 in length.');
	});

	it('should not retry a network error without a deadline, nor copy its message', async () => {
		const rawError = Object.assign(new Error('POST /webhooks/1/TOKEN'), { code: 'ECONNRESET' });
		const send = fakeSend(rawError);
		const error = await sendDiscordRequest<never>(send, get).catch((e) => e);
		expect(error).toBeInstanceOf(DiscordApiError);
		expect(error).toMatchObject({ status: 0, code: undefined });
		expect(error.message).toContain('ECONNRESET');
		expect(error.message).not.toContain('TOKEN');
		expect(send.calls).toHaveLength(1);
	});

	it('should respect a deadline, with a single network retry', async () => {
		vi.useFakeTimers();
		const deadlineAt = Date.now() + 2500;
		const network = fakeSend(new Error('a'), new Error('b'), { statusCode: 200 });
		await expect(sendDiscordRequest(network, get, { deadlineAt })).rejects.toBeInstanceOf(
			DiscordApiError,
		);
		expect(network.calls).toHaveLength(2);
		expect(network.calls[0].timeout).toBeLessThanOrEqual(2500);

		// No clock is advanced: the rejection must be immediate.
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
	it('should encode the values of a route', () => {
		expect(route`/a/${'x/y'}/b/${'👷'}/@me`).toBe('/a/x%2Fy/b/%F0%9F%91%B7/@me');
	});

	it.each([
		['empty', ''],
		['made of whitespace', '  '],
		['"."', '.'],
		['".."', '..'],
		['empty list', []],
		['list [".."]', ['..']],
		['undefined', undefined],
		['null', null],
		['object', {}],
	])('should reject a value that is not a usable ID: %s', (_title, value) => {
		expect(() => route`/channels/1/messages/${value}`).toThrow(DiscordApiError);
	});

	it('should accept a safe number and reject a rounded one', () => {
		expect(route`/channels/${42}`).toBe('/channels/42');
		expect(() => route`/channels/${Number('1234567890123456789')}`).toThrow(
			'Invalid ID: pass it as text, not as a number',
		);
	});
});

describe('discordApi and webhookApi', () => {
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

	it('should authenticate discordApi with the bot credential', async () => {
		const { helpers, self } = context();
		await expect(discordApi.call(self, get)).resolves.toBe('bot');
		expect(helpers.httpRequestWithAuthentication).toHaveBeenCalledWith(
			'discordBotApi',
			expect.objectContaining({ url: 'https://discord.com/api/v10/x' }),
		);
		expect(helpers.httpRequest).not.toHaveBeenCalled();
	});

	it('should send no bot token with webhookApi', async () => {
		const { helpers, self } = context();
		await expect(webhookApi.call(self, get)).resolves.toBe('webhook');
		expect(helpers.httpRequestWithAuthentication).not.toHaveBeenCalled();
		expect(helpers.httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({ headers: { 'User-Agent': USER_AGENT } }),
		);
	});

	it('should keep the n8n error on the credential, without sending anything', async () => {
		const { helpers, getCredentials, self } = context();
		getCredentials.mockRejectedValue(new Error('Credentials could not be decrypted.'));
		await expect(discordApi.call(self, get)).rejects.toThrow('Credentials could not be decrypted.');
		expect(helpers.httpRequestWithAuthentication).not.toHaveBeenCalled();
	});

	it('should give the system code wrapped by n8n, without copying anything else', async () => {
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
