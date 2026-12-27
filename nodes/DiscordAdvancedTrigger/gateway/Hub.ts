import { OperationalError, UserError, type IDataObject, type Logger } from 'n8n-workflow';
import { Intent } from '../../shared/constants';
import { checkContent } from './contentCheck';
import { GatewayConnection, type ConnectionOptions } from './GatewayConnection';
import { lowQuotaReason, safeReason, type HubApi } from './hubApi';
import { protect } from './protect';
import {
	DISALLOWED_INTENTS,
	SHARDING_REQUIRED,
	TOKEN_REJECTED,
	type FatalGatewayError,
} from './protocol';
import { SeenEvents } from './SeenEvents';

const BASE_INTENTS = Intent.GUILDS | Intent.GUILD_MESSAGES | Intent.GUILD_MESSAGE_REACTIONS;
const CONTENT_INTENTS = BASE_INTENTS | Intent.MESSAGE_CONTENT;

const CONNECT_TIMEOUT_MS = 12_000;
/** Republishing must not cost an IDENTIFY. */
const IDLE_MS = 30_000;
/** n8n retries a refused activation 4 to 5 times in 20 s, even after a `UserError`. */
const FAILURE_MEMORY_MS = 30_000;
const MANUAL_TEST_MS = 600_000;

const CONTENT_REFUSED =
	'The Message Content intent is not enabled for this bot. Enable it in the Discord Developer Portal (Bot > Privileged Gateway Intents), or turn off "Read Message Content". Then wait 30 seconds and publish the workflow again.';
const FATAL_MESSAGES: Record<number, string> = {
	[TOKEN_REJECTED]:
		'Discord rejected the bot token. Update the credential, wait 30 seconds, then publish the workflow again.',
	[SHARDING_REQUIRED]: 'This bot is in too many servers: sharding is not supported.',
};

export interface Subscriber {
	/** `${workflowId}:${nodeId}:${mode}` */
	key: string;
	manual: boolean;
	needsContent: boolean;
	api: HubApi;
	logger: Logger;
	/** Discord name, e.g. `MESSAGE_CREATE`. */
	event: string;
	dedupeKey(data: IDataObject): string | undefined;
	/** Returns the node output, or undefined if the event is filtered out. */
	match(data: IDataObject, botUserId: string): Promise<IDataObject | undefined>;
	deliver(output: IDataObject): void;
	fail(error: Error): void;
}

interface Member {
	subscriber: Subscriber;
	/** Present while `trigger()` waits for the connection. */
	pending?: { resolve(): void; reject(error: Error): void };
	/** True once n8n has wired up `emit` and `emitError`. */
	live: boolean;
	timer?: NodeJS.Timeout;
}

/** Shares one Discord connection between all the subscribers of the same bot. */
export class Hub {
	private readonly members = new Map<string, Member>();
	private readonly seen = new SeenEvents();
	private connection?: GatewayConnection;
	/** Intents the hub asks of the connection; 0 if it is stopped. */
	private intents = 0;
	private botUserId = '';
	/** A current subscriber, else the last one to leave: the connection still uses it for 30 s. */
	private contact!: Subscriber;
	private failure?: { message: string; until: number };
	private contentRefusedUntil = -Infinity;
	private idleTimer?: NodeJS.Timeout;

	constructor(
		private readonly token: string,
		private readonly onIdle: () => void,
		private readonly connect = (options: ConnectionOptions) => new GatewayConnection(options),
	) {}

	/** Resolves when the connection is ready; returns the leave function. */
	async subscribe(subscriber: Subscriber): Promise<() => void> {
		const now = performance.now();
		if (this.failure && now < this.failure.until) throw new UserError(this.failure.message);
		if (subscriber.needsContent && now < this.contentRefusedUntil) {
			throw new UserError(CONTENT_REFUSED);
		}
		const previous = this.members.get(subscriber.key);
		if (previous) {
			const { pending } = previous;
			this.remove(previous);
			pending?.reject(new OperationalError('This trigger was started again in the meantime'));
		}
		const member: Member = { subscriber, live: false };
		const ready = new Promise<void>((resolve, reject) => {
			member.pending = { resolve, reject };
		});
		// Registered before any await, otherwise the hub could close during the check.
		this.members.set(subscriber.key, member);
		this.contact = subscriber;
		clearTimeout(this.idleTimer);
		member.timer = setTimeout(() => {
			const cause = this.connection?.lastError ?? 'Discord has not opened the session yet';
			const message = `Could not connect to Discord within 12 seconds: ${cause}`;
			this.evict(member, new OperationalError(message));
		}, CONNECT_TIMEOUT_MS);
		void this.prepare(member);
		await ready;
		return () => this.remove(member);
	}

	private get asksContent(): boolean {
		return (this.intents & Intent.MESSAGE_CONTENT) !== 0;
	}

	/** Adding message content closes the ready or resuming session of already served subscribers. */
	private get wouldCutOthers(): boolean {
		return !this.asksContent && [...this.members.values()].some(({ pending }) => !pending);
	}

	private async prepare(member: Member): Promise<void> {
		const { needsContent, api, logger } = member.subscriber;
		if (needsContent && !this.asksContent) {
			const obstacle = await checkContent(api, logger);
			if (!member.pending) return;
			if (obstacle === 'token rejected') this.stop(FATAL_MESSAGES[TOKEN_REJECTED]);
			else if (obstacle) this.evict(member, new UserError(CONTENT_REFUSED));
			if (obstacle) return;
		}
		if (needsContent && this.wouldCutOthers) {
			// Discord must be able to open another session before this one is closed.
			const reason = await api.getGatewayBot().then(lowQuotaReason).catch(safeReason);
			if (!member.pending) return;
			if (reason && this.wouldCutOthers) {
				this.evict(member, new OperationalError(reason));
				return;
			}
		}
		this.request(needsContent ? CONTENT_INTENTS : BASE_INTENTS);
		if (this.connection?.ready) this.start(member);
	}

	/** Never removes an intent: that would cost a new session. */
	private request(intents: number): void {
		if ((this.intents & intents) === intents) return;
		this.intents = intents;
		if (this.connection) {
			this.connection.reidentify(intents);
			return;
		}
		this.connection = this.connect({
			token: this.token,
			intents,
			api: () => this.contact.api,
			logger: () => this.contact.logger,
			onReady: (userId) => this.handleReady(userId),
			onDispatch: (event, data) => this.distribute(event, data),
			onBlocked: (reason) => this.handleBlocked(reason),
			onFatal: (error) => this.handleFatal(error),
		});
		this.connection.open();
	}

	private handleReady(botUserId: string): void {
		this.botUserId = botUserId;
		for (const member of this.members.values()) {
			const served = this.asksContent || !member.subscriber.needsContent;
			if (member.pending && served) this.start(member);
		}
	}

	private start(member: Member): void {
		clearTimeout(member.timer);
		member.pending?.resolve();
		member.pending = undefined;
		// n8n only wires up `emit` once `trigger()` has finished.
		setImmediate(() => {
			member.live = true;
		});
		if (!member.subscriber.manual) return;
		// n8n does not always call the leave function of a test stopped while connecting.
		member.timer = setTimeout(
			() => this.evict(member, new UserError('No matching Discord event within 10 minutes')),
			MANUAL_TEST_MS,
		);
	}

	private handleBlocked(reason: string): void {
		for (const member of this.members.values()) {
			if (member.pending) this.evict(member, new OperationalError(reason));
		}
	}

	private handleFatal({ closeCode, message }: FatalGatewayError): void {
		if (closeCode !== DISALLOWED_INTENTS || !this.asksContent) {
			this.stop(FATAL_MESSAGES[closeCode] ?? message);
			return;
		}
		this.intents = 0;
		this.contentRefusedUntil = performance.now() + FAILURE_MEMORY_MS;
		for (const member of this.members.values()) {
			if (member.subscriber.needsContent) this.evict(member, new UserError(CONTENT_REFUSED));
		}
		if (this.members.size > 0) this.request(BASE_INTENTS);
		this.waitForIdle();
	}

	private stop(message: string): void {
		this.connection?.close(); // It is still alive if the check is what rejected the token.
		this.intents = 0;
		this.failure = { message, until: performance.now() + FAILURE_MEMORY_MS };
		for (const member of this.members.values()) this.evict(member, new UserError(message));
		this.waitForIdle();
	}

	private distribute(event: string, data: IDataObject): void {
		const targets = [...this.members.values()].filter(
			({ live, subscriber }) => live && subscriber.event === event,
		);
		if (targets.length === 0) return;
		const { subscriber } = targets[0];
		void protect(subscriber, () => {
			if (this.seen.isDuplicate(event, subscriber.dedupeKey(data))) return;
			for (const member of targets) {
				void protect(member.subscriber, async () => await this.deliver(member, data));
			}
		});
	}

	private async deliver(member: Member, data: IDataObject): Promise<void> {
		const { subscriber } = member;
		const output = await subscriber.match(data, this.botUserId);
		if (!output || this.members.get(subscriber.key) !== member) return;
		if (subscriber.manual) this.remove(member);
		subscriber.deliver(output);
	}

	/** Removes a subscriber the hub can no longer serve, and tells it. */
	private evict(member: Member, error: Error): void {
		const { subscriber, pending, live } = member;
		this.remove(member);
		if (pending) {
			pending.reject(error);
			return;
		}
		const fail = () => void protect(subscriber, () => subscriber.fail(error));
		if (live) fail();
		else setImmediate(fail);
	}

	private remove(member: Member): void {
		const { subscriber } = member;
		if (this.members.get(subscriber.key) !== member) return;
		this.members.delete(subscriber.key);
		clearTimeout(member.timer);
		member.pending = undefined;
		const [remaining] = this.members.values();
		this.contact = remaining?.subscriber ?? subscriber;
		this.waitForIdle();
	}

	private waitForIdle(): void {
		clearTimeout(this.idleTimer);
		if (this.members.size > 0) return;
		this.idleTimer = setTimeout(() => {
			this.connection?.close();
			this.connection = undefined;
			this.intents = 0;
			this.onIdle();
		}, IDLE_MS);
	}
}
