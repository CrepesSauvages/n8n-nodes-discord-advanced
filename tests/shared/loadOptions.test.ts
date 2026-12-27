import type { IN8nHttpFullResponse } from 'n8n-workflow';
import {
	getChannels,
	getGuilds,
	searchChannels,
	searchForums,
	searchThreadParents,
} from '../../nodes/shared/loadOptions';
import { fakeLoadOptions } from '../helpers/contexts';

const requested = (request: ReturnType<typeof fakeLoadOptions>['request']) =>
	(request.mock.calls[0] as unknown[])[1];

describe('getGuilds', () => {
	it('devrait lister les serveurs du bot avec le credential Discord', async () => {
		const { context, request } = fakeLoadOptions('', [{ id: '1', name: 'Serveur' }]);
		expect(await getGuilds.call(context)).toEqual([{ name: 'Serveur', value: '1' }]);
		expect(requested(request)).toMatchObject({
			url: 'https://discord.com/api/v10/users/@me/guilds',
		});
	});
});

describe('getChannels', () => {
	it('devrait lister les salons où un message ou un fil est possible', async () => {
		const channels = [
			{ id: '1', type: 0, name: 'général' },
			{ id: '2', type: 2, name: 'vocal' },
			{ id: '7', type: 13, name: 'conférence' },
			{ id: '8', type: 14, name: 'annuaire' },
			{ id: '3', type: 4, name: 'catégorie' },
			{ id: '4', type: 5, name: 'annonces' },
			{ id: '5', type: 15, name: 'forum' },
			{ id: '6', type: 16, name: 'médias' },
		];
		const { context, request } = fakeLoadOptions('42', channels);
		expect(await getChannels.call(context)).toEqual([
			{ name: '#annonces', value: '4' },
			{ name: '#conférence', value: '7' },
			{ name: '#forum', value: '5' },
			{ name: '#général', value: '1' },
			{ name: '#médias', value: '6' },
			{ name: '#vocal', value: '2' },
		]);
		expect(requested(request)).toMatchObject({
			url: 'https://discord.com/api/v10/guilds/42/channels',
		});
	});

	it.each(['', 'all', undefined])(
		'devrait rendre une liste vide sans serveur choisi (%o)',
		async (guildId) => {
			const { context, request } = fakeLoadOptions(guildId, []);
			expect(await getChannels.call(context)).toEqual([]);
			expect(request).not.toHaveBeenCalled();
		},
	);
});

describe('searchChannels', () => {
	const guilds = Array.from({ length: 30 }, (_, n) => ({ id: `${n}`, name: `Serveur ${n}` }));
	const channels = [
		{ id: '1', type: 0, name: 'général' },
		{ id: '2', type: 2, name: 'vocal' },
		{ id: '3', type: 4, name: 'catégorie' },
		{ id: '4', type: 5, name: 'annonces' },
		{ id: '5', type: 15, name: 'forum' },
		{ id: '7', type: 13, name: 'conférence' },
		{ id: '6', type: 16, name: 'médias' },
	];
	const context = (servers: unknown) => {
		const fake = fakeLoadOptions('', []);
		fake.request.mockImplementation(async (_credential, { url }) => {
			const body = url.endsWith('/users/@me/guilds') ? servers : channels;
			return { statusCode: 200, body, headers: {} } as IN8nHttpFullResponse;
		});
		return fake;
	};

	it('devrait lister les salons de tous les serveurs qui acceptent un message', async () => {
		const { context: self } = context(guilds.slice(0, 2));
		const { results } = await searchChannels.call(self);
		expect(results).toHaveLength(8);
		expect(results.slice(0, 2)).toEqual([
			{ name: '#annonces (Serveur 0)', value: '4' },
			{ name: '#annonces (Serveur 1)', value: '4' },
		]);
		expect(results.map(({ value }) => value).sort()).toEqual([
			'1',
			'1',
			'2',
			'2',
			'4',
			'4',
			'7',
			'7',
		]);
	});

	it('devrait filtrer sans tenir compte de la casse', async () => {
		const { context: self } = context(guilds.slice(0, 1));
		const { results } = await searchChannels.call(self, 'GÉNÉ');
		expect(results).toEqual([{ name: '#général (Serveur 0)', value: '1' }]);
	});

	it.each([
		['searchThreadParents', searchThreadParents, ['4', '1']],
		['searchForums', searchForums, ['5', '6']],
	])('devrait limiter %s aux bons types de salons', async (_name, search, ids) => {
		const { context: self } = context(guilds.slice(0, 1));
		const { results } = await search.call(self);
		expect(results.map(({ value }) => value)).toEqual(ids);
	});

	it('devrait s’arrêter à 25 serveurs', async () => {
		const { context: self, request } = context(guilds);
		await searchChannels.call(self);
		expect(request).toHaveBeenCalledTimes(26);
	});
});
