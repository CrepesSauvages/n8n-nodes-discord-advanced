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

/** Abonne un workflow qui lit le contenu et rend de quoi suivre son attente. */
function addReader(target = realHub, key = 'b') {
	const reader = fakeSubscriber(key, { api, needsContent: true });
	const settled = vi.fn();
	target.subscribe(reader).then(settled, settled);
	return { reader, settled };
}

/** Retient la réponse de /gateway/bot, une fois : le reste du temps, le quota est bon. */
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

// La vraie connexion : la fausse ne montrerait pas qu'une session saine a été fermée.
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

describe("Hub : ajout du contenu à une session qui sert d'autres workflows", () => {
	it.each<[string, () => unknown, string]>([
		['le quota est bas', () => getGatewayBot.mockResolvedValue(quota(50, TWENTY_HOURS)), LOW_QUOTA],
		[
			"l'API est en panne",
			() => getGatewayBot.mockRejectedValue(new DiscordApiError('Service down', 503)),
			'Service down',
		],
		[
			"l'erreur est inconnue",
			() => getGatewayBot.mockRejectedValue(new Error('Authorization: Bot T0KEN')),
			UNKNOWN,
		],
		['la réponse est illisible', () => getGatewayBot.mockResolvedValue({}), UNKNOWN],
	])('devrait garder la session et ne refuser que le nouveau si %s', async (_, arrange, text) => {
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
	});

	it('devrait garder aussi une session en cours de reprise', async () => {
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

	it("devrait garder la session si le quota n'arrive qu'après les 12 s", async () => {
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

	it("devrait laisser la connexion réessayer s'il n'y a pas de session à perdre", async () => {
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

	it('devrait changer de session si le quota le permet', async () => {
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

		// Republié : la session a déjà le contenu, le quota ne compte plus.
		getGatewayBot.mockResolvedValue(quota(50, TWENTY_HOURS));
		const again = addReader();
		await wait(0);
		expect(again.settled).toHaveBeenCalledWith(expect.any(Function));
		expect(sockets).toHaveLength(2);
	});

	it("devrait laisser la connexion réessayer si l'autre workflow attend encore la première", async () => {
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

	it("devrait laisser la connexion réessayer si le hub n'a plus d'abonné", async () => {
		leave();
		getGatewayBot.mockRejectedValueOnce(new DiscordApiError('Service down', 503));
		const { settled } = addReader();
		await wait(6000); // 5 s entre deux IDENTIFY, puis au plus 1 s avant le nouvel essai.
		expect(settled).not.toHaveBeenCalled();
		sockets[1].receive(HELLO);
		sockets[1].receive(READY);
		await wait(0);
		expect(sockets[1].sent).toEqual([identify(34305)]);
		expect(settled).toHaveBeenCalledWith(expect.any(Function));
	});

	it.each(['low', 'fail'] as const)(
		"devrait accepter un lecteur si un autre a obtenu le contenu pendant l'attente du quota (%s)",
		async (outcome) => {
			const read = holdQuota();
			const slow = addReader();
			await wait(0);
			const quick = addReader(realHub, 'c'); // Son quota est bon : le hub change de session.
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

	it("devrait accepter le lecteur si l'autre workflow part pendant l'attente du quota", async () => {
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
