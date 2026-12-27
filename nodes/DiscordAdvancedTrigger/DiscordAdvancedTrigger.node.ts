import {
	NodeConnectionTypes,
	UserError,
	type ILoadOptionsFunctions,
	type INodeType,
	type INodeTypeDescription,
	type ITriggerFunctions,
	type ITriggerResponse,
} from 'n8n-workflow';
import { getChannels, getGuilds } from '../shared/loadOptions';
import { EVENTS } from './events';
import { matchEvent } from './filters';
import { createHubApi } from './gateway/hubApi';
import { getHub } from './gateway/registry';
import { ParentChannels } from './parents';
import { properties } from './properties';
import { readSettings } from './settings';

/** Shared by all workflows: a parent channel is only looked up once. */
const parents = new ParentChannels();

export class DiscordAdvancedTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Discord Advanced Trigger',
		name: 'discordAdvancedTrigger',
		icon: {
			light: 'file:../shared/discordAdvanced.svg',
			dark: 'file:../shared/discordAdvanced.svg',
		},
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["event"]}}',
		description: 'Starts a workflow when something happens on Discord',
		defaults: { name: 'Discord Advanced Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'discordBotApi', required: true }],
		properties,
	};

	methods = {
		loadOptions: {
			async getGuilds(this: ILoadOptionsFunctions) {
				return [{ name: 'All Servers', value: 'all' }, ...(await getGuilds.call(this))];
			},
			getChannels,
		},
	};

	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		const settings = readSettings.call(this);
		const { botToken } = await this.getCredentials('discordBotApi');
		const token = typeof botToken === 'string' ? botToken.trim() : '';
		if (!token) throw new UserError('The Discord credential has no bot token');
		const mode = this.getMode();
		const api = createHubApi(async (options) => await this.helpers.httpRequest(options), token);
		const event = EVENTS[settings.event];
		// Nothing is awaited between `getHub` and `subscribe` (the hub could be forgotten), nor after.
		const leave = await getHub(token).subscribe({
			key: `${this.getWorkflow().id ?? 'new'}:${this.getNode().id}:${mode}`,
			manual: mode === 'manual',
			needsContent: settings.event === 'messageCreated' && settings.readContent,
			api,
			logger: this.logger,
			event: event.dispatch,
			dedupeKey: event.dedupeKey,
			match: async (data, botUserId) =>
				await matchEvent(data, settings, botUserId, parents, api, this.logger),
			// `emit` and `emitError` are read here: in test mode, n8n replaces them after `trigger()`.
			deliver: (output) => this.emit([[{ json: output }]]),
			fail: (error) => this.emitError(error),
		});
		return { closeFunction: async () => leave() };
	}
}
