import type { IDataObject, Logger } from 'n8n-workflow';
import { FATAL_CLOSE_CODES } from '../../shared/constants';
import { isDiscordApiError } from '../../shared/errors';
import { lowQuotaReason, safeReason, type HubApi } from './hubApi';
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
/** Longer than the maximum spacing, otherwise a loop would pass for a session that holds. */
const STABLE_SESSION_MS = 600_000;
const MAX_BACKOFF_MS = 300_000;
const MAX_RESUME_ATTEMPTS = 3;
const CLIENT_NAME = 'n8n-nodes-discord-advanced';

export interface ConnectionOptions {
	token: string;
	intents: number;
	api: () => HubApi;
	logger: () => Logger;
	/** Called after READY and after RESUMED. */
	onReady(userId: string): void;
	onDispatch(event: string, data: IDataObject): void;
	/** Low quota: pending activations must fail. */
	onBlocked(reason: string): void;
	/** The connection stopped on its own. */
	onFatal(error: FatalGatewayError): void;
}

export class GatewayConnection {
	lastError?: string;
	private isReady = false;
	private intents: number;
	private socket?: WebSocket;
	/** Changes on every disconnect: whatever comes from a past generation is ignored. */
	private generation = 0;
	private session?: { id: string; url: string };
	private userId = '';
	private seq: number | null = null;
	private acknowledged = true;
	private failures = 0;
	private resumeAttempts = 0;
	private lastIdentifyAt = -Infinity;
	/** Doubles on every IDENTIFY: `failures` resets to zero on READY and does not stop a loop. */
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

	/** Does not wait for the `close` event: Node does not emit it while Discord is not answering. */
	private drop(code: number): void {
		this.generation++;
		clearTimeout(this.reconnectTimer);
		clearTimeout(this.helloTimer);
		clearTimeout(this.heartbeatTimer);
		this.isReady = false;
		this.socket?.close(code);
		this.socket = undefined;
	}

	/** The only place that decides what follows a disconnect: stop, resume or identify. */
	private recover(reason: string, code = RESUMABLE_CLOSE): void {
		this.drop(RESUMABLE_CLOSE);
		this.lastError = reason;
		if (FATAL_CLOSE_CODES.includes(code)) {
			this.options.onFatal(new FatalGatewayError(reason, code));
			this.log('error', `Discord connection stopped: ${reason}`);
			return;
		}
		const sessionLost = SESSION_LOST_CODES.includes(code);
		if (sessionLost) this.failures = 0; // Discord answers: `identifySpacing` is enough.
		if (sessionLost || this.resumeAttempts >= MAX_RESUME_ATTEMPTS) this.session = undefined;
		this.schedule(this.nextBackoff());
		this.log('warn', `Discord connection lost, reconnecting: ${reason}`);
	}

	private nextBackoff(): number {
		return Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.failures++) * (0.5 + Math.random() / 2);
	}

	private schedule(delay: number): void {
		// Monotonic clock: a system time change must not distort the spacing.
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
			const info = await this.options.api().getGatewayBot();
			if (generation !== this.generation) return;
			const reason = lowQuotaReason(info);
			if (reason) {
				this.waitForQuota(reason, info.session_start_limit.reset_after);
				return;
			}
			this.seq = null;
			this.openSocket(info.url);
		} catch (error) {
			if (generation !== this.generation) return;
			const rejected = isDiscordApiError(error) && error.status === 401;
			this.recover(safeReason(error), rejected ? TOKEN_REJECTED : undefined);
		}
	}

	/** If the API does not answer either, the resume URL is not to blame: the session is kept. */
	private async isApiUp(generation: number): Promise<boolean> {
		try {
			await this.options.api().getGatewayBot();
			return true;
		} catch (error) {
			const rejected = isDiscordApiError(error) && error.status === 401;
			if (rejected && generation === this.generation) this.recover(error.message, TOKEN_REJECTED);
			return false;
		}
	}

	private waitForQuota(reason: string, resetAfter: number): void {
		this.lastError = reason;
		this.schedule(Math.max(resetAfter, this.nextBackoff()));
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
			// Destructuring here puts `null`, which is valid JSON, among the unreadable payloads.
			const { op, d, s, t } = JSON.parse(data) as GatewayPayload;
			payload = { op, d, s, t };
		} catch (error) {
			// A JSON error message quotes the payload: only its type is logged.
			this.log('warn', `Could not process a Discord payload (${error.name})`);
			return;
		}
		try {
			this.receive(payload);
		} catch (error) {
			// The error comes from our code; its message could quote message content.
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
		// Discord may be slow to open the session: heartbeats are enough to watch what follows.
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

	/** A logger that throws must neither interrupt the caller nor reach the n8n process. */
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
