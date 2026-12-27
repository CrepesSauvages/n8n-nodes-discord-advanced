/**
 * Like the real Node one: while connecting, `close()` emits `error` then `close` 1006 before
 * returning; afterwards, it emits nothing right away and the event may never come.
 */
export class FakeWebSocket extends EventTarget {
	static instances: FakeWebSocket[] = [];
	readonly sent: unknown[] = [];
	closedWith?: number;
	private connecting = true;

	constructor(readonly url: string) {
		super();
		FakeWebSocket.instances.push(this);
	}

	send(data: string) {
		this.sent.push(JSON.parse(data));
	}

	close(code?: number) {
		this.closedWith = code;
		if (this.connecting) this.refuse();
	}

	/** A string is passed through as is, to simulate an unreadable payload. */
	receive(payload: unknown) {
		this.connecting = false;
		const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
		this.dispatchEvent(new MessageEvent('message', { data }));
	}

	serverClose(code: number) {
		this.connecting = false;
		this.dispatchEvent(new CloseEvent('close', { code }));
	}

	refuse() {
		this.dispatchEvent(new Event('error'));
		this.serverClose(1006);
	}
}
