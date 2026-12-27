import type { Logger } from 'n8n-workflow';
import { ContentFlag } from '../../shared/constants';
import { safeReason, type HubApi } from './hubApi';

const CONTENT_FLAGS =
	ContentFlag.GATEWAY_MESSAGE_CONTENT | ContentFlag.GATEWAY_MESSAGE_CONTENT_LIMITED;
/** Well under the 12 s of an activation: the session still has to be opened. */
const CHECK_TIMEOUT_MS = 3_000;

/**
 * Returns what stands against requesting message content, if there is a clear answer. A failure or
 * a slow answer proves nothing: if the intent is missing, Discord will close with 4014.
 */
export async function checkContent(
	api: HubApi,
	logger: Logger,
): Promise<'disabled' | 'token rejected' | undefined> {
	let reason = 'no answer within 3 seconds';
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => resolve(undefined), CHECK_TIMEOUT_MS);
	});
	try {
		// `race` still listens for the response after the deadline: a late rejection has no effect.
		const flags = await Promise.race([api.getApplicationFlags(), timeout]);
		if (flags !== undefined) return (flags & CONTENT_FLAGS) === 0 ? 'disabled' : undefined;
	} catch (error) {
		// No instanceof: after a package update, the error comes from a reloaded module.
		if (error.status === 401) return 'token rejected';
		reason = safeReason(error);
	} finally {
		clearTimeout(timer);
	}
	const warning = `Could not check the Message Content intent: ${reason}`;
	try {
		logger.warn(warning);
	} catch {
		process.emitWarning(warning);
	}
	return undefined;
}
