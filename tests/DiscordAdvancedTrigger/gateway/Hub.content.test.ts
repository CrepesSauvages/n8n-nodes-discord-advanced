import { inspect } from 'node:util';
import { OperationalError, UserError } from 'n8n-workflow';
import { ContentFlag } from '../../../nodes/shared/constants';
import { DiscordApiError } from '../../../nodes/shared/errors';
import { fakeHubApi } from '../../helpers/contexts';
import {
	activate,
	connect,
	connection,
	contentApi,
	failureOf,
	fakeSubscriber,
	hub,
	logger,
	setupHub,
	wait,
} from '../../helpers/hub';

const CHECK_FAILED = 'Could not check the Message Content intent:';
const reader = (getApplicationFlags: () => Promise<number>) =>
	fakeSubscriber('a', { needsContent: true, api: fakeHubApi({ getApplicationFlags }) });
const never = async () => await new Promise<number>(() => {});
const after = async (ms: number) => await new Promise((resolve) => setTimeout(resolve, ms));

setupHub();

describe('Hub : vérification préalable du contenu', () => {
	it('devrait demander le contenu après 3 s sans réponse', async () => {
		const started = hub.subscribe(reader(never));
		await wait(2_999);
		expect(connect).not.toHaveBeenCalled();
		await wait(1);
		expect(connect.mock.calls[0][0].intents).toBe(34305);
		connection.becomeReady();
		await expect(started).resolves.toBeTypeOf('function');
		expect(logger.warn.mock.calls).toEqual([[`${CHECK_FAILED} no answer within 3 seconds`]]);
	});

	it.each<[string, () => Promise<number>]>([
		['un 401', async () => await Promise.reject(new DiscordApiError('401: Unauthorized', 401))],
		["l'absence du drapeau", async () => 0],
	])('devrait ignorer une réponse arrivée après 5 s : %s', async (_, late) => {
		const subscriber = reader(async () => {
			await after(5_000);
			return await late();
		});
		const started = hub.subscribe(subscriber);
		await wait(5_000); // L'abonné attend encore : une réponse prise en compte le refuserait.
		connection.becomeReady();
		await expect(started).resolves.toBeTypeOf('function');
		await wait(0);
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(subscriber.deliver).toHaveBeenCalledTimes(1);
		expect(subscriber.fail).not.toHaveBeenCalled();
		expect(connection.close).not.toHaveBeenCalled();
		expect(connection.reidentify).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it.each([
		['Missing Access', new DiscordApiError('Missing Access', 403)],
		['Unexpected error while connecting to Discord', new TypeError('Authorization: Bot T0KEN')],
	])('devrait dire pourquoi la vérification a échoué : %s', async (reason, error) => {
		await activate(reader(async () => await Promise.reject(error)));
		expect(logger.warn.mock.calls).toEqual([[`${CHECK_FAILED} ${reason}`]]);
	});

	it('devrait abonner quand même si le logger lève', async () => {
		const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
		const warn = () => {
			throw new Error('disque plein');
		};
		const subscriber = reader(async () => await Promise.reject(new Error('Bot T0KEN')));
		await activate({ ...subscriber, logger: { ...logger, warn } });
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(subscriber.deliver).toHaveBeenCalledTimes(1);
		expect(emitWarning).toHaveBeenCalledTimes(1);
		expect(inspect(emitWarning.mock.calls)).toContain(CHECK_FAILED);
		expect(inspect(emitWarning.mock.calls)).not.toContain('T0KEN');
	});

	it("devrait n'ouvrir aucune connexion si le contenu est refusé", async () => {
		expect(await failureOf(reader(async () => 0))).toBeInstanceOf(UserError);
		expect(connect).not.toHaveBeenCalled();
	});

	it('devrait ne pas demander le contenu pour un abonné remplacé pendant la vérification', async () => {
		const replaced = failureOf(
			reader(async () => {
				await after(1_000);
				return ContentFlag.GATEWAY_MESSAGE_CONTENT;
			}),
		);
		const started = hub.subscribe(fakeSubscriber('a'));
		await wait(1_000);
		connection.becomeReady();
		await expect(started).resolves.toBeTypeOf('function');
		expect(await replaced).toBeInstanceOf(OperationalError);
		expect(connect.mock.calls[0][0].intents).toBe(1537);
		expect(connection.reidentify).not.toHaveBeenCalled();
	});

	it('devrait ne laisser ni avertissement ni minuterie après une réponse claire', async () => {
		await activate(fakeSubscriber('a', { needsContent: true, api: contentApi() }));
		expect(logger.warn).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});
});
