import { inspect } from 'node:util';
import {
	FatalGatewayError,
	GatewayConnection,
} from '../../../nodes/DiscordAdvancedTrigger/gateway/GatewayConnection';
import { DiscordApiError } from '../../../nodes/shared/errors';
import { fakeHubApi } from '../../helpers/contexts';
import { FakeWebSocket } from '../../helpers/FakeWebSocket';

const HELLO = { op: 10, d: { heartbeat_interval: 40_000 } };
const READY = {
	op: 0,
	t: 'READY',
	s: 1,
	d: { user: { id: 'bot' }, session_id: 'S', resume_gateway_url: 'wss://resume' },
};
const RESUMED = { op: 0, t: 'RESUMED', s: 2, d: {} };
const ACK = { op: 11 };
const INITIAL_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
const RESUME_URL = 'wss://resume/?v=10&encoding=json';
const RESUME = { op: 6, d: { token: 'T0KEN', session_id: 'S', seq: 1 } };
const TEN_MINUTES = 600_000;
const ONE_DAY = 86_400_000;

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const events = { onReady: vi.fn(), onDispatch: vi.fn(), onBlocked: vi.fn(), onFatal: vi.fn() };
const getGatewayBot = vi.fn();
let connection: GatewayConnection;

const sockets = FakeWebSocket.instances;
const wait = async (ms: number) => await vi.advanceTimersByTimeAsync(ms);
const quota = (remaining: number, reset_after = 0) => ({
	url: 'wss://gateway.discord.gg',
	session_start_limit: { remaining, reset_after },
});
const identify = (intents = 1537) =>
	expect.objectContaining({ op: 2, d: expect.objectContaining({ intents }) });

/** Attend la n-ième socket, qui ne doit pas exister avant `delay`, et lui envoie HELLO. */
async function nextSocket(delay: number) {
	const before = sockets.length;
	await wait(delay - 1);
	expect(sockets).toHaveLength(before);
	await wait(1);
	expect(sockets).toHaveLength(before + 1);
	const ws = sockets[before];
	ws.receive(HELLO);
	return ws;
}

async function open() {
	connection.open();
	await wait(0);
	return sockets[0];
}

async function openReady() {
	const ws = await open();
	ws.receive(HELLO);
	ws.receive(READY);
	return ws;
}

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
	vi.clearAllMocks();
	expect(output).not.toContain('T0KEN');
});

describe('GatewayConnection', () => {
	it("devrait s'identifier avec le token et les intents", async () => {
		const ws = await open();
		expect(ws.sent).toEqual([]);
		ws.receive(HELLO);
		const properties = {
			os: 'linux',
			browser: 'n8n-nodes-discord-advanced',
			device: 'n8n-nodes-discord-advanced',
		};
		expect(ws.url).toBe(INITIAL_URL);
		expect(ws.sent[0]).toMatchObject({ op: 2, d: { token: 'T0KEN', intents: 1537, properties } });
	});

	it('devrait signaler la connexion prête puis transmettre les événements', async () => {
		const ws = await open();
		ws.receive(HELLO);
		expect(connection.ready).toBe(false);
		ws.receive(READY);
		expect(connection.ready).toBe(true);
		expect(events.onReady.mock.calls).toEqual([['bot']]);
		ws.receive({ op: 0, t: 'MESSAGE_CREATE', s: 2, d: { id: '5' } });
		expect(events.onDispatch.mock.calls).toEqual([['MESSAGE_CREATE', { id: '5' }]]);
	});

	it("devrait battre une première fois après l'intervalle × hasard", async () => {
		const ws = await open();
		ws.receive(HELLO);
		await wait(19_999);
		expect(ws.sent).toHaveLength(1);
		await wait(1);
		expect(ws.sent.slice(1)).toEqual([{ op: 1, d: null }]);
		ws.receive(ACK);
		ws.receive(READY);
		await wait(39_999);
		expect(ws.sent).toHaveLength(2);
		await wait(1);
		expect(ws.sent.slice(2)).toEqual([{ op: 1, d: 1 }]);
		ws.receive(ACK);
		ws.receive({ op: 0, t: 'MESSAGE_CREATE', s: 5, d: {} });
		await wait(40_000);
		expect(ws.sent.slice(3)).toEqual([{ op: 1, d: 5 }]);
	});

	it('devrait répondre tout de suite à une demande de battement', async () => {
		const ws = await openReady();
		ws.receive({ op: 1, d: null });
		expect(ws.sent.slice(1)).toEqual([{ op: 1, d: 1 }]);
	});

	it('devrait reprendre si un battement reste sans accusé', async () => {
		const ws = await openReady();
		await wait(59_999);
		expect(ws.closedWith).toBeUndefined();
		await wait(1);
		expect(ws.closedWith).toBe(4900);
		expect(connection.ready).toBe(false);
		const resumed = await nextSocket(750);
		expect(resumed.url).toBe(RESUME_URL);
		expect(resumed.sent).toEqual([RESUME]);
		resumed.receive(RESUMED);
		expect(events.onReady.mock.calls).toEqual([['bot'], ['bot']]);
		expect(connection.ready).toBe(true);
		expect(connection.lastError).toBeUndefined();
	});

	it("devrait ignorer les événements tardifs d'une ancienne socket", async () => {
		const old = await openReady();
		old.receive({ op: 7 });
		const resumed = await nextSocket(750);
		resumed.receive(RESUMED);
		old.receive({ op: 0, t: 'MESSAGE_CREATE', s: 9, d: {} });
		old.serverClose(4014);
		await wait(15_000);
		expect(events.onDispatch).not.toHaveBeenCalled();
		expect(events.onFatal).not.toHaveBeenCalled();
		expect(connection.ready).toBe(true);
		expect(sockets).toHaveLength(2);
	});

	it.each([
		['op 7', { op: 7, d: null }],
		['op 9 true', { op: 9, d: true }],
	])('devrait reprendre après %s', async (_, payload) => {
		const ws = await openReady();
		ws.receive(payload);
		expect(ws.closedWith).toBe(4900);
		const resumed = await nextSocket(750);
		expect(resumed.url).toBe(RESUME_URL);
		expect(resumed.sent).toEqual([RESUME]);
		expect(getGatewayBot).toHaveBeenCalledTimes(1);
	});

	// Le délai exact de 5 000 ms vérifie aussi l'écart minimal entre deux IDENTIFY.
	it.each<[string, (ws: FakeWebSocket) => void]>([
		['op 9 false', (ws) => ws.receive({ op: 9, d: false })],
		['une fermeture 4007', (ws) => ws.serverClose(4007)],
		['une fermeture 4009', (ws) => ws.serverClose(4009)],
	])("devrait s'identifier à nouveau, 5 s après le premier IDENTIFY, après %s", async (_, cut) => {
		cut(await openReady());
		const fresh = await nextSocket(5000);
		expect(fresh.url).toBe(INITIAL_URL);
		fresh.receive({ op: 1, d: null });
		expect(fresh.sent).toEqual([identify(), { op: 1, d: null }]);
		expect(getGatewayBot).toHaveBeenCalledTimes(2);
	});

	it.each<[string, (ws: FakeWebSocket) => Promise<FakeWebSocket>]>([
		['avant READY', async (ws) => ws],
		[
			'juste après READY',
			async (ws) => {
				ws.receive(READY);
				return ws;
			},
		],
		[
			'à la reprise qui suit READY',
			async (ws) => {
				ws.receive(READY);
				ws.serverClose(4000);
				return await nextSocket(750);
			},
		],
		[
			'juste après RESUMED',
			async (ws) => {
				ws.receive(READY);
				ws.serverClose(4000);
				const resumed = await nextSocket(750);
				resumed.receive(RESUMED);
				return resumed;
			},
		],
	])(
		'devrait espacer de plus en plus les IDENTIFY si chaque session est refusée %s',
		async (_, reach) => {
			let ws = await open();
			ws.receive(HELLO);
			for (const gap of [5000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]) {
				const next = performance.now() + gap;
				(await reach(ws)).receive({ op: 9, d: false });
				ws = await nextSocket(next - performance.now());
				expect(ws.sent).toEqual([identify()]);
			}
		},
	);

	it.each([0, 60_000, 290_000, 610_000])(
		'devrait rester loin du quota sur 24 h si chaque session meurt après %i ms',
		async (life) => {
			await open();
			while (performance.now() < ONE_DAY) {
				const ws = sockets[sockets.length - 1];
				ws.receive({ op: 10, d: { heartbeat_interval: ONE_DAY } });
				ws.receive(READY);
				await wait(life);
				ws.receive({ op: 9, d: false });
				await vi.advanceTimersToNextTimerAsync();
			}
			expect(sockets.length).toBeGreaterThan(100);
			expect(sockets.length).toBeLessThan(400);
		},
	);

	it("devrait revenir à 5 s d'écart après 10 min sans IDENTIFY", async () => {
		let ws = await openReady();
		for (const gap of [5000, 10_000]) {
			ws.receive({ op: 9, d: false });
			ws = await nextSocket(gap);
			ws.receive(READY);
		}
		for (let elapsed = 0; elapsed <= TEN_MINUTES; elapsed += 40_000) {
			await wait(40_000);
			ws.receive(ACK);
		}
		ws.receive({ op: 9, d: false });
		ws = await nextSocket(750);
		ws.receive(READY);
		ws.receive({ op: 9, d: false });
		expect((await nextSocket(5000)).sent).toEqual([identify()]);
	});

	it('devrait oublier les échecs passés après chaque reprise réussie', async () => {
		let ws = await openReady();
		for (let cut = 0; cut < 5; cut++) {
			ws.receive({ op: 7, d: null });
			ws = await nextSocket(750);
			expect(ws.sent).toEqual([{ ...RESUME, d: { ...RESUME.d, seq: cut ? 2 : 1 } }]);
			ws.receive(RESUMED);
		}
	});

	it('devrait abandonner la reprise après 3 échecs sur son URL', async () => {
		(await openReady()).serverClose(1006);
		for (const delay of [750, 1500, 3000]) {
			await wait(delay);
			expect(sockets.at(-1)?.url).toBe(RESUME_URL);
			sockets.at(-1)?.refuse();
		}
		const fresh = await nextSocket(6000);
		expect(sockets).toHaveLength(5);
		expect(fresh.url).toBe(INITIAL_URL);
		expect(fresh.sent).toEqual([identify()]);
	});

	it('devrait garder la session tant que le réseau est coupé', async () => {
		(await openReady()).serverClose(1006);
		getGatewayBot.mockRejectedValue(new DiscordApiError('Network down', 0));
		for (const delay of [750, 1500, 3000, 6000, 12_000]) {
			await wait(delay);
			sockets.at(-1)?.refuse();
		}
		getGatewayBot.mockResolvedValue(quota(1000));
		const resumed = await nextSocket(24_000);
		expect(resumed.url).toBe(RESUME_URL);
		expect(resumed.sent).toEqual([RESUME]);
		expect(sockets.slice(1).map(({ url }) => url)).toEqual(Array(6).fill(RESUME_URL));
	});

	it("devrait s'identifier sans long délai si la reprise est refusée après une longue coupure", async () => {
		(await openReady()).serverClose(1006);
		getGatewayBot.mockRejectedValue(new DiscordApiError('Network down', 0));
		for (const delay of [750, 1500, 3000, 6000, 12_000, 24_000, 48_000, 96_000]) {
			await wait(delay);
			sockets.at(-1)?.refuse();
		}
		getGatewayBot.mockResolvedValue(quota(1000));
		const resumed = await nextSocket(192_000);
		expect(resumed.sent).toEqual([RESUME]);
		resumed.receive({ op: 9, d: false });
		const fresh = await nextSocket(750);
		expect(fresh.url).toBe(INITIAL_URL);
		expect(fresh.sent).toEqual([identify()]);
	});

	it("devrait reprendre sans attendre l'API si elle seule est en panne", async () => {
		(await openReady()).serverClose(1006);
		getGatewayBot.mockRejectedValue(new DiscordApiError('Service down', 503));
		await wait(750);
		sockets.at(-1)?.refuse();
		const resumed = await nextSocket(1500);
		resumed.receive(RESUMED);
		expect(connection.ready).toBe(true);
	});

	it("devrait s'arrêter si le token est refusé entre deux reprises", async () => {
		(await openReady()).serverClose(1006);
		getGatewayBot.mockRejectedValue(new DiscordApiError('401: Unauthorized', 401, 0));
		await wait(750);
		sockets.at(-1)?.refuse();
		await wait(TEN_MINUTES);
		expect(events.onFatal).toHaveBeenCalledTimes(1);
		expect(events.onFatal.mock.calls[0][0].closeCode).toBe(4004);
		expect(sockets).toHaveLength(2);
	});

	it("devrait changer d'intents sur la même connexion", async () => {
		const ws = await openReady();
		connection.reidentify(34305);
		expect(ws.closedWith).toBe(1000);
		const fresh = await nextSocket(5000);
		expect(getGatewayBot).toHaveBeenCalledTimes(2);
		expect(fresh.url).toBe(INITIAL_URL);
		expect(fresh.sent).toEqual([identify(34305)]);
	});

	it("devrait garder 5 s d'écart à chaque changement d'intents demandé", async () => {
		await openReady();
		for (const intents of [34305, 1537, 34305]) {
			connection.reidentify(intents);
			expect((await nextSocket(5000)).sent).toEqual([identify(intents)]);
		}
	});

	it('devrait repartir après un 4014, même depuis onFatal', async () => {
		events.onFatal.mockImplementationOnce(() => connection.reidentify(1537));
		connection.reidentify(34305);
		await wait(0);
		sockets[0].receive(HELLO);
		sockets[0].serverClose(4014);
		expect(events.onFatal).toHaveBeenCalledTimes(1);
		const fresh = await nextSocket(5000);
		expect(fresh.sent).toEqual([identify(1537)]);
		fresh.receive(READY);
		expect(connection.ready).toBe(true);
	});

	it.each([4004, 4010, 4011, 4012, 4013, 4014])(
		"devrait s'arrêter sur le code définitif %i",
		async (code) => {
			(await openReady()).serverClose(code);
			await wait(TEN_MINUTES);
			expect(events.onFatal).toHaveBeenCalledTimes(1);
			const [error] = events.onFatal.mock.calls[0];
			expect(error).toBeInstanceOf(FatalGatewayError);
			expect(error.closeCode).toBe(code);
			expect(connection.ready).toBe(false);
			expect(sockets).toHaveLength(1);
		},
	);

	it('devrait réessayer sans fin en espaçant', async () => {
		await open();
		const growing = [750, 1500, 3000, 6000, 12_000, 24_000, 48_000, 96_000, 192_000];
		for (const delay of [...growing, ...Array<number>(21).fill(225_000)]) {
			sockets.at(-1)?.refuse();
			await wait(delay - 1);
			const before = sockets.length;
			await wait(1);
			expect(sockets).toHaveLength(before + 1);
		}
		expect(sockets).toHaveLength(31);
		expect(events.onFatal).not.toHaveBeenCalled();
	});

	it('devrait préserver le quota', async () => {
		getGatewayBot.mockResolvedValueOnce(quota(50, 3_600_000));
		await open();
		expect(events.onBlocked).toHaveBeenCalledTimes(1);
		expect(events.onBlocked.mock.calls[0][0]).toContain('2026-12-27T11:00:00.000Z');
		expect(connection.lastError).toBe(events.onBlocked.mock.calls[0][0]);
		expect((await nextSocket(3_600_000)).sent).toEqual([identify()]);
	});

	it('ne devrait pas marteler /gateway/bot si la remise à zéro annoncée est immédiate', async () => {
		getGatewayBot.mockResolvedValue(quota(50, 0));
		await open();
		await wait(749);
		expect(getGatewayBot).toHaveBeenCalledTimes(1);
		await wait(1);
		expect(getGatewayBot).toHaveBeenCalledTimes(2);
		expect(sockets).toHaveLength(0);
	});

	it('devrait passer avec 51 connexions restantes', async () => {
		getGatewayBot.mockResolvedValueOnce(quota(51, 3_600_000));
		const ws = await open();
		ws.receive(HELLO);
		expect(ws.sent).toEqual([identify()]);
		expect(events.onBlocked).not.toHaveBeenCalled();
	});

	it('devrait réessayer si /gateway/bot échoue', async () => {
		getGatewayBot.mockRejectedValueOnce(new DiscordApiError('Service down', 503));
		await open();
		expect(connection.lastError).toBe('Service down');
		expect((await nextSocket(750)).sent).toEqual([identify()]);
	});

	it("devrait s'arrêter si le token est refusé avant la connexion", async () => {
		getGatewayBot.mockRejectedValue(new DiscordApiError('401: Unauthorized', 401, 0));
		await open();
		await wait(TEN_MINUTES);
		expect(events.onFatal).toHaveBeenCalledTimes(1);
		expect(events.onFatal.mock.calls[0][0].closeCode).toBe(4004);
		expect(getGatewayBot).toHaveBeenCalledTimes(1);
		expect(sockets).toHaveLength(0);
	});

	it.each([
		['sans HELLO', false],
		['après HELLO', true],
	])('devrait repartir si Discord reste muet %s', async (_, hello) => {
		const ws = await open();
		if (hello) ws.receive(HELLO);
		await wait(29_999);
		expect(ws.closedWith).toBeUndefined();
		await wait(1);
		expect(ws.closedWith).toBe(4900);
		expect(connection.lastError).toContain('30 seconds');
		expect((await nextSocket(750)).sent).toEqual([identify()]);
	});

	it.each<[string, number, () => Promise<unknown>]>([
		['une attente', 1, async () => (await openReady()).serverClose(1006)],
		['une connexion active', 1, openReady],
		[
			'la lecture de /gateway/bot',
			1,
			async () => {
				getGatewayBot.mockImplementationOnce(async () => {
					await new Promise((resolve) => setImmediate(resolve));
					return quota(1000);
				});
				connection.open();
				await vi.advanceTimersToNextTimerAsync();
			},
		],
		[
			'la lecture de /gateway/bot entre deux reprises, même si elle finit par un 401',
			2,
			async () => {
				(await openReady()).serverClose(1006);
				await wait(750);
				sockets.at(-1)?.refuse();
				getGatewayBot.mockImplementationOnce(async () => {
					await new Promise((resolve) => setImmediate(resolve));
					throw new DiscordApiError('401: Unauthorized', 401, 0);
				});
				await vi.advanceTimersToNextTimerAsync();
			},
		],
	])('ne devrait plus rien faire après close() pendant %s', async (_, reads, reach) => {
		await reach();
		expect(getGatewayBot).toHaveBeenCalledTimes(reads);
		const before = sockets.length;
		connection.close();
		await wait(TEN_MINUTES);
		expect(vi.getTimerCount()).toBe(0);
		expect(sockets).toHaveLength(before);
		expect(connection.ready).toBe(false);
		expect(events.onFatal).not.toHaveBeenCalled();
	});

	it('devrait ignorer un payload illisible sans logger son contenu', async () => {
		const ws = await openReady();
		ws.receive('CONTENU{');
		ws.receive('null');
		expect(logger.warn).toHaveBeenCalledTimes(2);
		expect(inspect(logger.warn.mock.calls)).not.toContain('CONTENU');
		ws.receive({ op: 0, t: 'MESSAGE_CREATE', s: 2, d: {} });
		expect(events.onDispatch).toHaveBeenCalledTimes(1);
	});

	// La même vérification suit chaque test de ce fichier (afterEach) ; ici, l'erreur brute le contient.
	it('ne devrait jamais logger le token', async () => {
		getGatewayBot.mockRejectedValueOnce(new Error('Authorization: Bot T0KEN'));
		await open();
		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(inspect(logger.warn.mock.calls)).not.toContain('T0KEN');
		expect(connection.lastError).toBeTruthy();
		expect(connection.lastError).not.toContain('T0KEN');
	});
});
