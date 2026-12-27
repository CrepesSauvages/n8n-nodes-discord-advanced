import { OperationalError, UserError, type IDataObject, type Logger } from 'n8n-workflow';
import { ContentFlag, Intent } from '../../shared/constants';
import { GatewayConnection, type ConnectionOptions } from './GatewayConnection';
import { lowQuotaReason, safeReason, type HubApi } from './hubApi';
import {
	DISALLOWED_INTENTS,
	SHARDING_REQUIRED,
	TOKEN_REJECTED,
	type FatalGatewayError,
} from './protocol';

const BASE_INTENTS = Intent.GUILDS | Intent.GUILD_MESSAGES | Intent.GUILD_MESSAGE_REACTIONS;
const CONTENT_INTENTS = BASE_INTENTS | Intent.MESSAGE_CONTENT;
const CONTENT_FLAGS =
	ContentFlag.GATEWAY_MESSAGE_CONTENT | ContentFlag.GATEWAY_MESSAGE_CONTENT_LIMITED;

const CONNECT_TIMEOUT_MS = 12_000;
/** Une republication ne doit pas coûter un IDENTIFY. */
const IDLE_MS = 30_000;
/** n8n relance 4 à 5 fois en 20 s une activation refusée, même après une `UserError`. */
const FAILURE_MEMORY_MS = 30_000;
const MANUAL_TEST_MS = 600_000;
const MAX_SEEN_EVENTS = 1000;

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
	/** Nom Discord, ex. `MESSAGE_CREATE`. */
	event: string;
	dedupeKey(data: IDataObject): string | undefined;
	/** Rend la sortie du node, ou undefined si l'événement est filtré. */
	match(data: IDataObject, botUserId: string): Promise<IDataObject | undefined>;
	deliver(output: IDataObject): void;
	fail(error: Error): void;
}

interface Member {
	subscriber: Subscriber;
	/** Présent tant que `trigger()` attend la connexion. */
	pending?: { resolve(): void; reject(error: Error): void };
	/** Vrai une fois que n8n a branché `emit` et `emitError`. */
	live: boolean;
	timer?: NodeJS.Timeout;
}

/** Partage une connexion Discord entre tous les abonnés d'un même bot. */
export class Hub {
	private readonly members = new Map<string, Member>();
	private readonly seen = new Set<string>();
	private connection?: GatewayConnection;
	/** Intents demandés à la connexion ; 0 si elle est arrêtée. */
	private intents = 0;
	private botUserId = '';
	/** Un abonné présent, sinon le dernier parti : la connexion s'en sert encore 30 s. */
	private contact!: Subscriber;
	private failure?: { message: string; until: number };
	private contentRefusedUntil = -Infinity;
	private idleTimer?: NodeJS.Timeout;

	constructor(
		private readonly token: string,
		private readonly onIdle: () => void,
		private readonly connect = (options: ConnectionOptions) => new GatewayConnection(options),
	) {}

	/** Se résout quand la connexion est prête ; rend la fonction de départ. */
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
		// Inscrit avant toute attente, sinon le hub pourrait se fermer pendant la vérification.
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

	private async prepare(member: Member): Promise<void> {
		const { needsContent } = member.subscriber;
		if (needsContent && !this.asksContent) await this.checkContent(member);
		if (needsContent && !this.asksContent && this.intents !== 0) await this.checkQuota(member);
		if (!member.pending) return;
		this.request(needsContent ? CONTENT_INTENTS : BASE_INTENTS);
		if (this.connection?.ready) this.start(member);
	}

	private async checkContent(member: Member): Promise<void> {
		try {
			const flags = await member.subscriber.api.getApplicationFlags();
			if (!member.pending || (flags & CONTENT_FLAGS) !== 0) return;
			this.evict(member, new UserError(CONTENT_REFUSED));
		} catch (error) {
			// Pas d'instanceof : après une mise à jour du paquet, l'erreur vient d'un module rechargé.
			// Une autre panne ne prouve rien : si l'intent manque, Discord fermera avec 4014.
			if (member.pending && error.status === 401) this.stop(FATAL_MESSAGES[TOKEN_REJECTED]);
		}
	}

	/** Changer d'intents ferme la session des autres : Discord doit d'abord pouvoir en ouvrir une. */
	private async checkQuota(member: Member): Promise<void> {
		const { api } = member.subscriber;
		const reason = await api.getGatewayBot().then(lowQuotaReason).catch(safeReason);
		if (reason && member.pending) this.evict(member, new OperationalError(reason));
	}

	/** Ne retire jamais un intent : cela coûterait une nouvelle session. */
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
		// n8n ne branche `emit` qu'une fois `trigger()` terminé.
		setImmediate(() => {
			member.live = true;
		});
		if (!member.subscriber.manual) return;
		// n8n n'appelle pas toujours la fonction de départ d'un test arrêté pendant la connexion.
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
		this.connection?.close(); // Elle vit encore si c'est la vérification qui a refusé le token.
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
		void this.protect(subscriber, () => {
			if (this.isDuplicate(event, subscriber.dedupeKey(data))) return;
			for (const member of targets) {
				void this.protect(member.subscriber, async () => await this.deliver(member, data));
			}
		});
	}

	private isDuplicate(event: string, id: string | undefined): boolean {
		if (id === undefined) return false;
		// Un fil a le même identifiant que le message sous lequel il est ouvert.
		const key = `${event}:${id}`;
		if (this.seen.has(key)) return true;
		this.seen.add(key);
		const [oldest] = this.seen;
		if (this.seen.size > MAX_SEEN_EVENTS) this.seen.delete(oldest);
		return false;
	}

	private async deliver(member: Member, data: IDataObject): Promise<void> {
		const { subscriber } = member;
		const output = await subscriber.match(data, this.botUserId);
		if (!output || this.members.get(subscriber.key) !== member) return;
		if (subscriber.manual) this.remove(member);
		subscriber.deliver(output);
	}

	/** Retire un abonné que le hub ne peut plus servir, et l'en informe. */
	private evict(member: Member, error: Error): void {
		const { subscriber, pending, live } = member;
		this.remove(member);
		if (pending) {
			pending.reject(error);
			return;
		}
		const fail = () => void this.protect(subscriber, () => subscriber.fail(error));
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

	/** Un abonné ou un logger en panne ne doit atteindre ni les autres, ni le processus de n8n. */
	private async protect(subscriber: Subscriber, action: () => unknown): Promise<void> {
		try {
			await action();
		} catch (error) {
			try {
				// Le message de l'erreur pourrait citer un contenu : seul son type est loggé.
				subscriber.logger.error(
					`Discord trigger ${subscriber.key} failed on ${subscriber.event} (${error.name})`,
				);
			} catch {
				process.emitWarning(`Discord trigger ${subscriber.key} failed and could not log it`);
			}
		}
	}
}
