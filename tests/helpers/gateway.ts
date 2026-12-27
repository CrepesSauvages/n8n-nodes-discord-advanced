import { inspect } from 'node:util';
import { GatewayConnection } from '../../nodes/DiscordAdvancedTrigger/gateway/GatewayConnection';
import { fakeHubApi } from './contexts';
import { FakeWebSocket } from './FakeWebSocket';

export const HELLO = { op: 10, d: { heartbeat_interval: 40_000 } };
export const READY = {
	op: 0,
	t: 'READY',
	s: 1,
	d: { user: { id: 'bot' }, session_id: 'S', resume_gateway_url: 'wss://resume' },
};
export const RESUMED = { op: 0, t: 'RESUMED', s: 2, d: {} };
export const ACK = { op: 11 };
export const INITIAL_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
export const RESUME_URL = 'wss://resume/?v=10&encoding=json';
export const RESUME = { op: 6, d: { token: 'T0KEN', session_id: 'S', seq: 1 } };
export const TEN_MINUTES = 600_000;

export const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
export const events = {
	onReady: vi.fn(),
	onDispatch: vi.fn(),
	onBlocked: vi.fn(),
	onFatal: vi.fn(),
};
export const getGatewayBot = vi.fn();
export let connection: GatewayConnection;

export const sockets = FakeWebSocket.instances;
export const wait = async (ms: number) => await vi.advanceTimersByTimeAsync(ms);
export const quota = (remaining: number, reset_after = 0) => ({
	url: 'wss://gateway.discord.gg',
	session_start_limit: { remaining, reset_after },
});
export const identify = (intents = 1537) =>
	expect.objectContaining({ op: 2, d: expect.objectContaining({ intents }) });

/** Attend la n-ième socket, qui ne doit pas exister avant `delay`, et lui envoie HELLO. */
export async function nextSocket(delay: number) {
	const before = sockets.length;
	await wait(delay - 1);
	expect(sockets).toHaveLength(before);
	await wait(1);
	expect(sockets).toHaveLength(before + 1);
	const ws = sockets[before];
	ws.receive(HELLO);
	return ws;
}

export async function open() {
	connection.open();
	await wait(0);
	return sockets[0];
}

export async function openReady() {
	const ws = await open();
	ws.receive(HELLO);
	ws.receive(READY);
	return ws;
}

/** Installe une connexion et ses mocks, et vérifie après chaque test que le token n'est pas sorti. */
export function setupGateway() {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date('2026-12-27T10:00:00Z') });
		vi.stubGlobal('WebSocket', FakeWebSocket);
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		getGatewayBot.mockReset().mockResolvedValue(quota(1000));
		connection = new GatewayConnection({
			token: 'T0KEN',
			intents: 1537,
			api: () => fakeHubApi({ getGatewayBot }),
			logger: () => logger,
			...events,
		});
	});

	afterEach(() => {
		const visible = [logger, events].flatMap((mocks) =>
			Object.values(mocks).map((m) => m.mock.calls),
		);
		const output = inspect([visible, connection.lastError], { depth: 10 });
		connection.close();
		sockets.length = 0;
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		vi.resetAllMocks();
		expect(output).not.toContain('T0KEN');
	});
}
