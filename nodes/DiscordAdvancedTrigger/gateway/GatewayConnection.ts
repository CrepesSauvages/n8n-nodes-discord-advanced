import type { IDataObject, Logger } from 'n8n-workflow';
import { FATAL_CLOSE_CODES } from '../../shared/constants';
import { DiscordApiError } from '../../shared/errors';
import type { GatewayBotInfo, HubApi } from './hubApi';
import {
	FatalGatewayError,
	NORMAL_CLOSE,
	Op,
	RESUMABLE_CLOSE,
	SESSION_ENDED,
	SESSION_LOST_CODES,
	TOKEN_REJECTED,
	type GatewayPayload,
} from './protocol';

export { FatalGatewayError };

const HELLO_TIMEOUT_MS = 30_000;
const IDENTIFY_SPACING_MS = 5_000;
/** Plus long que l'écart maximal, sinon une boucle passerait pour une session qui tient. */
const STABLE_SESSION_MS = 600_000;
const MAX_BACKOFF_MS = 300_000;
const MAX_RESUME_ATTEMPTS = 3;
/** Discord réinitialise le token quand le quota d'IDENTIFY est épuisé. */
const QUOTA_RESERVE = 50;
const CLIENT_NAME = 'n8n-nodes-discord-advanced';

export interface ConnectionOptions {
	token: string;
	intents: number;
	api: () => HubApi;
	logger: () => Logger;
	/** Appelé après READY et après RESUMED. */
	onReady(userId: string): void;
	onDispatch(event: string, data: IDataObject): void;
	/** Quota bas : les activations en attente doivent échouer. */
	onBlocked(reason: string): void;
	/** La connexion s'est arrêtée d'elle-même. */
	onFatal(error: FatalGatewayError): void;
}

export class GatewayConnection {
	lastError?: string;
	private isReady = false;
	private intents: number;
	private socket?: WebSocket;
	/** Change à chaque coupure : ce qui vient d'une génération passée est ignoré. */
	private generation = 0;
	private session?: { id: string; url: string };
	private userId = '';
	private seq: number | null = null;
	private acknowledged = true;
	private failures = 0;
	private resumeAttempts = 0;
	private lastIdentifyAt = -Infinity;
	/** Double à chaque IDENTIFY : `failures` repart de zéro à READY et n'arrête pas une boucle. */
	private identifySpacing = IDENTIFY_SPACING_MS;
	private reconnectTimer?: NodeJS.Timeout;
	private helloTimer?: NodeJS.Timeout;
	private heartbeatTimer?: NodeJS.Timeout;

	constructor(private readonly options: ConnectionOptions) {
		this.intents = options.intents;
	}

	get ready(): boolean {
		return this.isReady;
	}

	open(): void {
		this.reidentify(this.intents);
	}

	reidentify(intents: number): void {
		this.close();
		this.intents = intents;
		this.identifySpacing = IDENTIFY_SPACING_MS;
		this.schedule(0);
	}

	close(): void {
		this.session = undefined;
		this.drop(NORMAL_CLOSE);
	}

	/** N'attend pas l'événement `close` : Node ne l'émet pas tant que Discord ne répond pas. */
	private drop(code: number): void {
		this.generation++;
		clearTimeout(this.reconnectTimer);
		clearTimeout(this.helloTimer);
		clearTimeout(this.heartbeatTimer);
		this.isReady = false;
		this.socket?.close(code);
		this.socket = undefined;
	}

	/** Seul endroit qui décide de la suite d'une coupure : s'arrêter, reprendre ou s'identifier. */
	private recover(reason: string, code = RESUMABLE_CLOSE): void {
		this.drop(RESUMABLE_CLOSE);
		this.lastError = reason;
		if (FATAL_CLOSE_CODES.includes(code)) {
			this.options.onFatal(new FatalGatewayError(reason, code));
			this.log('error', `Discord connection stopped: ${reason}`);
			return;
		}
		const sessionLost = SESSION_LOST_CODES.includes(code);
		if (sessionLost) this.failures = 0; // Discord répond : `identifySpacing` suffit.
		if (sessionLost || this.resumeAttempts >= MAX_RESUME_ATTEMPTS) this.session = undefined;
		this.schedule(this.nextBackoff());
		this.log('warn', `Discord connection lost, reconnecting: ${reason}`);
	}

	private nextBackoff(): number {
		return Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.failures++) * (0.5 + Math.random() / 2);
	}

	private schedule(delay: number): void {
		// Horloge monotone : un réglage de l'heure système ne doit pas fausser l'écart.
		const spacing = this.session
			? 0
			: this.lastIdentifyAt + this.identifySpacing - performance.now();
		this.reconnectTimer = setTimeout(() => void this.connect(), Math.max(delay, spacing));
	}

	private async connect(): Promise<void> {
		const generation = this.generation;
		try {
			if (this.session) {
				const counts = this.resumeAttempts === 0 || (await this.isApiUp(generation));
				if (generation !== this.generation) return;
				if (counts) this.resumeAttempts++;
				this.openSocket(this.session.url);
				return;
			}
			const { url, session_start_limit: limit } = await this.options.api().getGatewayBot();
			if (generation !== this.generation) return;
			if (limit.remaining <= QUOTA_RESERVE) {
				this.waitForQuota(limit);
				return;
			}
			this.seq = null;
			this.openSocket(url);
		} catch (error) {
			if (generation !== this.generation) return;
			// Le message d'une autre erreur pourrait contenir le token.
			const known = error instanceof DiscordApiError ? error : undefined;
			this.recover(
				known?.message ?? 'Unexpected error while connecting to Discord',
				known?.status === 401 ? TOKEN_REJECTED : undefined,
			);
		}
	}

	/** Si l'API ne répond pas non plus, l'URL de reprise n'est pas en cause : la session est gardée. */
	private async isApiUp(generation: number): Promise<boolean> {
		try {
			await this.options.api().getGatewayBot();
			return true;
		} catch (error) {
			const rejected = error instanceof DiscordApiError && error.status === 401;
			if (rejected && generation === this.generation) this.recover(error.message, TOKEN_REJECTED);
			return false;
		}
	}

	private waitForQuota(limit: GatewayBotInfo['session_start_limit']): void {
		const resetAt = new Date(Date.now() + limit.reset_after).toISOString();
		const reason = `Only ${limit.remaining} Discord connections left for this bot: waiting until ${resetAt} so that Discord does not reset its token`;
		this.lastError = reason;
		this.schedule(Math.max(limit.reset_after, this.nextBackoff()));
		this.options.onBlocked(reason);
		this.log('warn', reason);
	}

	private openSocket(url: string): void {
		const generation = this.generation;
		const socket = new WebSocket(`${url}/?v=10&encoding=json`);
		this.socket = socket;
		this.helloTimer = setTimeout(
			() => this.recover('Discord did not complete the connection within 30 seconds'),
			HELLO_TIMEOUT_MS,
		);
		socket.addEventListener('message', ({ data }) => {
			if (generation === this.generation) this.read(String(data));
		});
		socket.addEventListener('close', ({ code }) => {
			if (generation !== this.generation) return;
			this.socket = undefined;
			this.recover(`Discord closed the connection (code ${code})`, code);
		});
	}

	private read(data: string): void {
		let payload: GatewayPayload;
		try {
			// Décomposer ici range `null`, du JSON valide, parmi les payloads illisibles.
			const { op, d, s, t } = JSON.parse(data) as GatewayPayload;
			payload = { op, d, s, t };
		} catch (error) {
			// Le message d'une erreur JSON cite le payload : seul son type est loggé.
			this.log('warn', `Could not process a Discord payload (${error.name})`);
			return;
		}
		try {
			this.receive(payload);
		} catch (error) {
			// L'erreur vient de notre code ; son message pourrait citer un contenu.
			const name = payload.t ?? `op ${payload.op}`;
			this.log('error', `Failed to handle ${name} (${error.name})`);
		}
	}

	private receive({ op, d, s, t }: GatewayPayload): void {
		if (typeof s === 'number') this.seq = s;
		switch (op) {
			case Op.DISPATCH:
				this.dispatch(t as string, d as IDataObject);
				break;
			case Op.HEARTBEAT:
				this.send(Op.HEARTBEAT, this.seq);
				break;
			case Op.RECONNECT:
				this.recover('Discord asked to reconnect');
				break;
			case Op.INVALID_SESSION:
				this.recover('Discord reported an invalid session', d === true ? undefined : SESSION_ENDED);
				break;
			case Op.HELLO:
				this.greet((d as { heartbeat_interval: number }).heartbeat_interval);
				break;
			case Op.HEARTBEAT_ACK:
				this.acknowledged = true;
				break;
		}
	}

	private greet(interval: number): void {
		// Discord peut tarder à ouvrir la session : les battements suffisent à surveiller la suite.
		clearTimeout(this.helloTimer);
		this.acknowledged = true;
		this.heartbeatTimer = setTimeout(() => this.beat(interval), interval * Math.random());
		const { token } = this.options;
		if (this.session) {
			this.send(Op.RESUME, { token, session_id: this.session.id, seq: this.seq });
			return;
		}
		const now = performance.now();
		this.identifySpacing =
			now - this.lastIdentifyAt > STABLE_SESSION_MS
				? IDENTIFY_SPACING_MS
				: Math.min(MAX_BACKOFF_MS, this.identifySpacing * 2);
		this.lastIdentifyAt = now;
		const properties = { os: 'linux', browser: CLIENT_NAME, device: CLIENT_NAME };
		this.send(Op.IDENTIFY, { token, intents: this.intents, properties });
	}

	private beat(interval: number): void {
		if (!this.acknowledged) {
			this.recover('Discord stopped answering heartbeats');
			return;
		}
		this.acknowledged = false;
		this.send(Op.HEARTBEAT, this.seq);
		this.heartbeatTimer = setTimeout(() => this.beat(interval), interval);
	}

	private dispatch(event: string, data: IDataObject): void {
		if (event === 'READY') {
			this.session = { id: data.session_id as string, url: data.resume_gateway_url as string };
			this.userId = (data.user as IDataObject).id as string;
		} else if (event !== 'RESUMED') {
			this.options.onDispatch(event, data);
			return;
		}
		this.isReady = true;
		this.failures = 0;
		this.resumeAttempts = 0;
		this.lastError = undefined;
		this.options.onReady(this.userId);
		this.log('info', `Discord connection ${event === 'READY' ? 'ready' : 'resumed'}`);
	}

	/** Un logger qui lève ne doit ni interrompre l'appelant, ni atteindre le processus de n8n. */
	private log(level: 'info' | 'warn' | 'error', message: string): void {
		try {
			this.options.logger()[level](message);
		} catch {
			this.lastError ??= `Could not log: ${message}`;
		}
	}

	private send(op: number, d: unknown): void {
		this.socket?.send(JSON.stringify({ op, d }));
	}
}
