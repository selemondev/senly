import { AsyncLocalStorage } from "node:async_hooks";

import { __getSenlyGlobal } from "./global";

export interface Clock {
	readonly testClockId: string | null;
	now(): Date;
}

export const realClock: Clock = {
	testClockId: null,
	// oxlint-disable-next-line senly/no-direct-time-read -- the one place real time is read.
	now: () => new Date(),
};

export const fixedClock = (testClockId: string, at: Date): Clock => {
	const ms = at.getTime();
	return { testClockId, now: () => new Date(ms) };
};

// Imported statically, unlike the other scopes: `now()` is synchronous and cannot await the polyfill.
const storage = (): AsyncLocalStorage<Clock> => {
	const context = __getSenlyGlobal().context;
	context.clockAsyncStorage ??= new AsyncLocalStorage<Clock>();
	return context.clockAsyncStorage;
};

export const runWithClock = <T>(clock: Clock, fn: () => T): T =>
	storage().run(clock, fn);

export const currentClock = (): Clock => storage().getStore() ?? realClock;

export const now = (): Date => currentClock().now();

export const nowUnix = (): number => Math.floor(now().getTime() / 1000);
