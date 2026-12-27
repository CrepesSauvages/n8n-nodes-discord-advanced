import { NodeOperationError } from 'n8n-workflow';
import { DiscordAdvanced } from '../../nodes/DiscordAdvanced/DiscordAdvanced.node';
import { channel, fakeExecute } from '../helpers/contexts';

const node = new DiscordAdvanced();

const send = (content: string) => ({
	resource: 'message',
	operation: 'send',
	channelId: channel('c'),
	content,
});
const ok = { statusCode: 200, body: { id: '9' } };
const forbidden = { statusCode: 403, body: { code: 50013, message: 'Missing Permissions' } };

describe('DiscordAdvanced', () => {
	it('devrait continuer après un item en échec avec « Continue On Fail »', async () => {
		const { context } = fakeExecute({
			items: [send('a'), send('b')],
			responses: [forbidden, ok],
			continueOnFail: true,
		});
		expect(await node.execute.call(context)).toEqual([
			[
				{
					json: {
						error: 'The bot lacks the permission required for this action (Discord code 50013)',
					},
					pairedItem: { item: 0 },
				},
				{ json: { id: '9' }, pairedItem: { item: 1 } },
			],
		]);
	});

	it('ne devrait jamais recopier l’erreur brute, qui contient le token', async () => {
		const { context } = fakeExecute({
			items: [send('a')],
			responses: [Object.assign(new Error('Bot SECRET'), { config: 'SECRET' })],
			continueOnFail: true,
		});
		expect(JSON.stringify(await node.execute.call(context))).not.toContain('SECRET');
	});

	it('devrait garder le texte d’une panne réseau, avec ou sans « Continue On Fail »', async () => {
		const text = 'Discord request failed before a response was received (ECONNRESET)';
		const reset = () =>
			Object.assign(new Error('socket hang up Bot SECRET'), {
				code: 'ECONNRESET',
				config: { headers: { Authorization: 'Bot SECRET' } },
			});
		const run = async (continueOnFail: boolean) => {
			const items = [send('a')];
			const { context } = fakeExecute({ items, responses: [reset()], continueOnFail });
			return await node.execute.call(context).catch((e) => e);
		};

		expect((await run(true))[0][0].json).toEqual({ error: text });
		const error = await run(false);
		expect(error).toBeInstanceOf(NodeOperationError);
		expect(error.message).toBe(text);
		expect(error.context.itemIndex).toBe(0);
		const everything = JSON.stringify(error, Object.getOwnPropertyNames(error));
		expect(everything + error.stack + String(error.cause?.stack)).not.toContain('SECRET');
	});

	it('devrait nommer l’item en erreur sinon', async () => {
		const { context } = fakeExecute({
			items: [send('a'), send('b')],
			responses: [ok, forbidden],
		});
		const error = await node.execute.call(context).catch((e) => e);
		expect(error).toBeInstanceOf(NodeOperationError);
		expect(error.context.itemIndex).toBe(1);
		expect(error.message).toContain('(Discord code 50013)');
	});

	it('devrait proposer chaque ressource et ses opérations', () => {
		const { properties } = node.description;
		expect(properties[0]).toMatchObject({ name: 'resource', default: 'message' });
		expect(properties[1]).toMatchObject({
			name: 'operation',
			default: 'send',
			options: [
				{ name: 'Edit', value: 'edit' },
				{ name: 'Remove Reaction', value: 'removeReaction' },
				{ name: 'Send', value: 'send' },
			],
		});
		expect(properties.map(({ name }) => name)).not.toContain('description');
	});
});
