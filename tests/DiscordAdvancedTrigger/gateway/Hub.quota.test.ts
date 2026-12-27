import { OperationalError } from 'n8n-workflow';
import { Hub } from '../../../nodes/DiscordAdvancedTrigger/gateway/Hub';
import { ContentFlag } from '../../../nodes/shared/constants';
import { DiscordApiError } from '../../../nodes/shared/errors';
import { fakeHubApi } from '../../helpers/contexts';
import { FakeWebSocket } from '../../helpers/FakeWebSocket';
import {
	HELLO,
	READY,
	RESUME,
	RESUMED,
	getGatewayBot,
	identify,
	quota,
	sockets,
} from '../../helpers/gateway';
import { fakeSubscriber, onIdle, setupHub, wait } from '../../helpers/hub';

const TWENTY_HOURS = 72_000_000;
const LOW_QUOTA =
	'Only 50 Discord connections left for this bot: waiting until 2026-12-28T06:00:00.000Z so that Discord does not reset its token';
const UNKNOWN = 'Unexpected error while connecting to Discord';
const message = (id: string) => ({ op: 0, t: 'MESSAGE_CREATE', s: 2, d: { id } });

const api = fakeHubApi({
	getGatewayBot,
	getApplicationFlags: async () => ContentFlag.GATEWAY_MESSAGE_CONTENT_LIMITED,
});
let realHub: Hub;
let active: ReturnType<typeof fakeSubscriber>;
let leave: () => void;

/** Subscribes a workflow that reads message content; returns what is needed to track its wait. */
function addReader(target = realHub, key = 'b') {
	const reader = fakeSubscriber(key, { api, needsContent: true });
	const settled = vi.fn();
	target.subscribe(reader).then(settled, settled);
	return { reader, settled };
}

/** Holds the /gateway/bot response, once: the rest of the time, the quota is fine. */
function holdQuota() {
	let settle: { resolve(info: unknown): void; reject(error: Error): void };
	getGatewayBot.mockImplementationOnce(
		async () => await new Promise((resolve, reject) => (settle = { resolve, reject })),
	);
	return {
		low: () => settle.resolve(quota(50, TWENTY_HOURS)),
		fail: () => settle.reject(new DiscordApiError('Service down', 503)),
	};
}

function expectRefusal(settled: ReturnType<typeof vi.fn>, text: string) {
	expect(settled).toHaveBeenCalledTimes(1);
	expect(settled.mock.calls[0][0]).toBeInstanceOf(OperationalError);
	expect(settled.mock.calls[0][0].message).toBe(text);
}

setupHub();

// The real connection: the fake one would not show that a healthy session was closed.
beforeEach(async () => {
	vi.stubGlobal('WebSocket', FakeWebSocket);
	getGatewayBot.mockReset().mockResolvedValue(quota(1000));
	realHub = new Hub('T0KEN', onIdle);
	active = fakeSubscriber('a', { api });
	const started = realHub.subscribe(active);
	await wait(0);
	sockets[0].receive(HELLO);
	sockets[0].receive(READY);
	leave = await started;
	await wait(0);
});

afterEach(() => {
	sockets.length = 0;
	vi.unstubAllGlobals();
});

describe('Hub: adding message content to a session that serves other workflows', () => {
	it.each<[string, () => unknown, string]>([
		['the quota is low', () => getGatewayBot.mockResolvedValue(quota(50, TWENTY_HOURS)), LOW_QUOTA],
		[
			'the API is down',
			() => getGatewayBot.mockRejectedValue(new DiscordApiError('Service down', 503)),
			'Service down',
		],
		[
			'the error is unknown',
			() => getGatewayBot.mockRejectedValue(new Error('Authorization: Bot T0KEN')),
			UNKNOWN,
		],
		['the response is unreadable', () => getGatewayBot.mockResolvedValue({}), UNKNOWN],
	])(
		'should keep the session and refuse only the new subscriber if %s',
		async (_, arrange, text) => {
			arrange();
			const { settled } = addReader();
			await wait(0);
			expect(sockets[0].closedWith).toBeUndefined();
			expectRefusal(settled, text);
			sockets[0].receive(message('1'));
			await wait(10_000);
			expect(active.deliver.mock.calls).toEqual([[{ id: '1' }]]);
			expect(active.fail).not.toHaveBeenCalled();
			expect(sockets).toHaveLength(1);
		},
	);

	it('should also keep a session that is resuming', async () => {
		getGatewayBot.mockResolvedValue(quota(50, TWENTY_HOURS));
		sockets[0].serverClose(4000);
		const { settled } = addReader();
		await wait(1000);
		expect(sockets).toHaveLength(2);
		sockets[1].receive(HELLO);
		sockets[1].receive(RESUMED);
		expect(sockets[1].sent).toEqual([RESUME]);
		expectRefusal(settled, LOW_QUOTA);
		sockets[1].receive(message('1'));
		await wait(0);
		expect(active.deliver).toHaveBeenCalledTimes(1);
	});

	it('should keep the session if the quota only arrives after the 12 s', async () => {
		let answer: (info: unknown) => void = () => {};
		getGatewayBot.mockImplementation(
			async () => await new Promise((resolve) => (answer = resolve)),
		);
		const { reader, settled } = addReader();
		await wait(12_000);
		expect(settled).toHaveBeenCalledTimes(1);
		expect(settled.mock.calls[0][0]).toBeInstanceOf(OperationalError);
		answer(quota(50, TWENTY_HOURS));
		await wait(0);
		expect(reader.fail).not.toHaveBeenCalled();
		expect(sockets[0].closedWith).toBeUndefined();
	});

	it('should let the connection retry if there is no session to lose', async () => {
		getGatewayBot.mockRejectedValueOnce(new DiscordApiError('Service down', 503));
		const { settled } = addReader(new Hub('T0KEN', onIdle));
		await wait(1000);
		expect(settled).not.toHaveBeenCalled();
		sockets[1].receive(HELLO);
		sockets[1].receive(READY);
		await wait(0);
		expect(sockets[1].sent).toEqual([identify(34305)]);
		expect(settled).toHaveBeenCalledWith(expect.any(Function));
	});

	it('should change session if the quota allows it', async () => {
		getGatewayBot.mockResolvedValue(quota(51, TWENTY_HOURS));
		const { settled } = addReader();
		await wait(5000);
		expect(sockets[0].closedWith).toBe(1000);
		sockets[1].receive(HELLO);
		sockets[1].receive({ ...READY, d: { ...READY.d, session_id: 'S2' } });
		await wait(0);
		expect(sockets[1].sent).toEqual([identify(34305)]);
		expect(settled).toHaveBeenCalledWith(expect.any(Function));
		sockets[1].receive(message('1'));
		await wait(0);
		expect(active.deliver).toHaveBeenCalledTimes(1);

		// Republished: the session already has message content, the quota no longer matters.
		getGatewayBot.mockResolvedValue(quota(50, TWENTY_HOURS));
		const again = addReader();
		await wait(0);
		expect(again.settled).toHaveBeenCalledWith(expect.any(Function));
		expect(sockets).toHaveLength(2);
	});

	it('should let the connection retry if the other workflow is still waiting for its first session', async () => {
		const target = new Hub('T0KEN', onIdle);
		const plain = target.subscribe(fakeSubscriber('a', { api }));
		await wait(0);
		getGatewayBot.mockRejectedValueOnce(new DiscordApiError('Service down', 503));
		const { settled } = addReader(target);
		await wait(1000);
		expect(settled).not.toHaveBeenCalled();
		sockets[2].receive(HELLO);
		sockets[2].receive(READY);
		await expect(plain).resolves.toBeTypeOf('function');
		expect(sockets[2].sent).toEqual([identify(34305)]);
		expect(settled).toHaveBeenCalledWith(expect.any(Function));
	});

	it('should let the connection retry if the hub has no subscriber left', async () => {
		leave();
		getGatewayBot.mockRejectedValueOnce(new DiscordApiError('Service down', 503));
		const { settled } = addReader();
		await wait(6000); // 5 s between two IDENTIFY, then at most 1 s before the new try.
		expect(settled).not.toHaveBeenCalled();
		sockets[1].receive(HELLO);
		sockets[1].receive(READY);
		await wait(0);
		expect(sockets[1].sent).toEqual([identify(34305)]);
		expect(settled).toHaveBeenCalledWith(expect.any(Function));
	});

	it.each(['low', 'fail'] as const)(
		'should accept a reader if another got message content while waiting for the quota (%s)',
		async (outcome) => {
			const read = holdQuota();
			const slow = addReader();
			await wait(0);
			const quick = addReader(realHub, 'c'); // Its quota is fine: the hub changes session.
			await wait(0);
			expect(sockets[0].closedWith).toBe(1000);
			read[outcome]();
			await wait(5000);
			sockets[1].receive(HELLO);
			sockets[1].receive(READY);
			await wait(0);
			expect(slow.settled).toHaveBeenCalledWith(expect.any(Function));
			expect(quick.settled).toHaveBeenCalledWith(expect.any(Function));
			expect(sockets[1].sent).toEqual([identify(34305)]);
			expect(sockets).toHaveLength(2);
		},
	);

	it('should accept the reader if the other workflow leaves while waiting for the quota', async () => {
		const read = holdQuota();
		const { settled } = addReader();
		await wait(0);
		leave();
		read.fail();
		await wait(5000);
		sockets[1].receive(HELLO);
		sockets[1].receive(READY);
		await wait(0);
		expect(settled).toHaveBeenCalledWith(expect.any(Function));
	});
});
