import {
	NodeConnectionTypes,
	NodeOperationError,
	UserError,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeProperties,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import {
	getChannels,
	getGuilds,
	searchChannels,
	searchForums,
	searchThreadParents,
} from '../shared/loadOptions';
import { message } from './resources/message';
import { thread } from './resources/thread';
import type { Resource } from './resources/types';

/** Ajouter une ressource ne demande que de l'ajouter ici. */
const resources: Resource[] = [message, thread];

/** `removeReaction` devient « Remove Reaction ». */
const label = (value: string) =>
	value.replace(/([A-Z])/g, ' $1').replace(/^./, (first) => first.toUpperCase());

const operationField = ({ name, operations }: Resource): INodeProperties => {
	// Des identifiants seuls : le lint ne sait pas lire `default: liste[0]`.
	const [first] = Object.keys(operations);
	return {
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: [name] } },
		options: Object.keys(operations)
			.sort()
			.map((value) => ({ name: label(value), value, action: `${label(name)}: ${label(value)}` })),
		default: first,
	};
};

const [{ name: firstResource }] = resources;

export class DiscordAdvanced implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Discord Advanced',
		name: 'discordAdvanced',
		icon: {
			light: 'file:../shared/discordAdvanced.svg',
			dark: 'file:../shared/discordAdvanced.svg',
		},
		group: ['output'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Sends and manages Discord messages and threads',
		defaults: { name: 'Discord Advanced' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'discordBotApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: resources.map(({ name }) => ({ name: label(name), value: name })),
				default: firstResource,
			},
			...resources.map(operationField),
			...resources.flatMap((resource) => resource.properties),
		],
	};

	methods = {
		listSearch: { searchChannels, searchForums, searchThreadParents },
		loadOptions: { getChannels, getGuilds },
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const output: INodeExecutionData[] = [];
		for (let i = 0; i < this.getInputData().length; i++) {
			const pairedItem = { item: i };
			try {
				const resource = this.getNodeParameter('resource', i);
				const operation = this.getNodeParameter('operation', i) as string;
				const run = resources.find(({ name }) => name === resource)?.operations[operation];
				if (!run) throw new UserError('Unknown resource or operation');
				const result = await run.call(this, i);
				output.push(...[result].flat().map((json) => ({ json, pairedItem })));
			} catch (error) {
				// Le message seul : une erreur HTTP brute contient le token.
				const text = (error as Error).message;
				if (!this.continueOnFail()) {
					const failure = new NodeOperationError(this.getNode(), text, { itemIndex: i });
					// n8n remplace un texte contenant ECONNRESET, etc. par un conseil de réessai, risqué pour un POST.
					failure.message = text;
					throw failure;
				}
				output.push({ json: { error: text }, pairedItem });
			}
		}
		return [output];
	}
}
