export const Op = {
	DISPATCH: 0,
	HEARTBEAT: 1,
	IDENTIFY: 2,
	RESUME: 6,
	RECONNECT: 7,
	INVALID_SESSION: 9,
	HELLO: 10,
	HEARTBEAT_ACK: 11,
} as const;

export const NORMAL_CLOSE = 1000;
/** Neither 1000 nor 1001: Discord then keeps the session open for the resume. */
export const RESUMABLE_CLOSE = 4900;
export const TOKEN_REJECTED = 4004;
export const SESSION_ENDED = 4009;
export const SHARDING_REQUIRED = 4011;
export const DISALLOWED_INTENTS = 4014;
/** Invalid seq and expired session: the resume would be refused. */
export const SESSION_LOST_CODES = [4007, SESSION_ENDED];

export interface GatewayPayload {
	op: number;
	d: unknown;
	s?: number | null;
	t?: string | null;
}

export class FatalGatewayError extends Error {
	constructor(
		message: string,
		readonly closeCode: number,
	) {
		super(message);
		this.name = 'FatalGatewayError';
	}
}
