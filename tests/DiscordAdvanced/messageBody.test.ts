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
	it('should allow only users by default', () => {
		expect(read({ content: 'x' })).toEqual({
			content: 'x',
			allowed_mentions: { parse: ['users'] },
		});
	});

	it('should allow roles and everyone on request', () => {
		const allowedMentions = ['users', 'roles', 'everyone'];
		expect(read({ content: 'x', allowedMentions }).allowed_mentions).toEqual({
			parse: allowedMentions,
		});
	});

	it('should allow nothing when the mentions expression returns nothing', () => {
		expect(read({ content: 'x', allowedMentions: undefined }).allowed_mentions).toEqual({
			parse: [],
		});
	});

	it('should reject mentions that are not a list', () => {
		expect(() => read({ content: 'x', allowedMentions: 'everyone' })).toThrow(
			'Allowed Mentions must be a list',
		);
	});

	it.each([
		['an object', embed],
		['a list', [embed]],
		['an object as text', JSON.stringify(embed)],
		['a list as text', JSON.stringify([embed])],
	])('should accept an embed without text: %s', (_title, embeds) => {
		expect(read({ embeds }).embeds).toEqual([embed]);
	});

	it.each(['', '  ', undefined, null, []])('should ignore empty embeds (%o)', (embeds) => {
		expect(read({ content: 'x', embeds })).not.toHaveProperty('embeds');
	});

	it('should reject invalid JSON', () => {
		expect(() => read({ embeds: '{title' })).toThrow('Embeds must be valid JSON');
	});

	it.each(['[1]', '"abc"', '[null]', '[[]]', 'null', 5])(
		'should reject embeds that are not objects (%o)',
		(embeds) => {
			expect(() => read({ embeds })).toThrow('Embeds must be an object or a list of objects');
		},
	);

	it.each([
		['empty', {}],
		['made of whitespace', { content: ' \n ' }],
		['without a value', { content: undefined, embeds: '[]' }],
		['null', { content: null }],
	])('should reject a message that is %s', (_title, params) => {
		expect(() => read(params)).toThrow('The message is empty: add some text or an embed');
	});

	it.each([
		[0, '0'],
		[false, 'false'],
	])('should convert %o to text', (content, text) => {
		expect(read({ content }).content).toBe(text);
	});

	it.each([{ a: 1 }, ['a']])('should reject a text that is %o', (content) => {
		expect(() => read({ content })).toThrow('Text must be text, not an object or a list');
	});

	it.each([
		['text only, embeds kept by default', { content: 'x' }, { content: 'x' }],
		['embeds removed', { embedsMode: 'remove' }, { embeds: [] }],
		['embeds replaced', { embedsMode: 'replace', embeds: embed }, { embeds: [embed] }],
		[
			'embeds ignored with "Keep"',
			{ content: 'x', embedsMode: 'keep', embeds: embed },
			{ content: 'x' },
		],
	])('should send only the requested fields when editing: %s', (_title, params, fields) => {
		expect(read(params, 'edit')).toEqual({ ...fields, allowed_mentions: { parse: ['users'] } });
	});

	it.each([[[]], ['[]']])('should reject replacing with an empty list (%o)', (embeds) => {
		expect(() => read({ content: 'x', embedsMode: 'replace', embeds }, 'edit')).toThrow(
			'Embeds is empty: choose "Remove" to remove the embeds',
		);
	});

	it('should reject an empty edit', () => {
		expect(() => read({ content: ' ' }, 'edit')).toThrow('Choose at least one field to update');
	});

	it('should reject a replacement without an embed', () => {
		expect(() => read({ content: 'x', embedsMode: 'replace', embeds: ' ' }, 'edit')).toThrow(
			'Embeds must be valid JSON',
		);
	});
});

describe('messageFields', () => {
	const names = (kind: BodyKind) => messageFields('r', ['o'], kind).map(({ name }) => name);

	it('should describe text, embeds and mentions, with no reply field', () => {
		expect(names('create')).toEqual(['content', 'embeds', 'allowedMentions']);
		expect(names('edit')).toEqual(['content', 'embedsMode', 'embeds', 'allowedMentions']);
	});

	const field = (kind: BodyKind, name: string) =>
		messageFields('r', ['o'], kind).find((property) => property.name === name);

	it('should allow only users on a new node', () => {
		expect(field('create', 'allowedMentions')?.default).toEqual(['users']);
		expect(field('edit', 'allowedMentions')?.default).toEqual(['users']);
	});

	it('should show the embeds field on edit only for "Replace"', () => {
		expect(field('edit', 'embeds')?.displayOptions?.show).toMatchObject({
			embedsMode: ['replace'],
		});
		expect(field('create', 'embeds')?.displayOptions?.show).not.toHaveProperty('embedsMode');
	});

	it('should show the fields only for the requested operations', () => {
		for (const field of messageFields('r', ['o'], 'edit')) {
			expect(field.displayOptions?.show).toMatchObject({ resource: ['r'], operation: ['o'] });
		}
	});
});
