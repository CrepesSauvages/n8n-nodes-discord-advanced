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
	['a 4007 close', (ws) => ws.serverClose(4007)],
	['a 4009 close', (ws) => ws.serverClose(4009)],
];

setupGateway();

describe('GatewayConnection: resume and identify', () => {
	it.each([
		['op 7', { op: 7, d: null }],
		['op 9 true', { op: 9, d: true }],
	])('should resume after %s', async (_, payload) => {
		const ws = await openReady();
		ws.receive(payload);
		expect(ws.closedWith).toBe(4900);
		const resumed = await nextSocket(750);
		expect(resumed.url).toBe(RESUME_URL);
		expect(resumed.sent).toEqual([RESUME]);
		expect(getGatewayBot).toHaveBeenCalledTimes(1);
	});

	// The exact 5,000 ms delay also checks the minimum spacing between two IDENTIFY.
	it.each(refusals)(
		'should identify again, 5 s after the first IDENTIFY, after %s',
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
		['before READY', async (ws) => ws],
		[
			'just after READY',
			async (ws) => {
				ws.receive(READY);
				return ws;
			},
		],
		[
			'on the resume following READY',
			async (ws) => {
				ws.receive(READY);
				ws.serverClose(4000);
				return await nextSocket(750);
			},
		],
		[
			'just after RESUMED',
			async (ws) => {
				ws.receive(READY);
				ws.serverClose(4000);
				const resumed = await nextSocket(750);
				resumed.receive(RESUMED);
				return resumed;
			},
		],
	])(
		'should space the IDENTIFY further and further apart if each session is refused %s',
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
		'should stay far from the quota over 24 h if each session dies after %i ms',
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

	it('should go back to a 5 s spacing after 10 min without IDENTIFY', async () => {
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

	it('should forget past failures after each successful resume', async () => {
		let ws = await openReady();
		for (let cut = 0; cut < 5; cut++) {
			ws.receive({ op: 7, d: null });
			ws = await nextSocket(750);
			expect(ws.sent).toEqual([{ ...RESUME, d: { ...RESUME.d, seq: cut ? 2 : 1 } }]);
			ws.receive(RESUMED);
		}
	});

	it('should give up resuming after 3 failures on its URL', async () => {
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

	it('should keep the session while the network is down', async () => {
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
		'should forget the long delay if the resume is refused by %s',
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

	it('should resume without waiting for the API if only the API is down', async () => {
		(await openReady()).serverClose(1006);
		getGatewayBot.mockRejectedValue(new DiscordApiError('Service down', 503));
		await wait(750);
		sockets.at(-1)?.refuse();
		const resumed = await nextSocket(1500);
		resumed.receive(RESUMED);
		expect(connection.ready).toBe(true);
	});

	it('should stop if the token is rejected between two resumes', async () => {
		(await openReady()).serverClose(1006);
		getGatewayBot.mockRejectedValue(new DiscordApiError('401: Unauthorized', 401, 0));
		await wait(750);
		sockets.at(-1)?.refuse();
		await wait(TEN_MINUTES);
		expect(events.onFatal).toHaveBeenCalledTimes(1);
		expect(events.onFatal.mock.calls[0][0].closeCode).toBe(4004);
		expect(sockets).toHaveLength(2);
	});

	it('should keep a 5 s spacing on every requested intent change', async () => {
		await openReady();
		for (const intents of [34305, 1537, 34305]) {
			connection.reidentify(intents);
			expect((await nextSocket(5000)).sent).toEqual([identify(intents)]);
		}
	});

	it('should retry endlessly with growing delays', async () => {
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

	it('should preserve the quota', async () => {
		getGatewayBot.mockResolvedValueOnce(quota(50, 3_600_000));
		await open();
		expect(events.onBlocked).toHaveBeenCalledTimes(1);
		expect(events.onBlocked.mock.calls[0][0]).toContain('2026-12-27T11:00:00.000Z');
		expect(connection.lastError).toBe(events.onBlocked.mock.calls[0][0]);
		expect((await nextSocket(3_600_000)).sent).toEqual([identify()]);
	});

	it('should wait for the quota reset even if the logger throws', async () => {
		logger.warn.mockImplementation(() => {
			throw new Error('broken logger');
		});
		getGatewayBot.mockResolvedValueOnce(quota(50, 3_600_000));
		await open();
		expect(events.onBlocked).toHaveBeenCalledTimes(1);
		expect((await nextSocket(3_600_000)).sent).toEqual([identify()]);
	});

	it('should not hammer /gateway/bot if the announced reset is immediate', async () => {
		getGatewayBot.mockResolvedValue(quota(50, 0));
		await open();
		await wait(749);
		expect(getGatewayBot).toHaveBeenCalledTimes(1);
		await wait(1);
		expect(getGatewayBot).toHaveBeenCalledTimes(2);
		expect(sockets).toHaveLength(0);
	});

	it('should go through with 51 connections left', async () => {
		getGatewayBot.mockResolvedValueOnce(quota(51, 3_600_000));
		const ws = await open();
		ws.receive(HELLO);
		expect(ws.sent).toEqual([identify()]);
		expect(events.onBlocked).not.toHaveBeenCalled();
	});

	// n8n empties the cache of the updated package: a surviving connection gets errors of another class.
	it('should recognize the errors of the module reloaded by an update', async () => {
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

	it('should also recognize them between two resumes', async () => {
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
