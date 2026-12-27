import { inspect } from 'node:util';
import type { IDataObject } from 'n8n-workflow';
import {
	FatalGatewayError,
	type ConnectionOptions,
	type GatewayConnection,
} from '../../nodes/DiscordAdvancedTrigger/gateway/GatewayConnection';
import { Hub, type Subscriber } from '../../nodes/DiscordAdvancedTrigger/gateway/Hub';
import { ContentFlag } from '../../nodes/shared/constants';
import { fakeHubApi } from './contexts';

/** Comme la vraie : chaque ouverture ou fermeture met fin à l'état prêt, et `ready` précède `onReady`. */
export class FakeConnection {
	ready = false;
	lastError?: string;
	readonly open = vi.fn(() => this.drop());
	readonly reidentify = vi.fn<(intents: number) => void>(() => this.drop());
	readonly close = vi.fn(() => this.drop());

	constructor(readonly options: ConnectionOptions) {}

	becomeReady() {
		this.ready = true;
		this.lastError = undefined;
		this.options.onReady('bot');
	}

	dispatch(data: IDataObject, event = 'MESSAGE_CREATE') {
		this.options.onDispatch(event, data);
	}

	stop(code: number) {
		this.drop();
		this.lastError = `Discord closed the connection (code ${code})`;
		this.options.onFatal(new FatalGatewayError(this.lastError, code));
	}

	private drop() {
		this.ready = false;
	}
}

export const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
export const onIdle = vi.fn();
export const connect = vi.fn((options: ConnectionOptions) => {
	connection = new FakeConnection(options);
	return connection as unknown as GatewayConnection;
});
export let connection: FakeConnection;
export let hub: Hub;

export const wait = async (ms: number) => await vi.advanceTimersByTimeAsync(ms);
export const contentApi = (flags: number = ContentFlag.GATEWAY_MESSAGE_CONTENT_LIMITED) =>
	fakeHubApi({ getApplicationFlags: vi.fn(async () => flags) });

export function fakeSubscriber(key: string, overrides: Partial<Subscriber> = {}) {
	return {
		key: `${key}:node:trigger`,
		manual: false,
		needsContent: false,
		api: contentApi(),
		logger,
		event: 'MESSAGE_CREATE',
		dedupeKey: (data: IDataObject) => data.id as string | undefined,
		match: async (data: IDataObject): Promise<IDataObject | undefined> => data,
		...overrides,
		deliver: vi.fn<Subscriber['deliver']>(overrides.deliver),
		fail: vi.fn<Subscriber['fail']>(overrides.fail),
	};
}

/** Abonne, rend la connexion prête si elle ne l'est pas, et passe le moment où n8n branche `emit`. */
export async function activate(subscriber: Subscriber) {
	const started = hub.subscribe(subscriber);
	await wait(0);
	if (!connection.ready) connection.becomeReady();
	const leave = await started;
	await wait(0);
	return leave;
}

/** Rend l'erreur d'un abonnement qui doit échouer, sans laisser de rejet sans suite. */
export const failureOf = async (subscriber: Subscriber): Promise<Error> =>
	await hub.subscribe(subscriber).then(
		() => new Error("L'abonnement a réussi"),
		(error: Error) => error,
	);

export function setupHub() {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date('2026-12-27T10:00:00Z') });
		hub = new Hub('T0KEN', onIdle, connect);
	});

	afterEach(() => {
		const output = inspect(Object.values(logger).map((mock) => mock.mock.calls));
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.clearAllMocks();
		expect(output).not.toContain('T0KEN');
	});
}
