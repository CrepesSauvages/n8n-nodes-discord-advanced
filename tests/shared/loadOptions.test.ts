import { getChannels, getGuilds } from '../../nodes/shared/loadOptions';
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
