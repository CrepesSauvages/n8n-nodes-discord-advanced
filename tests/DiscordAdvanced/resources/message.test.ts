import { message } from '../../../nodes/DiscordAdvanced/resources/message';
import { channel, fakeExecute } from '../../helpers/contexts';

const API = 'https://discord.com/api/v10';
const ok = { statusCode: 200, body: { id: '9' } };

async function run(operation: string, params: Record<string, unknown>) {
	const { context, calls } = fakeExecute({
		items: [{ channelId: channel('c'), ...params }],
		responses: [ok],
	});
	const result = await message.operations[operation].call(context, 0);
	return { result, calls };
}

const rejected = async (operation: string, params: Record<string, unknown>) => {
	const { context, calls } = fakeExecute({ items: [{ channelId: channel('c'), ...params }] });
	const error = (await message.operations[operation].call(context, 0).catch((e) => e)) as Error;
	expect(calls).toHaveLength(0);
	return error.message;
};

describe('message.send', () => {
	it('devrait envoyer un message', async () => {
		const { result, calls } = await run('send', { content: 'x' });
		expect(result).toEqual({ id: '9' });
		expect(calls[0]).toMatchObject({ method: 'POST', url: `${API}/channels/c/messages` });
		expect(calls[0].body).toEqual({
			content: 'x',
			allowed_mentions: { parse: ['users'], replied_user: true },
		});
	});

	it('devrait répondre à un message', async () => {
		const { calls } = await run('send', { content: 'x', replyToMessageId: 'm' });
		expect(calls[0].body).toMatchObject({
			message_reference: { message_id: 'm' },
			allowed_mentions: { replied_user: true },
		});
	});

	it('devrait ne pas notifier l’auteur quand « Notify Author » est désactivé', async () => {
		const { calls } = await run('send', {
			content: 'x',
			replyToMessageId: 'm',
			notifyAuthor: false,
		});
		expect(calls[0].body).toMatchObject({ allowed_mentions: { replied_user: false } });
	});

	it.each([undefined, null, ' '])('ne devrait pas répondre avec un ID « %o »', async (reply) => {
		const { calls } = await run('send', { content: 'x', replyToMessageId: reply });
		expect(calls[0].body).not.toHaveProperty('message_reference');
	});

	it('devrait refuser un ID de réponse arrondi', async () => {
		const reply = Number('1234567890123456789');
		expect(await rejected('send', { content: 'x', replyToMessageId: reply })).toBe(
			'Invalid ID: pass it as text, not as a number',
		);
	});

	it('devrait refuser un message vide sans rien envoyer', async () => {
		expect(await rejected('send', {})).toBe('The message is empty: add some text or an embed');
	});
});

describe('message.edit', () => {
	it('devrait limiter aussi les mentions, sans jamais en ajouter', async () => {
		const { calls } = await run('edit', {
			messageId: 'm',
			content: 'x',
			replyToMessageId: 'r',
			notifyAuthor: true,
		});
		expect(calls[0]).toMatchObject({ method: 'PATCH', url: `${API}/channels/c/messages/m` });
		expect(calls[0].body).toEqual({ content: 'x', allowed_mentions: { parse: ['users'] } });
	});

	it('devrait refuser une modification vide sans rien envoyer', async () => {
		expect(await rejected('edit', { messageId: 'm' })).toBe('Choose at least one field to update');
	});
});

describe('message.removeReaction', () => {
	it.each([
		['👷', '%F0%9F%91%B7'],
		['<:ok:123>', 'ok%3A123'],
	])('devrait retirer la réaction %s du bot', async (emoji, encoded) => {
		const { calls } = await run('removeReaction', { messageId: 'm', emoji });
		expect(calls[0]).toMatchObject({
			method: 'DELETE',
			url: `${API}/channels/c/messages/m/reactions/${encoded}/@me`,
		});
	});

	it('devrait demander l’emoji quand il manque', async () => {
		expect(await rejected('removeReaction', { messageId: 'm', emoji: ' ' })).toBe(
			'Enter the emoji to remove',
		);
	});
});
