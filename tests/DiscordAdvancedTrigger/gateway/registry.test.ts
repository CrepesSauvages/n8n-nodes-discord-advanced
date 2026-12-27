import { UserError } from 'n8n-workflow';
import { getHub } from '../../../nodes/DiscordAdvancedTrigger/gateway/registry';
import { contentApi, fakeSubscriber } from '../../helpers/hub';

const STORE = Symbol.for('n8n-nodes-discord-advanced.hubs');
const globals = globalThis as { [STORE]?: { format: number; hubs: Map<string, unknown> } };

afterEach(() => {
	delete globals[STORE];
	vi.useRealTimers();
});

describe('getHub', () => {
	it('devrait rendre le même hub pour le même token, même après rechargement du module', async () => {
		const first = getHub('T');
		vi.resetModules();
		const again = await import('../../../nodes/DiscordAdvancedTrigger/gateway/registry');
		expect(again.getHub('T')).toBe(first);
		expect(again.getHub('U')).not.toBe(first);
	});

	it('ne devrait jamais garder le token en clair', () => {
		getHub('SECRET');
		const keys = [...(globals[STORE]?.hubs.keys() ?? [])];
		expect(keys).toHaveLength(1);
		expect(keys.join()).not.toContain('SECRET');
	});

	it('devrait demander un redémarrage si le format a changé', () => {
		globals[STORE] = { format: 0, hubs: new Map() };
		expect(() => getHub('T')).toThrow('Restart n8n to finish updating n8n-nodes-discord-advanced');
		expect(() => getHub('T')).toThrow(UserError);
	});

	it('devrait oublier un hub 30 s après le départ de son dernier abonné', async () => {
		vi.useFakeTimers();
		const first = getHub('T');
		const refused = fakeSubscriber('a', { needsContent: true, api: contentApi(0) });
		await expect(first.subscribe(refused)).rejects.toThrow(UserError);
		await vi.advanceTimersByTimeAsync(29_999);
		expect(getHub('T')).toBe(first);
		await vi.advanceTimersByTimeAsync(1);
		expect(getHub('T')).not.toBe(first);
	});
});
