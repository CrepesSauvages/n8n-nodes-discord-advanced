import { UserError, type INodeProperties } from 'n8n-workflow';
import { DiscordAdvancedTrigger } from '../../nodes/DiscordAdvancedTrigger/DiscordAdvancedTrigger.node';
import { EVENTS } from '../../nodes/DiscordAdvancedTrigger/events';
import { Hub } from '../../nodes/DiscordAdvancedTrigger/gateway/Hub';
import { eventOptions } from '../../nodes/DiscordAdvancedTrigger/properties';
import { readSettings } from '../../nodes/DiscordAdvancedTrigger/settings';
import {
	fakeLoadOptions,
	fakeTrigger,
	message,
	reaction,
	triggerSettings,
} from '../helpers/contexts';
import { FakeWebSocket } from '../helpers/FakeWebSocket';
import { HELLO, identify, READY, sockets, wait } from '../helpers/gateway';

const node = new DiscordAdvancedTrigger();
type Fake = ReturnType<typeof fakeTrigger>;

async function activate(fake: Fake) {
	const started = node.trigger.call(fake.context);
	await wait(0);
	const socket = sockets[sockets.length - 1];
	if (socket.sent.length === 0) {
		socket.receive(HELLO);
		socket.receive(READY);
	}
	const response = await started;
	await wait(0);
	return response;
}

async function refused(params: Record<string, unknown>, error: string) {
	const subscribe = vi.spyOn(Hub.prototype, 'subscribe');
	const started = node.trigger.call(fakeTrigger({ params }).context);
	await expect(started).rejects.toThrow(UserError);
	await expect(started).rejects.toThrow(error);
	expect(subscribe).not.toHaveBeenCalled();
}

async function dispatch(data: object, event = 'MESSAGE_CREATE') {
	sockets[sockets.length - 1].receive({ op: 0, t: event, s: 2, d: data });
	await wait(0);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal('WebSocket', FakeWebSocket);
});

afterEach(() => {
	delete (globalThis as Record<symbol, unknown>)[Symbol.for('n8n-nodes-discord-advanced.hubs')];
	sockets.length = 0;
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('DiscordAdvancedTrigger', () => {
	it.each(['trigger', 'manual'] as const)(
		"devrait s'abonner avec une clé propre au workflow, au node et au mode : %s",
		async (mode) => {
			const subscribe = vi.spyOn(Hub.prototype, 'subscribe');
			await activate(fakeTrigger({ mode }));
			expect(subscribe.mock.calls[0][0]).toMatchObject({
				key: `wf1:node1:${mode}`,
				manual: mode === 'manual',
				event: 'MESSAGE_CREATE',
			});
		},
	);

	it('devrait émettre avec le contexte au moment de l’événement', async () => {
		const fake = fakeTrigger();
		await activate(fake);
		const early = fake.emit.mockImplementation(() => {
			throw new Error('ancien emit');
		});
		fake.emit = vi.fn();
		// Un salon ordinaire : rien n'est ajouté à la sortie.
		const data = { ...message, channel_type: 0 };
		await dispatch(data);
		expect(early).not.toHaveBeenCalled();
		expect(fake.emit).toHaveBeenCalledWith([[{ json: data }]]);
	});

	it('devrait transmettre un échec définitif à emitError', async () => {
		const fake = fakeTrigger();
		await activate(fake);
		const early = fake.emitError;
		fake.emitError = vi.fn();
		sockets[0].serverClose(4004);
		await wait(0);
		expect(early).not.toHaveBeenCalled();
		expect(fake.emitError).toHaveBeenCalledWith(expect.any(UserError));
		expect(fake.emitError.mock.calls[0][0].message).toMatch('Discord rejected the bot token');
	});

	it('devrait fermer sans appel réseau et sans rejeter', async () => {
		const fake = fakeTrigger();
		const { closeFunction } = await activate(fake);
		const calls = fake.helpers.httpRequest.mock.calls.length;
		await expect(closeFunction?.()).resolves.toBeUndefined();
		expect(fake.helpers.httpRequest).toHaveBeenCalledTimes(calls);
		await dispatch(message);
		expect(fake.emit).not.toHaveBeenCalled();
	});

	it.each(['', '  \n', undefined])(
		'devrait refuser un credential sans token (%o)',
		async (token) => {
			const subscribe = vi.spyOn(Hub.prototype, 'subscribe');
			const fake = fakeTrigger();
			fake.getCredentials = async () => ({ botToken: token as string });
			const started = node.trigger.call(fake.context);
			await expect(started).rejects.toThrow(UserError);
			await expect(started).rejects.toThrow('The Discord credential has no bot token');
			expect(subscribe).not.toHaveBeenCalled();
		},
	);

	it('ne devrait demander le contenu que pour les messages', async () => {
		const subscribe = vi.spyOn(Hub.prototype, 'subscribe');
		await activate(fakeTrigger({ params: { event: 'reactionAdded', readContent: true } }));
		expect(subscribe.mock.calls[0][0].needsContent).toBe(false);
		expect(sockets[0].sent).toContainEqual(identify(1537));
	});

	it('devrait demander le contenu pour les messages, sauf si on ne le lit pas', async () => {
		const subscribe = vi.spyOn(Hub.prototype, 'subscribe');
		await activate(fakeTrigger());
		await activate(fakeTrigger({ params: { readContent: false }, workflowId: 'wf2' }));
		expect(subscribe.mock.calls.map(([s]) => s.needsContent)).toEqual([true, false]);
	});

	it('devrait ignorer un motif resté enregistré quand le contenu n’est pas lu', async () => {
		const fake = fakeTrigger({ params: { readContent: false, pattern: '^x' } });
		await activate(fake);
		await dispatch(message);
		expect(fake.emit).toHaveBeenCalledTimes(1);
	});

	it('devrait construire la liste des événements depuis EVENTS', () => {
		expect(eventOptions.map((o) => o.value)).toEqual(Object.keys(EVENTS));
	});

	it('devrait masquer les réglages inutiles à l’événement choisi', () => {
		const shown = (event: string) =>
			node.description.properties
				.filter((p: INodeProperties) => p.displayOptions?.show?.event?.includes(event) ?? true)
				.map((p) => p.name);
		const common = ['event', 'guildId', 'channelIds'];
		expect(shown('messageCreated')).toEqual([
			...common,
			'includeThreads',
			'ignoreBots',
			'includeSystem',
			'readContent',
			'pattern',
		]);
		expect(shown('reactionAdded')).toEqual([...common, 'includeThreads', 'ignoreBots', 'emoji']);
		expect(shown('reactionRemoved')).toEqual([
			...common,
			'includeThreads',
			'reactionRemovedNotice',
			'emoji',
		]);
		expect(shown('threadCreated')).toEqual(common);
	});

	it('devrait proposer « All Servers » en premier, dans le trigger seulement', async () => {
		const { context } = fakeLoadOptions('', [{ id: '1', name: 'Serveur' }]);
		expect(await node.methods.loadOptions.getGuilds.call(context)).toEqual([
			{ name: 'All Servers', value: 'all' },
			{ name: 'Serveur', value: '1' },
		]);
	});

	it.each([{}, { event: 'reactionRemoved' as const }])(
		'devrait lire tous les réglages quand n8n ne transmet pas les champs masqués (%o)',
		(params) => {
			expect(readSettings.call(fakeTrigger({ params }).context)).toEqual(triggerSettings(params));
		},
	);

	const notId = 'it must be a Discord ID, given as text';
	const notBoolean = 'it must be true or false';

	it.each([
		['serveur en nombre', 'Server Name or ID', notId, { guildId: 123 }],
		['serveur indéfini', 'Server Name or ID', notId, { guildId: undefined }],
		['serveur fait d’espaces', 'Server Name or ID', notId, { guildId: ' ' }],
		['serveur donné par son nom', 'Server Name or ID', notId, { guildId: 'Mon serveur' }],
		['salon en nombre', 'Channel Names or IDs', notId, { channelIds: [123] }],
		['salon vide', 'Channel Names or IDs', notId, { channelIds: [''] }],
		['salon donné par son nom', 'Channel Names or IDs', notId, { channelIds: '#general' }],
		['liste en JSON', 'Channel Names or IDs', notId, { channelIds: '["222","333"]' }],
		['virgule en trop', 'Channel Names or IDs', notId, { channelIds: '222,' }],
		['texte de salons vide', 'Channel Names or IDs', notId, { channelIds: '' }],
		['salons indéfinis', 'Channel Names or IDs', notId, { channelIds: undefined }],
		['emoji en nombre', 'Emoji', 'it must be text', { event: 'reactionAdded', emoji: 123 }],
		['motif en nombre', 'Message Pattern', 'it must be text', { pattern: 123 }],
		['fils indéfinis', 'Include Threads', notBoolean, { includeThreads: undefined }],
		['bots indéfinis', 'Ignore Bots', notBoolean, { ignoreBots: undefined }],
		['système en nombre', 'Include System Messages', notBoolean, { includeSystem: 0 }],
		['contenu indéfini', 'Read Message Content', notBoolean, { readContent: undefined }],
		['contenu en texte', 'Read Message Content', notBoolean, { readContent: 'false' }],
	])(
		'devrait refuser à l’activation un réglage inexploitable venu d’une expression : %s',
		async (_, field, requirement, params) => {
			await refused(params, `Invalid "${field}" setting: ${requirement}`);
		},
	);

	it('devrait refuser un serveur vide, que l’éditeur réécrit parfois tout seul', async () => {
		await refused({ guildId: '' }, 'Choose a server, or "All Servers"');
	});

	it('devrait refuser un serveur que n8n ne transmet pas', () => {
		const fake = fakeTrigger();
		fake.getNodeParameter = (_, fallback) => fallback;
		expect(() => readSettings.call(fake.context)).toThrow('Choose a server, or "All Servers"');
	});

	it.each(['toString', 'memberJoined', undefined])(
		'devrait refuser un événement inconnu (%o)',
		async (event) => {
			await refused({ event }, 'Unknown event: choose one from the list');
		},
	);

	it('devrait livrer les événements de tous les serveurs avec « All Servers »', async () => {
		const fake = fakeTrigger({ params: { guildId: 'all' } });
		await activate(fake);
		await dispatch({ ...message, id: 'm1', guild_id: '1' });
		await dispatch({ ...message, id: 'm2', guild_id: '2' });
		expect(fake.emit).toHaveBeenCalledTimes(2);
	});

	it('devrait accepter des salons donnés en texte par une expression', () => {
		const { context } = fakeTrigger({ params: { channelIds: '222, 333' } });
		expect(readSettings.call(context).channelIds).toEqual(['222', '333']);
	});

	it('devrait ouvrir une seule connexion pour un token collé avec des espaces', async () => {
		const first = fakeTrigger({ token: ' T0KEN\n' });
		const second = fakeTrigger({ workflowId: 'wf2' });
		await activate(first);
		await activate(second);
		expect(sockets).toHaveLength(1);
		await dispatch(message);
		expect(first.emit).toHaveBeenCalledTimes(1);
		expect(second.emit).toHaveBeenCalledTimes(1);
	});

	it('devrait chercher une seule fois le salon parent pour deux workflows', async () => {
		const params = { event: 'reactionAdded', channelIds: ['222'] };
		const fakes = [fakeTrigger({ params }), fakeTrigger({ params, workflowId: 'wf2' })];
		for (const fake of fakes) await activate(fake);
		await dispatch({ ...reaction, channel_id: '999' }, 'MESSAGE_REACTION_ADD');
		const lookups = fakes
			.flatMap((fake) => fake.helpers.httpRequest.mock.calls)
			.filter(([{ url }]) => url.endsWith('/channels/999'));
		expect(lookups).toHaveLength(1);
		for (const fake of fakes) {
			expect(fake.emit.mock.calls[0][0][0][0].json.parent_channel_id).toBe('222');
		}
	});
});
