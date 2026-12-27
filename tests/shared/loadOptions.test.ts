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
	it('should list the servers of the bot with the Discord credential', async () => {
		const { context, request } = fakeLoadOptions('', [{ id: '1', name: 'Server' }]);
		expect(await getGuilds.call(context)).toEqual([{ name: 'Server', value: '1' }]);
		expect(requested(request)).toMatchObject({
			url: 'https://discord.com/api/v10/users/@me/guilds',
		});
	});
});

describe('getChannels', () => {
	it('should list the channels where a message or a thread is possible', async () => {
		const channels = [
			{ id: '1', type: 0, name: 'general' },
			{ id: '2', type: 2, name: 'voice' },
			{ id: '7', type: 13, name: 'conference' },
			{ id: '8', type: 14, name: 'directory' },
			{ id: '3', type: 4, name: 'category' },
			{ id: '4', type: 5, name: 'announcements' },
			{ id: '5', type: 15, name: 'forum' },
			{ id: '6', type: 16, name: 'media' },
		];
		const { context, request } = fakeLoadOptions('42', channels);
		expect(await getChannels.call(context)).toEqual([
			{ name: '#announcements', value: '4' },
			{ name: '#conference', value: '7' },
			{ name: '#forum', value: '5' },
			{ name: '#general', value: '1' },
			{ name: '#media', value: '6' },
			{ name: '#voice', value: '2' },
		]);
		expect(requested(request)).toMatchObject({
			url: 'https://discord.com/api/v10/guilds/42/channels',
		});
	});

	it.each(['', 'all', undefined])(
		'should return an empty list when no server is chosen (%o)',
		async (guildId) => {
			const { context, request } = fakeLoadOptions(guildId, []);
			expect(await getChannels.call(context)).toEqual([]);
			expect(request).not.toHaveBeenCalled();
		},
	);
});

describe('searchChannels', () => {
	const guilds = Array.from({ length: 30 }, (_, n) => ({ id: `${n}`, name: `Server ${n}` }));
	const channels = [
		{ id: '1', type: 0, name: 'café' },
		{ id: '2', type: 2, name: 'voice' },
		{ id: '3', type: 4, name: 'category' },
		{ id: '4', type: 5, name: 'announcements' },
		{ id: '5', type: 15, name: 'forum' },
		{ id: '7', type: 13, name: 'conference' },
		{ id: '6', type: 16, name: 'media' },
	];
	const context = (servers: unknown) => {
		const fake = fakeLoadOptions('', []);
		fake.request.mockImplementation(async (_credential, { url }) => {
			const body = url.endsWith('/users/@me/guilds') ? servers : channels;
			return { statusCode: 200, body, headers: {} } as IN8nHttpFullResponse;
		});
		return fake;
	};

	it('should list the channels that accept a message, across all servers', async () => {
		const { context: self } = context(guilds.slice(0, 2));
		const { results } = await searchChannels.call(self);
		expect(results).toHaveLength(8);
		expect(results.slice(0, 2)).toEqual([
			{ name: '#announcements (Server 0)', value: '4' },
			{ name: '#announcements (Server 1)', value: '4' },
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

	it('should filter on part of the name, case-insensitively, accented letters included', async () => {
		const { context: self } = context(guilds.slice(0, 1));
		const { results } = await searchChannels.call(self, 'AFÉ');
		expect(results).toEqual([{ name: '#café (Server 0)', value: '1' }]);
	});

	it.each([
		['searchThreadParents', searchThreadParents, ['4', '1']],
		['searchForums', searchForums, ['5', '6']],
	])('should limit %s to the right channel types', async (_name, search, ids) => {
		const { context: self } = context(guilds.slice(0, 1));
		const { results } = await search.call(self);
		expect(results.map(({ value }) => value)).toEqual(ids);
	});

	it('should stop at 25 servers', async () => {
		const { context: self, request } = context(guilds);
		await searchChannels.call(self);
		expect(request).toHaveBeenCalledTimes(26);
	});
});
