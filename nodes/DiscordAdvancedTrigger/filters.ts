import type { IDataObject, Logger } from 'n8n-workflow';
import { EVENTS } from './events';
import { safeReason, type HubApi } from './gateway/hubApi';
import { THREAD_TYPES, type ParentChannels } from './parents';
import type { TriggerSettings } from './settings';

async function findParent(
	data: IDataObject,
	parents: ParentChannels,
	api: HubApi,
	logger: Logger,
	isDirect: boolean,
): Promise<string | undefined> {
	const { channel_id: channelId, channel_type: channelType } = data;
	if (channelType !== undefined && !THREAD_TYPES.includes(channelType)) return undefined;
	try {
		return await parents.parentOf(channelId as string, api);
	} catch (error) {
		const outcome = isDirect ? 'sent without parent_channel_id' : 'dropped';
		logger.warn(
			`Discord event ${outcome}: could not find the parent of channel ${String(channelId)}: ${safeReason(error)}`,
		);
		return undefined;
	}
}

/** Rend la sortie du node, ou undefined si l'événement est filtré. */
export async function matchEvent(
	data: IDataObject,
	settings: TriggerSettings,
	botUserId: string,
	parents: ParentChannels,
	api: HubApi,
	logger: Logger,
): Promise<IDataObject | undefined> {
	const { guildId, channelIds, includeThreads } = settings;
	const event = EVENTS[settings.event];
	if (!data.guild_id || (guildId !== '' && data.guild_id !== guildId)) return undefined;
	if (!event.accepts(data, settings, botUserId)) return undefined;

	let parentId: string | undefined;
	// Un fil créé donne lui-même son salon parent, déjà comparé par `accepts`.
	if (settings.event !== 'threadCreated') {
		const isDirect = channelIds.length === 0 || channelIds.includes(data.channel_id as string);
		if (!isDirect && !includeThreads) return undefined;
		parentId = await findParent(data, parents, api, logger, isDirect);
		if (!isDirect && !(parentId && channelIds.includes(parentId))) return undefined;
	}

	// Plusieurs workflows reçoivent le même objet : chacun a sa copie.
	const output = structuredClone(event.output?.(data) ?? data);
	if (parentId) output.parent_channel_id = parentId;
	return output;
}
