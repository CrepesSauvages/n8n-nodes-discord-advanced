const MAX_SEEN_EVENTS = 1000;

/** Mémoire bornée des événements déjà reçus. */
export class SeenEvents {
	private readonly keys = new Set<string>();

	isDuplicate(event: string, id: string | undefined): boolean {
		if (id === undefined) return false;
		// Un fil a le même identifiant que le message sous lequel il est ouvert.
		const key = `${event}:${id}`;
		if (this.keys.has(key)) return true;
		this.keys.add(key);
		const [oldest] = this.keys;
		if (this.keys.size > MAX_SEEN_EVENTS) this.keys.delete(oldest);
		return false;
	}
}
