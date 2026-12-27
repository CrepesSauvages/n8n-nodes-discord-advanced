import {
	messageFields,
	readMessageBody,
	type BodyKind,
} from '../../nodes/DiscordAdvanced/messageBody';
import { fakeExecute } from '../helpers/contexts';

const read = (params: Record<string, unknown>, kind: BodyKind = 'create') =>
	readMessageBody.call(fakeExecute({ items: [params] }).context, 0, kind);

const embed = { title: 't' };

describe('readMessageBody', () => {
	it('devrait autoriser les seuls utilisateurs par défaut', () => {
		expect(read({ content: 'x' })).toEqual({
			content: 'x',
			allowed_mentions: { parse: ['users'] },
		});
	});

	it('devrait autoriser rôles et everyone sur demande', () => {
		const allowedMentions = ['users', 'roles', 'everyone'];
		expect(read({ content: 'x', allowedMentions }).allowed_mentions).toEqual({
			parse: allowedMentions,
		});
	});

	it('ne devrait rien autoriser quand l’expression des mentions ne rend rien', () => {
		expect(read({ content: 'x', allowedMentions: undefined }).allowed_mentions).toEqual({
			parse: [],
		});
	});

	it('devrait refuser des mentions qui ne sont pas une liste', () => {
		expect(() => read({ content: 'x', allowedMentions: 'everyone' })).toThrow(
			'Allowed Mentions must be a list',
		);
	});

	it.each([
		['un objet', embed],
		['une liste', [embed]],
		['un objet en texte', JSON.stringify(embed)],
		['une liste en texte', JSON.stringify([embed])],
	])('devrait accepter un embed seul : %s', (_titre, embeds) => {
		expect(read({ embeds }).embeds).toEqual([embed]);
	});

	it.each(['', '  ', undefined, null, []])('devrait ignorer des embeds vides (%o)', (embeds) => {
		expect(read({ content: 'x', embeds })).not.toHaveProperty('embeds');
	});

	it('devrait refuser un JSON invalide', () => {
		expect(() => read({ embeds: '{title' })).toThrow('Embeds must be valid JSON');
	});

	it.each(['[1]', '"abc"', '[null]', '[[]]', 'null', 5])(
		'devrait refuser des embeds qui ne sont pas des objets (%o)',
		(embeds) => {
			expect(() => read({ embeds })).toThrow('Embeds must be an object or a list of objects');
		},
	);

	it.each([
		['vide', {}],
		['fait d’espaces', { content: ' \n ' }],
		['sans valeur', { content: undefined, embeds: '[]' }],
		['nul', { content: null }],
	])('devrait refuser un message %s', (_titre, params) => {
		expect(() => read(params)).toThrow('The message is empty: add some text or an embed');
	});

	it.each([
		[0, '0'],
		[false, 'false'],
	])('devrait convertir %o en texte', (content, texte) => {
		expect(read({ content }).content).toBe(texte);
	});

	it.each([{ a: 1 }, ['a']])('devrait refuser un texte qui est %o', (content) => {
		expect(() => read({ content })).toThrow('Text must be text, not an object or a list');
	});

	it.each([
		['texte seul, embeds gardés par défaut', { content: 'x' }, { content: 'x' }],
		['embeds retirés', { embedsMode: 'remove' }, { embeds: [] }],
		['embeds remplacés', { embedsMode: 'replace', embeds: embed }, { embeds: [embed] }],
		[
			'embeds ignorés en « Keep »',
			{ content: 'x', embedsMode: 'keep', embeds: embed },
			{ content: 'x' },
		],
	])(
		'devrait n’envoyer à la modification que les champs demandés : %s',
		(_titre, params, fields) => {
			expect(read(params, 'edit')).toEqual({ ...fields, allowed_mentions: { parse: ['users'] } });
		},
	);

	it.each([[[]], ['[]']])('devrait refuser un remplacement par une liste vide (%o)', (embeds) => {
		expect(() => read({ content: 'x', embedsMode: 'replace', embeds }, 'edit')).toThrow(
			'Embeds is empty: choose "Remove" to remove the embeds',
		);
	});

	it('devrait refuser une modification vide', () => {
		expect(() => read({ content: ' ' }, 'edit')).toThrow('Choose at least one field to update');
	});

	it('devrait refuser un remplacement sans embed', () => {
		expect(() => read({ content: 'x', embedsMode: 'replace', embeds: ' ' }, 'edit')).toThrow(
			'Embeds must be valid JSON',
		);
	});
});

describe('messageFields', () => {
	const names = (kind: BodyKind) => messageFields('r', ['o'], kind).map(({ name }) => name);

	it('devrait décrire texte, embeds et mentions, sans champ de réponse', () => {
		expect(names('create')).toEqual(['content', 'embeds', 'allowedMentions']);
		expect(names('edit')).toEqual(['content', 'embedsMode', 'embeds', 'allowedMentions']);
	});

	const field = (kind: BodyKind, name: string) =>
		messageFields('r', ['o'], kind).find((property) => property.name === name);

	it('devrait n’autoriser que les utilisateurs sur un node neuf', () => {
		expect(field('create', 'allowedMentions')?.default).toEqual(['users']);
		expect(field('edit', 'allowedMentions')?.default).toEqual(['users']);
	});

	it('devrait n’afficher les embeds à la modification que pour « Replace »', () => {
		expect(field('edit', 'embeds')?.displayOptions?.show).toMatchObject({
			embedsMode: ['replace'],
		});
		expect(field('create', 'embeds')?.displayOptions?.show).not.toHaveProperty('embedsMode');
	});

	it('devrait n’afficher les champs que pour les opérations demandées', () => {
		for (const field of messageFields('r', ['o'], 'edit')) {
			expect(field.displayOptions?.show).toMatchObject({ resource: ['r'], operation: ['o'] });
		}
	});
});
