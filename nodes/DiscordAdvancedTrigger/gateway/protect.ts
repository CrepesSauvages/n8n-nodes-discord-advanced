import type { Subscriber } from './Hub';

/** Un abonné ou un logger en panne ne doit atteindre ni les autres, ni le processus de n8n. */
export async function protect(subscriber: Subscriber, action: () => unknown): Promise<void> {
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
