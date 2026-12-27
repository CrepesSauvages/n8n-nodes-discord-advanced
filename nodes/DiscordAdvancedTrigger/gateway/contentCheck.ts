import type { Logger } from 'n8n-workflow';
import { ContentFlag } from '../../shared/constants';
import { safeReason, type HubApi } from './hubApi';

const CONTENT_FLAGS =
	ContentFlag.GATEWAY_MESSAGE_CONTENT | ContentFlag.GATEWAY_MESSAGE_CONTENT_LIMITED;
/** Bien moins que les 12 s d'une activation : il faut encore ouvrir la session. */
const CHECK_TIMEOUT_MS = 3_000;

/**
 * Rend ce qui s'oppose à demander le contenu, s'il y a une réponse claire. Une panne ou une lenteur
 * ne prouve rien : si l'intent manque, Discord fermera avec 4014.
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
		// `race` écoute encore la réponse après l'échéance : un rejet tardif reste sans effet.
		const flags = await Promise.race([api.getApplicationFlags(), timeout]);
		if (flags !== undefined) return (flags & CONTENT_FLAGS) === 0 ? 'disabled' : undefined;
	} catch (error) {
		// Pas d'instanceof : après une mise à jour du paquet, l'erreur vient d'un module rechargé.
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
