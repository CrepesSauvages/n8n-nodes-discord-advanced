const MAX_SEEN_EVENTS = 1000;

/** Bounded memory of the events already received. */
export class SeenEvents {
	private readonly keys = new Set<string>();

	isDuplicate(event: string, id: string | undefined): boolean {
		if (id === undefined) return false;
		// A thread has the same ID as the message it is opened under.
		const key = `${event}:${id}`;
		if (this.keys.has(key)) return true;
		this.keys.add(key);
		const [oldest] = this.keys;
		if (this.keys.size > MAX_SEEN_EVENTS) this.keys.delete(oldest);
		return false;
	}
}
