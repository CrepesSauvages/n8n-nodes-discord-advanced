import { readdirSync, readFileSync } from 'node:fs';
import { NodeHelpers, type INodeProperties, type INodeTypeDescription } from 'n8n-workflow';
import { name as packageName } from '../package.json';
import { DiscordAdvanced } from '../nodes/DiscordAdvanced/DiscordAdvanced.node';
import { DiscordAdvancedTrigger } from '../nodes/DiscordAdvancedTrigger/DiscordAdvancedTrigger.node';

const descriptions = new Map<string, INodeTypeDescription>(
	[new DiscordAdvancedTrigger(), new DiscordAdvanced()].map(({ description }) => [
		`${packageName}.${description.name}`,
		description,
	]),
);
const STICKY_NOTE = 'n8n-nodes-base.stickyNote';

interface Workflow {
	active: boolean;
	nodes: ExampleNode[];
	connections: Record<string, Record<string, Array<Array<{ node: string }>>>>;
}

interface ExampleNode {
	name: string;
	type: string;
	typeVersion: number;
	parameters: Record<string, unknown>;
	credentials?: unknown;
}

/** Returns the UI defaults completed with the parameters of the example. */
const withDefaults = (properties: INodeProperties[], params: ExampleNode['parameters']) => {
	const values: Record<string, unknown> = {};
	for (const property of properties) values[property.name] ??= property.default;
	return { ...values, ...params } as Record<string, string>;
};

/** Required, but specific to each installation: the user picks them after the import. */
const USER_CHOICES = ['guildId'];

/** What does not match the node: unknown, hidden, missing or wrongly valued parameter. */
function mistakes({ parameters }: ExampleNode, description: INodeTypeDescription): string[] {
	const values = withDefaults(description.properties, parameters);
	const shown = description.properties.filter((property) =>
		NodeHelpers.displayParameter(values, property, { typeVersion: 1 }, description),
	);
	const missing = shown
		.filter(({ name, required }) => required && !USER_CHOICES.includes(name))
		.filter(({ name, type }) => {
			const value: unknown = values[name];
			return !(type === 'resourceLocator' ? (value as { value?: unknown }).value : value);
		})
		.map(({ name }) => `missing parameter "${name}"`);
	const wrong = Object.entries(parameters).flatMap(([name, value]) => {
		const property = shown.find((candidate) => candidate.name === name);
		if (!property) return [`unknown parameter "${name}"`];
		if (property.type === 'resourceLocator') {
			const { mode } = value as { mode: string };
			const known = property.modes?.some((candidate) => candidate.name === mode);
			return known ? [] : [`unknown mode "${mode}" for "${name}"`];
		}
		if (property.type === 'boolean') {
			return typeof value === 'boolean' ? [] : [`"${name}" must be a boolean`];
		}
		if (!['options', 'multiOptions'].includes(property.type)) return [];
		// Lists loaded from Discord have no choices to compare with.
		if (!property.options || String(value).startsWith('=')) return [];
		const choices = property.options.map((option) => (option as { value: unknown }).value);
		return [value]
			.flat()
			.filter((chosen) => !choices.includes(chosen))
			.map((chosen) => `unknown option "${String(chosen)}" for "${name}"`);
	});
	return [...missing, ...wrong];
}

const files = readdirSync('examples').filter((file) => file.endsWith('.json'));

describe('examples', () => {
	it('should provide at least one example', () => {
		expect(files).not.toHaveLength(0);
	});

	describe.each(files)('%s', (file) => {
		const text = readFileSync(`examples/${file}`, 'utf8');
		const workflow = () => JSON.parse(text) as Workflow;

		it('should contain no Discord ID and no credential, and stay inactive', () => {
			expect(text).not.toMatch(/\d{17}/);
			expect(workflow().active).toBe(false);
			expect(workflow().nodes.filter((node) => node.credentials)).toEqual([]);
		});

		it('should only connect existing nodes', () => {
			const { nodes, connections } = workflow();
			const cited = Object.entries(connections).flatMap(([source, outputs]) => [
				source,
				...Object.values(outputs)
					.flat(2)
					.map(({ node }) => node),
			]);
			const names = nodes.map(({ name }) => name);
			expect(cited.filter((name) => !names.includes(name))).toEqual([]);
		});

		it('should only set existing parameters of the package nodes', () => {
			const nodes = workflow().nodes.filter((node) => node.type !== STICKY_NOTE);
			expect(nodes).not.toHaveLength(0);
			for (const node of nodes) {
				const description = descriptions.get(node.type);
				expect(description, node.type).toBeDefined();
				expect(node.typeVersion).toBe(description!.version);
				expect(mistakes(node, description!)).toEqual([]);
			}
		});
	});
});
