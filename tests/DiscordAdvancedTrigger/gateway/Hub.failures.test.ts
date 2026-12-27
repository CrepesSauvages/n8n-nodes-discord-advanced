import { inspect } from 'node:util';
import { OperationalError, UserError } from 'n8n-workflow';
import { Hub } from '../../../nodes/DiscordAdvancedTrigger/gateway/Hub';
import { DiscordApiError } from '../../../nodes/shared/errors';
import { fakeHubApi } from '../../helpers/contexts';
import { FakeWebSocket } from '../../helpers/FakeWebSocket';
import { HELLO, READY, identify } from '../../helpers/gateway';
import {
	activate,
	connect,
	connection,
	contentApi,
	failureOf,
	fakeSubscriber,
	hub,
	logger,
	onIdle,
	setupHub,
	wait,
} from '../../helpers/hub';

const TOKEN_TEXT =
	'Discord rejected the bot token. Update the credential, wait 30 seconds, then publish the workflow again.';
const CONTENT_TEXT =
	'The Message Content intent is not enabled for this bot. Enable it in the Discord Developer Portal (Bot > Privileged Gateway Intents), or turn off "Read Message Content". Then wait 30 seconds and publish the workflow again.';
const SHARDING_TEXT = 'This bot is in too many servers: sharding is not supported.';

const reader = (key: string, api = contentApi()) =>
	fakeSubscriber(key, { needsContent: true, api });
const rejectingApi = (error: Error) =>
	fakeHubApi({ getApplicationFlags: async () => await Promise.reject(error) });

function expectError(error: Error, type: typeof UserError | typeof OperationalError, text: string) {
	expect(error).toBeInstanceOf(type);
	expect(error.message).toBe(text);
}

setupHub();

describe('Hub sans connexion', () => {
	it('devrait échouer après 12 s, puis ne garder qu’un abonné au nouvel essai', async () => {
		const first = fakeSubscriber('a');
		const done = vi.fn();
		const failure = failureOf(first).finally(done);
		connection.lastError = 'getaddrinfo ENOTFOUND';
		await wait(11_999);
		expect(done).not.toHaveBeenCalled();
		await wait(1);
		expectError(
			await failure,
			OperationalError,
			'Could not connect to Discord within 12 seconds: getaddrinfo ENOTFOUND',
		);

		const second = fakeSubscriber('a');
		await activate(second);
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(first.deliver).not.toHaveBeenCalled();
		expect(second.deliver).toHaveBeenCalledTimes(1);
		expect(connect).toHaveBeenCalledTimes(1);
		await wait(12_000);
		expect(second.fail).not.toHaveBeenCalled();
	});

	it('devrait expliquer une attente sans cause connue', async () => {
		const failure = failureOf(fakeSubscriber('a'));
		await wait(12_000);
		expectError(
			await failure,
			OperationalError,
			'Could not connect to Discord within 12 seconds: Discord has not opened the session yet',
		);
	});

	it('devrait échouer tout de suite si le quota est bas, sans toucher aux workflows actifs', async () => {
		const active = fakeSubscriber('a');
		await activate(active);
		const failure = failureOf(reader('b'));
		await wait(0);
		connection.options.onBlocked(
			'Only 12 connections left: waiting until 2026-12-27T14:00:00.000Z',
		);
		expectError(
			await failure,
			OperationalError,
			'Only 12 connections left: waiting until 2026-12-27T14:00:00.000Z',
		);
		expect(active.fail).not.toHaveBeenCalled();
	});

	it("devrait faire échouer l'attente d'un abonné remplacé", async () => {
		const failure = failureOf(fakeSubscriber('a'));
		await activate(fakeSubscriber('a'));
		expect(await failure).toBeInstanceOf(OperationalError);
	});
});

describe('Hub et abonné en panne', () => {
	const broken = async () => await Promise.reject(new TypeError('message privé'));

	it.each([
		{ step: 'match', overrides: { match: broken } },
		{ step: 'match (synchrone)', overrides: { match: () => JSON.parse('message privé') } },
		{ step: 'deliver', overrides: { deliver: () => JSON.parse('message privé') } },
	])('devrait isoler un abonné dont $step lève', async ({ overrides }) => {
		const other = fakeSubscriber('b');
		await activate(fakeSubscriber('a', overrides));
		await activate(other);
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(other.deliver).toHaveBeenCalledTimes(1);
		expect(logger.error).toHaveBeenCalledTimes(1);
		expect(inspect(logger.error.mock.calls)).toMatch(/a:node:trigger.*(Type|Syntax)Error/);
		expect(inspect(logger.error.mock.calls)).not.toContain('privé');
	});

	it('devrait survivre à une clé de doublon qui lève et à un logger en panne', async () => {
		const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
		const explode = () => JSON.parse('message privé');
		const a = fakeSubscriber('a', { dedupeKey: explode, logger: { ...logger, error: explode } });
		await activate(a);
		expect(() => connection.dispatch({ id: '1' })).not.toThrow();
		await wait(0);
		expect(a.deliver).not.toHaveBeenCalled();
		expect(emitWarning).toHaveBeenCalledTimes(1);
		expect(inspect(emitWarning.mock.calls)).not.toContain('privé');
	});

	it('devrait prévenir tous les abonnés même si fail lève', async () => {
		const other = fakeSubscriber('b');
		await activate(fakeSubscriber('a', { fail: () => JSON.parse('') }));
		await activate(other);
		expect(() => connection.stop(4004)).not.toThrow();
		expect(other.fail).toHaveBeenCalledTimes(1);
		expect(logger.error).toHaveBeenCalledTimes(1);
	});
});

describe('Hub et contenu des messages', () => {
	it('devrait refuser le contenu sans toucher aux autres', async () => {
		const other = fakeSubscriber('a');
		await activate(other);
		expectError(await failureOf(reader('b', contentApi(1 << 17))), UserError, CONTENT_TEXT);
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(other.deliver).toHaveBeenCalledTimes(1);
		expect(connection.reidentify).not.toHaveBeenCalled();
		expect(connection.close).not.toHaveBeenCalled();
	});

	it.each([new DiscordApiError('Discord request failed', 503), new Error('ECONNRESET')])(
		'devrait demander le contenu quand même si la vérification échoue (%s)',
		async (error) => {
			await activate(reader('a', rejectingApi(error)));
			expect(connect.mock.calls[0][0].intents).toBe(34305);
		},
	);

	it('devrait se replier après 4014', async () => {
		const [plain, content] = [fakeSubscriber('a'), reader('b')];
		await activate(plain);
		await activate(content);
		connection.ready = false;
		const waiting = failureOf(reader('c'));
		connection.stop(4014);
		expectError(content.fail.mock.calls[0][0], UserError, CONTENT_TEXT);
		expect(content.fail).toHaveBeenCalledTimes(1);
		expectError(await waiting, UserError, CONTENT_TEXT);
		expect(connection.reidentify.mock.calls).toEqual([[34305], [1537]]);
		expect(connect).toHaveBeenCalledTimes(1);

		connection.becomeReady();
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(plain.fail).not.toHaveBeenCalled();
		expect(plain.deliver).toHaveBeenCalledTimes(1);
		expect(content.deliver).not.toHaveBeenCalled();
	});

	it('devrait mémoriser le refus du contenu 30 s, sans gêner les autres', async () => {
		const refused = failureOf(reader('a'));
		await wait(0);
		connection.stop(4014);
		expectError(await refused, UserError, CONTENT_TEXT);
		// Personne n'attend plus : une session coûterait un IDENTIFY pour rien.
		expect(connection.reidentify).not.toHaveBeenCalled();
		await wait(29_000);
		expectError(await failureOf(reader('a')), UserError, CONTENT_TEXT);
		expect(connection.reidentify).not.toHaveBeenCalled();
		await activate(fakeSubscriber('b'));
		expect(connection.reidentify.mock.calls).toEqual([[1537]]);
		await wait(2_000);
		await activate(reader('a'));
		expect(connection.reidentify.mock.calls).toEqual([[1537], [34305]]);
		expect(connect).toHaveBeenCalledTimes(1);
	});
});

describe('Hub après un arrêt définitif', () => {
	it.each([
		{ code: 4004, text: TOKEN_TEXT },
		{ code: 4011, text: SHARDING_TEXT },
		{ code: 4013, text: 'Discord closed the connection (code 4013)' },
		{ code: 4014, text: 'Discord closed the connection (code 4014)' },
	])('devrait tout arrêter sur $code sans contenu demandé', async ({ code, text }) => {
		const active = [fakeSubscriber('a'), fakeSubscriber('b')];
		for (const subscriber of active) await activate(subscriber);
		connection.ready = false;
		const waiting = failureOf(fakeSubscriber('c'));
		connection.stop(code);
		expectError(await waiting, UserError, text);
		for (const { fail } of active) {
			expect(fail).toHaveBeenCalledTimes(1);
			expectError(fail.mock.calls[0][0], UserError, text);
		}
		expect(connection.reidentify).not.toHaveBeenCalled();
	});

	it("devrait mémoriser l'échec 30 s", async () => {
		const failure = failureOf(fakeSubscriber('a'));
		connection.stop(4004);
		await failure;
		await wait(29_000);
		expectError(await failureOf(fakeSubscriber('a')), UserError, TOKEN_TEXT);
		expect(connect).toHaveBeenCalledTimes(1);
		await wait(2_000);
		expect(onIdle).toHaveBeenCalledTimes(1);
		await activate(fakeSubscriber('a'));
		expect(connect).toHaveBeenCalledTimes(2);
	});

	it.each([
		{ code: 4004, text: TOKEN_TEXT },
		{ code: 4014, text: CONTENT_TEXT },
	])('devrait mémoriser 30 s un $code reçu après le dernier départ', async ({ code, text }) => {
		const leave = await activate(reader('a'));
		leave();
		await wait(20_000);
		connection.stop(code);
		await wait(29_999);
		expect(onIdle).not.toHaveBeenCalled();
		expectError(await failureOf(reader('a')), UserError, text);
	});

	it('devrait traiter un token refusé à la vérification comme un 4004', async () => {
		const other = fakeSubscriber('a');
		await activate(other);
		// Simple objet : l'API d'un module rechargé a sa propre classe DiscordApiError.
		const api = rejectingApi(Object.assign(new Error('401: Unauthorized'), { status: 401 }));
		expectError(await failureOf(reader('b', api)), UserError, TOKEN_TEXT);
		expectError(other.fail.mock.calls[0][0], UserError, TOKEN_TEXT);
		expect(connection.close).toHaveBeenCalledTimes(1);
		await wait(29_000);
		expectError(await failureOf(fakeSubscriber('c')), UserError, TOKEN_TEXT);
		expect(connect).toHaveBeenCalledTimes(1);
	});

	it('devrait se replier avec la vraie connexion, 5 s après le refus', async () => {
		vi.stubGlobal('WebSocket', FakeWebSocket);
		const sockets = FakeWebSocket.instances;
		const realHub = new Hub('T0KEN', onIdle);
		const refused = realHub.subscribe(reader('a')).catch((error: Error) => error);
		const plain = realHub.subscribe(fakeSubscriber('b'));
		await wait(0);
		sockets[0].receive(HELLO);
		sockets[0].serverClose(4014);
		expectError((await refused) as Error, UserError, CONTENT_TEXT);
		await wait(4_999);
		expect(sockets).toHaveLength(1);
		await wait(1);
		sockets[1].receive(HELLO);
		sockets[1].receive(READY);
		(await plain)();
		await wait(30_000);
		expect(sockets[0].sent).toEqual([identify(34305)]);
		expect(sockets[1].sent[0]).toEqual(identify(1537));
		expect(sockets[1].closedWith).toBe(1000);
		expect(sockets).toHaveLength(2);
		sockets.length = 0;
		vi.unstubAllGlobals();
	});

	it("devrait attendre que n8n écoute avant d'annoncer l'arrêt", async () => {
		const a = fakeSubscriber('a');
		const started = hub.subscribe(a);
		connection.becomeReady();
		connection.stop(4004);
		await started;
		expect(a.fail).not.toHaveBeenCalled();
		await wait(0);
		expect(a.fail).toHaveBeenCalledTimes(1);
	});
});
