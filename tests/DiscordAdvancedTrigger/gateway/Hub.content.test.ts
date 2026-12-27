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

describe('Hub: preliminary message content check', () => {
	it('should request message content after 3 s without an answer', async () => {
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
		['a 401', async () => await Promise.reject(new DiscordApiError('401: Unauthorized', 401))],
		['a missing flag', async () => 0],
	])('should ignore an answer received after 5 s: %s', async (_, late) => {
		const subscriber = reader(async () => {
			await after(5_000);
			return await late();
		});
		const started = hub.subscribe(subscriber);
		await wait(5_000); // Still waiting: an answer taken into account would refuse the subscriber.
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
	])('should say why the check failed: %s', async (reason, error) => {
		await activate(reader(async () => await Promise.reject(error)));
		expect(logger.warn.mock.calls).toEqual([[`${CHECK_FAILED} ${reason}`]]);
	});

	it('should subscribe anyway if the logger throws', async () => {
		const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
		const warn = () => {
			throw new Error('disk full');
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

	it('should open no connection if message content is refused', async () => {
		expect(await failureOf(reader(async () => 0))).toBeInstanceOf(UserError);
		expect(connect).not.toHaveBeenCalled();
	});

	it('should not request message content for a subscriber replaced during the check', async () => {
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

	it('should leave no warning and no timer after a clear answer', async () => {
		await activate(fakeSubscriber('a', { needsContent: true, api: contentApi() }));
		expect(logger.warn).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});
});
