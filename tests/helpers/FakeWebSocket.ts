/** Comme le vrai de Node, `close()` n'émet rien tout de suite : l'événement peut ne jamais venir. */
export class FakeWebSocket extends EventTarget {
	static instances: FakeWebSocket[] = [];
	readonly sent: unknown[] = [];
	closedWith?: number;

	constructor(readonly url: string) {
		super();
		FakeWebSocket.instances.push(this);
	}

	send(data: string) {
		this.sent.push(JSON.parse(data));
	}

	close(code?: number) {
		this.closedWith = code;
	}

	/** Une chaîne est transmise telle quelle, pour simuler un payload illisible. */
	receive(payload: unknown) {
		const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
		this.dispatchEvent(new MessageEvent('message', { data }));
	}

	serverClose(code: number) {
		this.dispatchEvent(new CloseEvent('close', { code }));
	}

	refuse() {
		this.dispatchEvent(new Event('error'));
		this.serverClose(1006);
	}
}
