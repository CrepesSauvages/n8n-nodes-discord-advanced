import type { Subscriber } from './Hub';

/** A broken subscriber or logger must reach neither the others nor the n8n process. */
export async function protect(subscriber: Subscriber, action: () => unknown): Promise<void> {
	try {
		await action();
	} catch (error) {
		try {
			// The error message could quote message content: only its type is logged.
			subscriber.logger.error(
				`Discord trigger ${subscriber.key} failed on ${subscriber.event} (${error.name})`,
			);
		} catch {
			process.emitWarning(`Discord trigger ${subscriber.key} failed and could not log it`);
		}
	}
}
