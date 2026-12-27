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
		'should subscribe with a key specific to the workflow, node and mode: %s',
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

	it('should emit through the context as it is when the event arrives', async () => {
		const fake = fakeTrigger();
		await activate(fake);
		const early = fake.emit.mockImplementation(() => {
			throw new Error('old emit');
		});
		fake.emit = vi.fn();
		// An ordinary channel: nothing is added to the output.
		const data = { ...message, channel_type: 0 };
		await dispatch(data);
		expect(early).not.toHaveBeenCalled();
		expect(fake.emit).toHaveBeenCalledWith([[{ json: data }]]);
	});

	it('should pass a fatal failure to emitError', async () => {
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

	it('should close without any network call and without rejecting', async () => {
		const fake = fakeTrigger();
		const { closeFunction } = await activate(fake);
		const calls = fake.helpers.httpRequest.mock.calls.length;
		await expect(closeFunction?.()).resolves.toBeUndefined();
		expect(fake.helpers.httpRequest).toHaveBeenCalledTimes(calls);
		await dispatch(message);
		expect(fake.emit).not.toHaveBeenCalled();
	});

	it.each(['', '  \n', undefined])(
		'should reject a credential without a token (%o)',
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

	it('should request message content only for messages', async () => {
		const subscribe = vi.spyOn(Hub.prototype, 'subscribe');
		await activate(fakeTrigger({ params: { event: 'reactionAdded', readContent: true } }));
		expect(subscribe.mock.calls[0][0].needsContent).toBe(false);
		expect(sockets[0].sent).toContainEqual(identify(1537));
	});

	it('should request message content for messages, unless it is not read', async () => {
		const subscribe = vi.spyOn(Hub.prototype, 'subscribe');
		await activate(fakeTrigger());
		await activate(fakeTrigger({ params: { readContent: false }, workflowId: 'wf2' }));
		expect(subscribe.mock.calls.map(([s]) => s.needsContent)).toEqual([true, false]);
	});

	it('should ignore a leftover saved pattern when message content is not read', async () => {
		const fake = fakeTrigger({ params: { readContent: false, pattern: '^x' } });
		await activate(fake);
		await dispatch(message);
		expect(fake.emit).toHaveBeenCalledTimes(1);
	});

	it('should build the event list from EVENTS', () => {
		expect(eventOptions.map((o) => o.value)).toEqual(Object.keys(EVENTS));
	});

	it('should hide the settings that do not apply to the chosen event', () => {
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

	it('should offer "All Servers" first, in the trigger only', async () => {
		const { context } = fakeLoadOptions('', [{ id: '1', name: 'Server' }]);
		expect(await node.methods.loadOptions.getGuilds.call(context)).toEqual([
			{ name: 'All Servers', value: 'all' },
			{ name: 'Server', value: '1' },
		]);
	});

	it.each([{}, { event: 'reactionRemoved' as const }])(
		'should read all settings when n8n does not pass the hidden fields (%o)',
		(params) => {
			expect(readSettings.call(fakeTrigger({ params }).context)).toEqual(triggerSettings(params));
		},
	);

	const notId = 'it must be a Discord ID, given as text';
	const notBoolean = 'it must be true or false';

	it.each([
		['server as a number', 'Server Name or ID', notId, { guildId: 123 }],
		['server undefined', 'Server Name or ID', notId, { guildId: undefined }],
		['server made of whitespace', 'Server Name or ID', notId, { guildId: ' ' }],
		['server given by its name', 'Server Name or ID', notId, { guildId: 'My server' }],
		['channel as a number', 'Channel Names or IDs', notId, { channelIds: [123] }],
		['empty channel', 'Channel Names or IDs', notId, { channelIds: [''] }],
		['channel given by its name', 'Channel Names or IDs', notId, { channelIds: '#general' }],
		['list as JSON', 'Channel Names or IDs', notId, { channelIds: '["222","333"]' }],
		['extra comma', 'Channel Names or IDs', notId, { channelIds: '222,' }],
		['empty channels text', 'Channel Names or IDs', notId, { channelIds: '' }],
		['channels undefined', 'Channel Names or IDs', notId, { channelIds: undefined }],
		['emoji as a number', 'Emoji', 'it must be text', { event: 'reactionAdded', emoji: 123 }],
		['pattern as a number', 'Message Pattern', 'it must be text', { pattern: 123 }],
		['threads undefined', 'Include Threads', notBoolean, { includeThreads: undefined }],
		['bots undefined', 'Ignore Bots', notBoolean, { ignoreBots: undefined }],
		['system as a number', 'Include System Messages', notBoolean, { includeSystem: 0 }],
		['message content undefined', 'Read Message Content', notBoolean, { readContent: undefined }],
		['message content as text', 'Read Message Content', notBoolean, { readContent: 'false' }],
	])(
		'should reject at activation an unusable setting coming from an expression: %s',
		async (_, field, requirement, params) => {
			await refused(params, `Invalid "${field}" setting: ${requirement}`);
		},
	);

	it('should reject an empty server, which the editor sometimes rewrites on its own', async () => {
		await refused({ guildId: '' }, 'Choose a server, or "All Servers"');
	});

	it('should reject a server that n8n does not pass', () => {
		const fake = fakeTrigger();
		fake.getNodeParameter = (_, fallback) => fallback;
		expect(() => readSettings.call(fake.context)).toThrow('Choose a server, or "All Servers"');
	});

	it.each(['toString', 'memberJoined', undefined])(
		'should reject an unknown event (%o)',
		async (event) => {
			await refused({ event }, 'Unknown event: choose one from the list');
		},
	);

	it('should deliver the events of all servers with "All Servers"', async () => {
		const fake = fakeTrigger({ params: { guildId: 'all' } });
		await activate(fake);
		await dispatch({ ...message, id: 'm1', guild_id: '1' });
		await dispatch({ ...message, id: 'm2', guild_id: '2' });
		expect(fake.emit).toHaveBeenCalledTimes(2);
	});

	it('should accept channels given as text by an expression', () => {
		const { context } = fakeTrigger({ params: { channelIds: '222, 333' } });
		expect(readSettings.call(context).channelIds).toEqual(['222', '333']);
	});

	it('should open a single connection for a token pasted with surrounding whitespace', async () => {
		const first = fakeTrigger({ token: ' T0KEN\n' });
		const second = fakeTrigger({ workflowId: 'wf2' });
		await activate(first);
		await activate(second);
		expect(sockets).toHaveLength(1);
		await dispatch(message);
		expect(first.emit).toHaveBeenCalledTimes(1);
		expect(second.emit).toHaveBeenCalledTimes(1);
	});

	it('should look up the parent channel only once for two workflows', async () => {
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
