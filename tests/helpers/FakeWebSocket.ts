/**
 * Comme le vrai de Node : pendant la connexion, `close()` émet `error` puis `close` 1006 avant de rendre
 * la main ; ensuite, il n'émet rien tout de suite et l'événement peut ne jamais venir.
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

	/** Une chaîne est transmise telle quelle, pour simuler un payload illisible. */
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
