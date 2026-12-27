import { createHubApi } from '../../../nodes/DiscordAdvancedTrigger/gateway/hubApi';
import { fakeSend } from '../../helpers/contexts';

describe('createHubApi', () => {
	it('devrait construire l’en-tête « Bot <token> » et appeler les bonnes routes', async () => {
		const gateway = { url: 'wss://g', session_start_limit: { remaining: 1, reset_after: 0 } };
		const channel = { id: '5', type: 11, parent_id: '4' };
		const send = fakeSend(
			{ statusCode: 200, body: gateway },
			{ statusCode: 200, body: { flags: 262144 } },
			{ statusCode: 200, body: channel },
		);
		const api = createHubApi(send, 'SECRET');

		await expect(api.getGatewayBot()).resolves.toEqual(gateway);
		await expect(api.getApplicationFlags()).resolves.toBe(262144);
		await expect(api.getChannel('5')).resolves.toEqual(channel);
		expect(send.calls.map((call) => call.url)).toEqual([
			'https://discord.com/api/v10/gateway/bot',
			'https://discord.com/api/v10/applications/@me',
			'https://discord.com/api/v10/channels/5',
		]);
		for (const call of send.calls) {
			expect(call.headers).toMatchObject({ Authorization: 'Bot SECRET' });
		}
	});

	it("ne devrait jamais laisser fuir l'en-tête d'une erreur réseau", async () => {
		const brute = Object.assign(new Error('socket hang up'), {
			config: { headers: { Authorization: 'Bot SECRET' } },
		});
		const error = await createHubApi(fakeSend(brute), 'SECRET')
			.getApplicationFlags()
			.catch((e) => e);
		expect(JSON.stringify(error, Object.getOwnPropertyNames(error)) + error.stack).not.toContain(
			'SECRET',
		);
		expect(error.cause).toBeUndefined();
	});
});
