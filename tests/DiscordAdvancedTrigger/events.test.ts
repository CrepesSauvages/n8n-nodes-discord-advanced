import { UserError, type IDataObject } from 'n8n-workflow';
import { EVENTS } from '../../nodes/DiscordAdvancedTrigger/events';
import {
	parsePattern,
	type EventName,
	type TriggerSettings,
} from '../../nodes/DiscordAdvancedTrigger/settings';
import { parseEmoji } from '../../nodes/shared/emoji';
import { message, reaction, thread, triggerSettings, without } from '../helpers/contexts';

type Overrides = Partial<TriggerSettings>;

const accepts = (event: EventName, data: IDataObject, overrides: Overrides = {}) =>
	EVENTS[event].accepts(data, triggerSettings({ event, ...overrides }), 'bot');

describe('EVENTS', () => {
	it.each([
		['messageCreated', 'MESSAGE_CREATE', '1'],
		['reactionAdded', 'MESSAGE_REACTION_ADD', undefined],
		['reactionRemoved', 'MESSAGE_REACTION_REMOVE', undefined],
		['threadCreated', 'THREAD_CREATE', undefined],
	] as const)('devrait relier %s à %s et à sa clé de dédoublonnage', (event, dispatch, key) => {
		expect(EVENTS[event].dispatch).toBe(dispatch);
		expect(EVENTS[event].dedupeKey({ id: '1' })).toBe(key);
	});
});

describe('clé d’un fil et libellés', () => {
	it('ne devrait dédoublonner qu’un fil nouveau, pour ne pas perdre sa création', () => {
		expect(EVENTS.threadCreated.dedupeKey({ ...thread, newly_created: true })).toBe('t');
		expect(EVENTS.threadCreated.dedupeKey({ ...thread, newly_created: undefined })).toBeUndefined();
	});

	it('ne devrait pas attribuer une réaction retirée à son auteur', () => {
		expect(EVENTS.reactionRemoved.description).toBe('When a reaction is removed from a message');
	});
});

describe('messageCreated', () => {
	it.each([
		['un bot', { ...message, author: { id: 'u', bot: true } }],
		['un webhook', { ...message, webhook_id: 'w' }],
		['un auteur inconnu', without(message, 'author')],
	])('devrait ignorer %s seulement si ignoreBots est vrai', (_, data) => {
		expect(accepts('messageCreated', data)).toBe(false);
		expect(accepts('messageCreated', data, { ignoreBots: false })).toBe(true);
	});

	it('devrait toujours ignorer les messages du bot lui-même', () => {
		const own = { ...message, author: { id: 'bot', bot: true } };
		expect(accepts('messageCreated', own)).toBe(false);
		expect(accepts('messageCreated', own, { ignoreBots: false })).toBe(false);
	});

	it.each([
		[0, true],
		[19, true],
		[20, true],
		[23, true],
		[7, false],
		[18, false],
		[undefined, false],
	])('devrait reconnaître un message ordinaire à son type : %s → %s', (type, expected) => {
		expect(accepts('messageCreated', { ...message, type })).toBe(expected);
		expect(accepts('messageCreated', { ...message, type }, { includeSystem: true })).toBe(true);
	});

	it('devrait appliquer le motif', () => {
		const pattern = parsePattern('^!(idée|bug)');
		expect(accepts('messageCreated', message, { pattern })).toBe(true);
		expect(accepts('messageCreated', { ...message, content: 'bonjour' }, { pattern })).toBe(false);
	});

	it('ne devrait rejeter un message sans contenu que s’il y a un motif', () => {
		const data = without(message, 'content');
		expect(accepts('messageCreated', data)).toBe(true);
		expect(accepts('messageCreated', data, { pattern: /undefined|/ })).toBe(false);
	});
});

describe('réactions', () => {
	it.each(['reactionAdded', 'reactionRemoved'] as const)(
		'devrait toujours ignorer les réactions du bot lui-même : %s',
		(event) => {
			const own = { ...reaction, user_id: 'bot' };
			expect(accepts(event, own, { ignoreBots: false })).toBe(false);
			expect(accepts(event, without(reaction, 'user_id'), { ignoreBots: false })).toBe(false);
			expect(accepts(event, reaction, { ignoreBots: false })).toBe(true);
		},
	);

	it.each([
		['un autre bot', { ...reaction, member: { user: { id: 'u', bot: true } } }],
		['un membre inconnu', without(reaction, 'member')],
		['un membre sans utilisateur', { ...reaction, member: {} }],
	])('devrait ignorer %s à l’ajout seulement', (_, data) => {
		expect(accepts('reactionAdded', data)).toBe(false);
		expect(accepts('reactionAdded', data, { ignoreBots: false })).toBe(true);
		expect(accepts('reactionRemoved', data)).toBe(true);
	});

	const warning = { id: null, name: '\u26A0' };
	const warningWithSelector = { id: null, name: '\u26A0\uFE0F' };
	const custom = { id: '123', name: 'ok' };
	const deleted = { id: '123', name: null };

	it.each<[string, IDataObject | undefined, boolean]>([
		['\u26A0', warningWithSelector, true],
		['\u26A0\uFE0F', warning, true],
		[' \u26A0 ', warning, true],
		['\u26A0', { id: null, name: '👍' }, false],
		['ok', custom, true],
		['123', custom, true],
		['ok:123', custom, true],
		['<:ok:123>', custom, true],
		['<a:ok:123>', custom, true],
		['ancien_nom:123', custom, true],
		['ok:456', custom, false],
		['non', custom, false],
		['123', deleted, true],
		['ok', deleted, false],
		['ok', undefined, false],
		['', custom, true],
		['', undefined, true],
		['ok:', deleted, false],
		['ok:', { id: null, name: null }, false],
		[':', deleted, false],
		[':', undefined, false],
		['a:ok:8', { id: '9', name: 'ok' }, false],
		['x:9', { id: '7', name: '9' }, false],
		['ok:123', { id: '7', name: 'ok' }, false],
		[':ok:', custom, true],
		[':123:', custom, false],
		['<a:ok:123>', { id: '7', name: 'ok' }, false],
	])('devrait comparer le filtre « %s » à %j : %s', (emoji, received, expected) => {
		for (const event of ['reactionAdded', 'reactionRemoved'] as const) {
			expect(accepts(event, { ...reaction, emoji: received }, { emoji })).toBe(expected);
		}
	});
});

describe('threadCreated', () => {
	it.each([
		[true, true],
		[false, false],
		[undefined, false],
	])('devrait n’accepter qu’un fil nouveau : newly_created %s → %s', (newly_created, expected) => {
		expect(accepts('threadCreated', { ...thread, newly_created })).toBe(expected);
	});

	it('devrait toujours ignorer un fil ouvert par le bot lui-même', () => {
		const own = { ...thread, owner_id: 'bot' };
		expect(accepts('threadCreated', own)).toBe(false);
		expect(accepts('threadCreated', own, { ignoreBots: false })).toBe(false);
		expect(accepts('threadCreated', { ...thread, owner_id: 'u' })).toBe(true);
		expect(accepts('threadCreated', without(thread, 'owner_id'))).toBe(true);
	});

	it('devrait comparer le filtre de salon à parent_id', () => {
		expect(accepts('threadCreated', thread, { channelIds: ['x', 'c'] })).toBe(true);
		expect(accepts('threadCreated', thread, { channelIds: ['t'] })).toBe(false);
		const orphan = without(thread, 'parent_id');
		expect(accepts('threadCreated', orphan, { channelIds: ['c'] })).toBe(false);
		expect(accepts('threadCreated', orphan)).toBe(true);
	});
});

describe('parsePattern', () => {
	it.each([
		['', undefined],
		['^!(idée|bug)', /^!(idée|bug)/],
		['/^!IDÉE/i', new RegExp('^!IDÉE', 'i')],
		['/a/gimsuy', /a/imsu],
		['/a/', /a/],
		['/a/b/i', /a\/b/i],
		['/ligne 1\nligne 2/i', /ligne 1\nligne 2/i],
		['/a/b', /\/a\/b/],
		['/a/I', /\/a\/I/],
		['/a', /\/a/],
		['//', /\/\//],
		['/^!idée/i ', /^!idée/i],
		[' /^!idée/i', /^!idée/i],
		['\n/^!idée/i\r\n', /^!idée/i],
		['!idée ', /!idée /],
		[' /a/b ', / \/a\/b /],
	])('devrait lire « %s »', (input, expected) => {
		expect(parsePattern(input)).toEqual(expected);
	});

	it('devrait donner la même réponse à deux messages de suite', () => {
		const pattern = parsePattern('/idée/gy');
		expect([pattern?.test('idée'), pattern?.test('idée')]).toEqual([true, true]);
	});

	it.each(['(', '/(/i', '/a/uv'])('devrait signaler un motif invalide : %s', (input) => {
		expect(() => parsePattern(input)).toThrow(new UserError('Invalid message pattern'));
		expect(() => parsePattern(input)).toThrow(UserError);
	});
});

describe('parseEmoji', () => {
	it.each([
		['<:ok:123>', 'ok:123'],
		[' <a:ok:123> ', 'ok:123'],
		['ok:123', 'ok:123'],
		[' \u26A0\uFE0F ', '\u26A0\uFE0F'],
		['', ''],
	])('devrait réduire « %s » à « %s »', (input, expected) => {
		expect(parseEmoji(input)).toBe(expected);
	});
});
