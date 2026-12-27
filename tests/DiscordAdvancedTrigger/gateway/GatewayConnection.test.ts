import { inspect } from 'node:util';
import { FatalGatewayError } from '../../../nodes/DiscordAdvancedTrigger/gateway/GatewayConnection';
import { DiscordApiError } from '../../../nodes/shared/errors';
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

setupGateway();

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

	it("devrait oublier l'accusé manquant de la socket précédente", async () => {
		const ws = await openReady();
		await wait(20_000);
		expect(ws.sent.at(-1)).toEqual({ op: 1, d: 1 });
		ws.receive({ op: 7, d: null });
		const resumed = await nextSocket(750);
		await wait(20_000);
		expect(resumed.closedWith).toBeUndefined();
		expect(resumed.sent).toEqual([RESUME, { op: 1, d: 1 }]);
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

	it("devrait changer d'intents sur la même connexion", async () => {
		const ws = await openReady();
		connection.reidentify(34305);
		expect(ws.closedWith).toBe(1000);
		const fresh = await nextSocket(5000);
		expect(getGatewayBot).toHaveBeenCalledTimes(2);
		expect(fresh.url).toBe(INITIAL_URL);
		expect(fresh.sent).toEqual([identify(34305)]);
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
		['sans HELLO en 30 s', false, 30_000, '30 seconds'],
		['après HELLO, au battement sans accusé', true, 60_000, 'heartbeats'],
	])('devrait repartir si Discord reste muet %s', async (_, hello, delay, reason) => {
		const ws = await open();
		if (hello) ws.receive(HELLO);
		await wait(delay - 1);
		expect(ws.closedWith).toBeUndefined();
		await wait(1);
		expect(ws.closedWith).toBe(4900);
		expect(connection.lastError).toContain(reason);
		expect((await nextSocket(750)).sent).toEqual([identify()]);
	});

	it('devrait patienter si Discord tarde à ouvrir la session', async () => {
		const ws = await open();
		ws.receive(HELLO);
		for (let elapsed = 0; elapsed < TEN_MINUTES; elapsed += 40_000) {
			await wait(40_000);
			ws.receive(ACK);
		}
		expect(connection.ready).toBe(false);
		ws.receive(READY);
		expect(events.onReady.mock.calls).toEqual([['bot']]);
		expect(ws.closedWith).toBeUndefined();
		expect(sockets).toHaveLength(1);
		expect(ws.sent).toEqual([identify(), ...Array(15).fill({ op: 1, d: null })]);
	});

	it.each<[string, number, () => Promise<unknown>]>([
		['une attente', 1, async () => (await openReady()).serverClose(1006)],
		["l'ouverture de la socket", 1, open],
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

	it.each([
		['MESSAGE_CREATE', { op: 0, t: 'MESSAGE_CREATE', s: 2, d: {} }],
		['op 10', { op: 10, d: null }],
	])('devrait signaler une erreur de notre code en traitant %s', async (name, payload) => {
		const ws = await openReady();
		events.onDispatch.mockImplementation(() => {
			throw new TypeError('CONTENU');
		});
		ws.receive(payload);
		expect(logger.error.mock.calls).toEqual([[`Failed to handle ${name} (TypeError)`]]);
		expect(logger.warn).not.toHaveBeenCalled();
		expect(connection.ready).toBe(true);
	});

	it('devrait continuer si le logger lève', async () => {
		for (const log of Object.values(logger)) {
			log.mockImplementation(() => {
				throw new Error('logger en panne');
			});
		}
		const ws = await openReady();
		expect(events.onReady).toHaveBeenCalledTimes(1);
		expect(connection.lastError).toBe('Could not log: Discord connection ready');
		ws.receive('CONTENU{');
		ws.receive({ op: 7, d: null });
		const resumed = await nextSocket(750);
		expect(resumed.sent).toEqual([RESUME]);
		resumed.serverClose(4004);
		expect(events.onFatal).toHaveBeenCalledTimes(1);
		expect(connection.lastError).toBe('Discord closed the connection (code 4004)');
	});

	// La même vérification suit chaque test (setupGateway) ; ici, l'erreur brute le contient.
	it('ne devrait jamais logger le token', async () => {
		getGatewayBot.mockRejectedValueOnce(new Error('Authorization: Bot T0KEN'));
		await open();
		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(inspect(logger.warn.mock.calls)).not.toContain('T0KEN');
		expect(connection.lastError).toBeTruthy();
		expect(connection.lastError).not.toContain('T0KEN');
	});
});
