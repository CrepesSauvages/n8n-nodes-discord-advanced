import { inspect } from 'node:util';
import type { IDataObject } from 'n8n-workflow';
import { EVENTS } from '../../nodes/DiscordAdvancedTrigger/events';
import { matchEvent } from '../../nodes/DiscordAdvancedTrigger/filters';
import type { HubApi } from '../../nodes/DiscordAdvancedTrigger/gateway/hubApi';
import { ParentChannels } from '../../nodes/DiscordAdvancedTrigger/parents';
import type { TriggerSettings } from '../../nodes/DiscordAdvancedTrigger/settings';
import { DiscordApiError } from '../../nodes/shared/errors';
import {
	fakeHubApi,
	message,
	reaction,
	thread,
	triggerSettings,
	without,
} from '../helpers/contexts';
import { logger } from '../helpers/gateway';

type Overrides = Partial<TriggerSettings>;

const inThread = { ...message, channel_id: 'fil' };

const getChannel = vi.fn<HubApi['getChannel']>();
const api = fakeHubApi({ getChannel });
let parents: ParentChannels;

const match = async (data: IDataObject, overrides: Overrides = {}) =>
	await matchEvent(data, triggerSettings(overrides), 'bot', parents, api, logger);

beforeEach(() => {
	vi.clearAllMocks();
	getChannel.mockReset().mockImplementation(async (id) => ({
		id,
		...(id === 'fil' ? { type: 11, parent_id: 'c' } : { type: 0, parent_id: 'cat' }),
	}));
	parents = new ParentChannels();
});

describe('matchEvent : serveur, salon et fil', () => {
	it.each([
		['messageCreated', message],
		['reactionAdded', reaction],
		['reactionRemoved', reaction],
		['threadCreated', thread],
	] as const)('devrait rejeter un événement sans serveur : %s', async (event, data) => {
		await expect(match(data, { event })).resolves.toEqual(data);
		await expect(match(without(data, 'guild_id'), { event })).resolves.toBeUndefined();
	});

	it('devrait filtrer par serveur et par salon', async () => {
		await expect(match(message, { guildId: 'g', channelIds: ['x', 'c'] })).resolves.toEqual(
			message,
		);
		await expect(match(message, { guildId: 'autre' })).resolves.toBeUndefined();
		await expect(match(message, { channelIds: ['autre'] })).resolves.toBeUndefined();
		await expect(match(message, { channelIds: ['cat'] })).resolves.toBeUndefined();
		await expect(
			match(without(message, 'channel_id'), { channelIds: ['c'] }),
		).resolves.toBeUndefined();
	});

	it.each([
		['un message d’un salon ordinaire', 'messageCreated', message],
		['une réaction', 'reactionAdded', reaction],
		['un message d’un fil dont la recherche échoue', 'messageCreated', inThread],
	] as const)(
		'ne devrait pas prendre un ID vide pour « sans parent » : %s',
		async (_, event, data) => {
			getChannel.mockImplementation(async (id) => {
				if (id === 'fil') throw new DiscordApiError('Missing Access', 403);
				return { id, type: 0, parent_id: 'cat' };
			});
			await expect(match(data, { event, channelIds: ['222', ''] })).resolves.toBeUndefined();
		},
	);

	it('devrait accepter un message et une réaction dans un fil du salon choisi', async () => {
		const added = { ...reaction, channel_id: 'fil' };
		const settings = { channelIds: ['c'] };
		await expect(match(inThread, settings)).resolves.toEqual({
			...inThread,
			parent_channel_id: 'c',
		});
		await expect(match(added, { ...settings, event: 'reactionAdded' })).resolves.toEqual({
			...added,
			parent_channel_id: 'c',
		});
		await expect(match(inThread, { channelIds: ['autre'] })).resolves.toBeUndefined();
	});

	it('devrait ne comparer que channel_id si « inclure les fils » est désactivé', async () => {
		const settings = { includeThreads: false };
		await expect(match(inThread, { ...settings, channelIds: ['c'] })).resolves.toBeUndefined();
		expect(getChannel).not.toHaveBeenCalled();
		const output = { ...inThread, parent_channel_id: 'c' };
		await expect(match(inThread, { ...settings, channelIds: ['fil'] })).resolves.toEqual(output);
		await expect(match(inThread, settings)).resolves.toEqual(output);
	});

	it('devrait rendre une copie complète, sans toucher à l’objet reçu', async () => {
		const received = structuredClone(inThread);
		const first = await match(received);
		const second = await match(received);
		expect(received).toEqual(inThread);
		expect(first?.author).toEqual(message.author);
		expect(first?.author).not.toBe(received.author);
		expect(first?.author).not.toBe(second?.author);
	});

	it("devrait partir de la sortie propre à l'événement s'il en a une", async ({
		onTestFinished,
	}) => {
		onTestFinished(() => {
			delete EVENTS.messageCreated.output;
		});
		EVENTS.messageCreated.output = ({ id }) => ({ id });
		await expect(match(inThread)).resolves.toEqual({ id: 'm', parent_channel_id: 'c' });
	});
});

describe('matchEvent : règles propres à l’événement', () => {
	it('devrait ignorer les réactions du bot lui-même', async () => {
		const own = { ...reaction, user_id: 'bot' };
		await expect(match(own, { event: 'reactionRemoved' })).resolves.toBeUndefined();
	});

	it('devrait comparer le salon parent d’un fil créé, sans aucune recherche', async () => {
		const settings = { event: 'threadCreated', includeThreads: false } as const;
		await expect(match(thread, { ...settings, channelIds: ['c'] })).resolves.toEqual(thread);
		await expect(match(thread, settings)).resolves.toStrictEqual(thread);
		for (const includeThreads of [true, false]) {
			await expect(
				match(thread, { ...settings, includeThreads, channelIds: ['t'] }),
			).resolves.toBeUndefined();
		}
		expect(getChannel).not.toHaveBeenCalled();
	});
});

describe('matchEvent : recherche du salon parent', () => {
	it('devrait livrer dans l’ordre deux messages du même fil, avec un seul appel', async () => {
		let answer = () => {};
		getChannel.mockImplementation(
			async (id) =>
				await new Promise((resolve) => {
					answer = () => resolve({ id, type: 11, parent_id: 'c' });
				}),
		);
		const delivered: unknown[] = [];
		const both = ['1', '2'].map(async (id) => {
			delivered.push((await match({ ...inThread, id }, { channelIds: ['c'] }))?.id);
		});
		expect(delivered).toEqual([]);
		answer();
		await Promise.all(both);
		expect(delivered).toEqual(['1', '2']);
		expect(getChannel).toHaveBeenCalledTimes(1);
	});

	it('ne devrait rien chercher pour un message d’un salon ordinaire', async () => {
		await expect(match({ ...message, channel_type: 0 })).resolves.toBeDefined();
		await expect(
			match({ ...message, channel_type: 0 }, { channelIds: ['autre'] }),
		).resolves.toBeUndefined();
		expect(getChannel).not.toHaveBeenCalled();
	});

	it.each([
		['un message sans channel_type', 'messageCreated', inThread],
		['un message dans un fil', 'messageCreated', { ...inThread, channel_type: 11 }],
		['une réaction', 'reactionAdded', { ...reaction, channel_id: 'fil' }],
	] as const)('devrait chercher le parent pour %s', async (_, event, data) => {
		await expect(match(data, { event })).resolves.toMatchObject({ parent_channel_id: 'c' });
		expect(getChannel.mock.calls).toEqual([['fil']]);
	});

	it('devrait rejeter et avertir si le parent est introuvable, puis réessayer', async () => {
		getChannel.mockRejectedValueOnce(new DiscordApiError('Missing Access', 403));
		await expect(match(inThread, { channelIds: ['c'] })).resolves.toBeUndefined();
		expect(logger.warn.mock.calls).toEqual([
			['Discord event dropped: could not find the parent of channel fil: Missing Access'],
		]);
		expect(getChannel).toHaveBeenCalledTimes(1);
		await expect(match(inThread, { channelIds: ['c'] })).resolves.toBeDefined();
	});

	it('devrait réessayer une fois, 1 s après une panne passagère', async ({ onTestFinished }) => {
		vi.useFakeTimers();
		onTestFinished(() => void vi.useRealTimers());
		getChannel.mockRejectedValueOnce(new DiscordApiError('Bad Gateway', 502));
		const pending = match(inThread, { channelIds: ['c'] });
		await vi.advanceTimersByTimeAsync(999);
		expect(getChannel).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		await expect(pending).resolves.toMatchObject({ parent_channel_id: 'c' });
		expect(getChannel).toHaveBeenCalledTimes(2);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('devrait abandonner après deux échecs réseau, sans les garder', async ({ onTestFinished }) => {
		vi.useFakeTimers();
		onTestFinished(() => void vi.useRealTimers());
		const reset = new DiscordApiError('Discord request failed (ECONNRESET)', 0);
		getChannel.mockRejectedValueOnce(reset).mockRejectedValueOnce(reset);
		const pending = match(inThread, { channelIds: ['c'] });
		await vi.advanceTimersByTimeAsync(1000);
		await expect(pending).resolves.toBeUndefined();
		expect(getChannel).toHaveBeenCalledTimes(2);
		await expect(match(inThread, { channelIds: ['c'] })).resolves.toBeDefined();
		expect(getChannel).toHaveBeenCalledTimes(3);
	});

	it.each([
		['un 404', new DiscordApiError('Unknown Channel', 404)],
		['un 429', new DiscordApiError('Discord rate limit', 429)],
		['une autre erreur', new Error('panne')],
	])('ne devrait pas réessayer après %s', async (_, error) => {
		getChannel.mockRejectedValue(error);
		await expect(match(inThread, { channelIds: ['c'] })).resolves.toBeUndefined();
		expect(getChannel).toHaveBeenCalledTimes(1);
	});

	it.each<[string, Overrides]>([
		['sans filtre de salon', {}],
		['posté directement dans un salon choisi', { channelIds: ['fil'] }],
	])('devrait accepter un message %s même si le parent est introuvable', async (_, settings) => {
		getChannel.mockRejectedValue(new Error('Authorization: Bot T0KEN'));
		await expect(match(inThread, settings)).resolves.toStrictEqual(inThread);
		expect(logger.warn.mock.calls).toEqual([
			[
				'Discord event sent without parent_channel_id: could not find the parent of channel fil: Unexpected error while connecting to Discord',
			],
		]);
		const logged = inspect(logger.warn.mock.calls);
		expect(logged).not.toContain('T0KEN');
		expect(logged).not.toContain(message.content);
	});

	it('ne devrait pas chercher le parent d’un message déjà écarté', async () => {
		await expect(
			match({ ...inThread, author: { id: 'u', bot: true } }, { channelIds: ['c'] }),
		).resolves.toBeUndefined();
		await expect(match(inThread, { guildId: 'autre' })).resolves.toBeUndefined();
		expect(getChannel).not.toHaveBeenCalled();
	});
});
