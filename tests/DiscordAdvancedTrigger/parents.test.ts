import type { HubApi } from '../../nodes/DiscordAdvancedTrigger/gateway/hubApi';
import { ParentChannels } from '../../nodes/DiscordAdvancedTrigger/parents';
import { fakeHubApi } from '../helpers/contexts';

const getChannel = vi.fn<HubApi['getChannel']>();
const api = fakeHubApi({ getChannel });
let parents: ParentChannels;

beforeEach(() => {
	getChannel.mockReset().mockImplementation(async (id) => ({ id, type: 11, parent_id: 'c' }));
	parents = new ParentChannels();
});

describe('ParentChannels', () => {
	it.each([10, 11, 12])("devrait rendre le parent d'un fil de type %i", async (type) => {
		getChannel.mockResolvedValue({ id: 'fil', type, parent_id: 'c' });
		await expect(parents.parentOf('fil', api)).resolves.toBe('c');
	});

	it.each([0, 5, 13, 15])(
		'ne devrait pas prendre une catégorie pour un salon parent (type %i)',
		async (type) => {
			getChannel.mockResolvedValue({ id: 'c', type, parent_id: 'cat' });
			await expect(parents.parentOf('c', api)).resolves.toBeUndefined();
		},
	);

	it('devrait rendre undefined pour un fil sans parent', async () => {
		getChannel.mockResolvedValue({ id: 'fil', type: 11, parent_id: null });
		await expect(parents.parentOf('fil', api)).resolves.toBeUndefined();
	});

	it.each([11, 0])('devrait chercher une seule fois un salon de type %i', async (type) => {
		getChannel.mockResolvedValue({ id: 'x', type, parent_id: 'c' });
		const first = await parents.parentOf('x', api);
		await expect(parents.parentOf('x', api)).resolves.toBe(first);
		expect(getChannel.mock.calls).toEqual([['x']]);
	});

	it('devrait partager une recherche en cours', async () => {
		const both = Promise.all([parents.parentOf('fil', api), parents.parentOf('fil', api)]);
		await expect(both).resolves.toEqual(['c', 'c']);
		expect(getChannel).toHaveBeenCalledTimes(1);
	});

	it('devrait oublier le plus ancien au-delà de 5000 salons', async () => {
		for (let i = 0; i < 5000; i++) await parents.parentOf(`${i}`, api);
		await parents.parentOf('0', api);
		expect(getChannel).toHaveBeenCalledTimes(5000);

		await parents.parentOf('5000', api);
		await parents.parentOf('1', api);
		expect(getChannel).toHaveBeenCalledTimes(5001);
		await parents.parentOf('0', api);
		expect(getChannel).toHaveBeenCalledTimes(5002);
	});

	it('ne devrait pas garder un échec en mémoire', async () => {
		getChannel.mockRejectedValueOnce(new Error('panne'));
		await expect(parents.parentOf('fil', api)).rejects.toThrow('panne');
		await expect(parents.parentOf('fil', api)).resolves.toBe('c');
	});
});
