import { DiscordApiError } from '../../../nodes/shared/errors';
import type { FakeWebSocket } from '../../helpers/FakeWebSocket';
import {
	HELLO,
	READY,
	RESUMED,
	ACK,
	INITIAL_URL,
	RESUME_URL,
	RESUME,
	TEN_MINUTES,
	logger,
	events,
	getGatewayBot,
	connection,
	sockets,
	wait,
	quota,
	identify,
	nextSocket,
	open,
	openReady,
	setupGateway,
} from '../../helpers/gateway';

const ONE_DAY = 86_400_000;
const refusals: Array<[string, (ws: FakeWebSocket) => void]> = [
	['op 9 false', (ws) => ws.receive({ op: 9, d: false })],
	['une fermeture 4007', (ws) => ws.serverClose(4007)],
	['une fermeture 4009', (ws) => ws.serverClose(4009)],
];

setupGateway();

describe('GatewayConnection : reprise et identification', () => {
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
	it.each(refusals)(
		"devrait s'identifier à nouveau, 5 s après le premier IDENTIFY, après %s",
		async (_, cut) => {
			cut(await openReady());
			const fresh = await nextSocket(5000);
			expect(fresh.url).toBe(INITIAL_URL);
			fresh.receive({ op: 1, d: null });
			expect(fresh.sent).toEqual([identify(), { op: 1, d: null }]);
			expect(getGatewayBot).toHaveBeenCalledTimes(2);
		},
	);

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

	it.each(refusals)(
		'devrait oublier le long délai si la reprise est refusée par %s',
		async (_, refuse) => {
			(await openReady()).serverClose(1006);
			getGatewayBot.mockRejectedValue(new DiscordApiError('Network down', 0));
			for (const delay of [750, 1500, 3000, 6000, 12_000, 24_000, 48_000, 96_000]) {
				await wait(delay);
				sockets.at(-1)?.refuse();
			}
			getGatewayBot.mockResolvedValue(quota(1000));
			const resumed = await nextSocket(192_000);
			expect(resumed.sent).toEqual([RESUME]);
			refuse(resumed);
			const fresh = await nextSocket(750);
			expect(fresh.url).toBe(INITIAL_URL);
			expect(fresh.sent).toEqual([identify()]);
		},
	);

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

	it("devrait garder 5 s d'écart à chaque changement d'intents demandé", async () => {
		await openReady();
		for (const intents of [34305, 1537, 34305]) {
			connection.reidentify(intents);
			expect((await nextSocket(5000)).sent).toEqual([identify(intents)]);
		}
	});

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

	it('devrait attendre la remise à zéro du quota même si le logger lève', async () => {
		logger.warn.mockImplementation(() => {
			throw new Error('logger en panne');
		});
		getGatewayBot.mockResolvedValueOnce(quota(50, 3_600_000));
		await open();
		expect(events.onBlocked).toHaveBeenCalledTimes(1);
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

	// n8n vide le cache du paquet mis à jour : une connexion qui survit reçoit des erreurs d'une autre classe.
	it('devrait reconnaître les erreurs du module rechargé par une mise à jour', async () => {
		vi.resetModules();
		const { DiscordApiError: Reloaded } = await import('../../../nodes/shared/errors');
		expect(new Reloaded('', 0)).not.toBeInstanceOf(DiscordApiError);
		getGatewayBot.mockRejectedValue(new Reloaded('Service down', 503));
		await open();
		expect(connection.lastError).toBe('Service down');
		getGatewayBot.mockRejectedValue(new Reloaded('401: Unauthorized', 401));
		await wait(TEN_MINUTES);
		expect(events.onFatal.mock.calls).toEqual([[expect.objectContaining({ closeCode: 4004 })]]);
	});

	it('devrait les reconnaître aussi entre deux reprises', async () => {
		vi.resetModules();
		const { DiscordApiError: Reloaded } = await import('../../../nodes/shared/errors');
		(await openReady()).serverClose(1006);
		getGatewayBot.mockRejectedValue(new Reloaded('401: Unauthorized', 401));
		await wait(750);
		sockets.at(-1)?.refuse();
		await wait(TEN_MINUTES);
		expect(events.onFatal.mock.calls).toEqual([[expect.objectContaining({ closeCode: 4004 })]]);
		expect(sockets).toHaveLength(2);
	});
});
