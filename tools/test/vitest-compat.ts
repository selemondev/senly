import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	mock,
	onTestFinished,
	setDefaultTimeout,
	test,
	vi,
} from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { withGlobal } from "@sinonjs/fake-timers";
import type { Clock, Config, FakeMethod } from "@sinonjs/fake-timers";

process.env.VITEST ??= "true";

const testFile = Bun.main;
const testDirectory = (): string => dirname(Bun.main);
const realTimers = {
	setTimeout: globalThis.setTimeout,
	clearTimeout: globalThis.clearTimeout,
	setInterval: globalThis.setInterval,
	clearInterval: globalThis.clearInterval,
};

Object.assign(globalThis, {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	test,
	vi,
});

const declaredEnvironment = /@vitest-environment\s+(happy-dom|node)\b/.exec(
	readFileSync(testFile, "utf8").slice(0, 1_000),
)?.[1];

export const useHappyDom = (whenUndeclared: boolean): boolean => {
	const wanted =
		declaredEnvironment === "happy-dom" ||
		(declaredEnvironment === undefined && whenUndeclared);
	if (wanted && !GlobalRegistrator.isRegistered) {
		GlobalRegistrator.register({ url: "http://localhost:3000" });
		afterAll(() => GlobalRegistrator.unregister());
	}
	return wanted;
};

useHappyDom(false);

// Bun has one default for tests and hooks, so tests also get Vitest's 10 s hookTimeout instead of its 5 s testTimeout.
const hookTimeout = 10_000;
setDefaultTimeout(hookTimeout);

const stubbedEnv = new Map<string, string | undefined>();
const stubbedGlobals = new Map<PropertyKey, PropertyDescriptor | undefined>();
const accessorSpies = new Set<() => void>();
const mockedModules = new Map<string, unknown>();

let clock: Clock | undefined;
let fakingDate = false;

const installedClock = (): Clock => {
	if (!clock || fakingDate) {
		throw new Error(
			"A function to advance timers was called but the timers APIs are not mocked. Call `vi.useFakeTimers()` in the test file first.",
		);
	}
	return clock;
};

const uninstall = (): void => {
	clock?.uninstall();
	clock = undefined;
	fakingDate = false;
};

const keepNodeTimersReal = (installed: Clock): void => {
	const saved = [
		[require("node:timers"), installed.timersModuleMethods],
		[require("node:timers/promises"), installed.timersPromisesModuleMethods],
	] as const;
	for (const [module, methods = []] of saved) {
		Object.assign(
			module,
			Object.fromEntries(
				methods.map(({ methodName, original }) => [methodName, original]),
			),
		);
	}
	installed.timersModuleMethods = [];
	installed.timersPromisesModuleMethods = [];
};

const ownerOf = (
	// oxlint-disable-next-line anti-slop/no-object-parameters -- vi.spyOn accepts any owner object, as Vitest does.
	object: object,
	key: PropertyKey,
): PropertyDescriptor | undefined => {
	for (
		let owner: object | null = object;
		owner;
		owner = Object.getPrototypeOf(owner)
	) {
		const descriptor = Object.getOwnPropertyDescriptor(owner, key);
		if (descriptor) return descriptor;
	}
	return undefined;
};

interface WaitTimers {
	timeout?: Timer;
	interval?: Timer;
}

const isThenable = <T>(value: T | PromiseLike<T>): value is PromiseLike<T> =>
	value instanceof Object && "then" in value && value.then instanceof Function;

const isText = (value: unknown): value is string => String(value) === value;

const waitFor = <T>(
	callback: () => T | PromiseLike<T>,
	options: number | { timeout?: number; interval?: number } = {},
): Promise<T> => {
	const { timeout = 1_000, interval = 50 } =
		options instanceof Object ? options : { timeout: options };
	const { promise, resolve: settle, reject } = Promise.withResolvers<T>();
	let lastError: unknown;
	let pending = false;
	const timers: WaitTimers = {};
	const finish = (result: T) => {
		realTimers.clearTimeout(timers.timeout);
		realTimers.clearInterval(timers.interval);
		settle(result);
	};
	const check = (): boolean => {
		if (clock && !fakingDate) clock.tick(interval);
		if (pending) return false;
		try {
			const result = callback();
			if (isThenable(result)) {
				pending = true;
				result.then(
					(value) => {
						pending = false;
						finish(value);
					},
					(error) => {
						pending = false;
						lastError = error;
					},
				);
				return false;
			}
			finish(result);
			return true;
		} catch (error) {
			lastError = error;
			return false;
		}
	};
	if (check()) return promise;
	timers.timeout = realTimers.setTimeout(() => {
		realTimers.clearInterval(timers.interval);
		reject(lastError ?? new Error("Timed out in waitFor!"));
	}, timeout);
	timers.interval = realTimers.setInterval(check, interval);
	return promise;
};

const bunSpyOn = vi.spyOn;
const bunRestoreAllMocks = vi.restoreAllMocks;

const compat = {
	spyOn<T extends object, K extends keyof T>(
		object: T,
		key: K,
		access?: "get" | "set",
	) {
		if (access === undefined) return bunSpyOn(object, key);
		const descriptor = ownerOf(object, key);
		const original = descriptor?.[access];
		if (!descriptor || !original) {
			throw new TypeError(`${String(key)} has no ${access}ter to spy on`);
		}
		const own = Object.getOwnPropertyDescriptor(object, key) !== undefined;
		const spy = vi.fn(function (this: T, ...args: [value?: T[K]]) {
			// oxlint-disable-next-line anti-slop/no-reflect-apply -- forwards the spied accessor call with its own receiver.
			return Reflect.apply(original, this, args);
		});
		Object.defineProperty(object, key, {
			...descriptor,
			[access]: spy,
			configurable: true,
		});
		const restore = () => {
			accessorSpies.delete(restore);
			if (own) Object.defineProperty(object, key, descriptor);
			else Reflect.deleteProperty(object, key);
		};
		accessorSpies.add(restore);
		Object.defineProperty(spy, "mockRestore", { value: restore });
		return spy;
	},
	restoreAllMocks() {
		bunRestoreAllMocks();
		for (const restore of accessorSpies) restore();
		return vi;
	},
	stubEnv(name: string, value: string | undefined) {
		if (!stubbedEnv.has(name)) stubbedEnv.set(name, process.env[name]);
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
		return vi;
	},
	unstubAllEnvs() {
		for (const [name, value] of stubbedEnv) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		stubbedEnv.clear();
		return vi;
	},
	stubGlobal<V>(name: PropertyKey, value: V) {
		if (!stubbedGlobals.has(name)) {
			stubbedGlobals.set(
				name,
				Object.getOwnPropertyDescriptor(globalThis, name),
			);
		}
		Object.defineProperty(globalThis, name, {
			value,
			writable: true,
			configurable: true,
			enumerable: true,
		});
		return vi;
	},
	unstubAllGlobals() {
		for (const [name, descriptor] of stubbedGlobals) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
		stubbedGlobals.clear();
		return vi;
	},
	setConfig(config: { testTimeout?: number; hookTimeout?: number }) {
		const timeout = Math.max(
			hookTimeout,
			config.testTimeout ?? 0,
			config.hookTimeout ?? 0,
		);
		setDefaultTimeout(timeout);
	},
	waitFor,
	hoisted<T>(factory: () => T): T {
		return factory();
	},
	mocked<T>(item: T): T {
		return item;
	},
	doMock<M>(id: string, factory: () => M) {
		const path = Bun.resolveSync(id, testDirectory());
		if (!mockedModules.has(path)) mockedModules.set(path, require(path));
		delete require.cache[path];
		// oxlint-disable-next-line anti-slop/no-module-mocking
		void mock.module(path, factory);
	},
	doUnmock(id: string) {
		const path = Bun.resolveSync(id, testDirectory());
		if (!mockedModules.has(path)) return;
		const original = mockedModules.get(path);
		delete require.cache[path];
		// oxlint-disable-next-line anti-slop/no-module-mocking
		void mock.module(path, () => original);
	},
	resetModules() {
		for (const key of Object.keys(require.cache)) {
			if (!key.includes("/node_modules/")) delete require.cache[key];
		}
		return vi;
	},
	useFakeTimers(config: Config = {}) {
		const now = config.now ?? Date.now();
		uninstall();
		// Trade-off: binding at install time costs one withGlobal per call but sees the happy-dom globals a setup file registers after this preload.
		const fakeTimers = withGlobal(globalThis);
		// SAFETY: the keys of fake-timers' own timer table are the methods it can fake.
		const available = Object.keys(fakeTimers.timers) as FakeMethod[];
		clock = fakeTimers.install({
			loopLimit: 10_000,
			shouldClearNativeTimers: true,
			...config,
			now,
			toFake:
				config.toFake ??
				available.filter(
					(timer) => timer !== "nextTick" && timer !== "queueMicrotask",
				),
			ignoreMissingTimers: true,
		});
		keepNodeTimersReal(clock);
		return vi;
	},
	useRealTimers() {
		uninstall();
		return vi;
	},
	isFakeTimers() {
		return clock !== undefined && !fakingDate;
	},
	setSystemTime(now: Date | number | string) {
		const date = now instanceof Date ? now : new Date(now);
		if (clock) {
			clock.setSystemTime(date);
		} else {
			fakingDate = true;
			clock = withGlobal(globalThis).install({
				now: date,
				toFake: ["Date"],
				ignoreMissingTimers: true,
			});
		}
		return vi;
	},
	advanceTimersByTime(ms: number) {
		installedClock().tick(ms);
		return vi;
	},
	async advanceTimersByTimeAsync(ms: number) {
		await installedClock().tickAsync(ms);
		return vi;
	},
	advanceTimersToNextTimer(steps = 1) {
		const active = installedClock();
		for (let step = steps; step > 0; step--) {
			active.next();
			active.tick(0);
			if (active.countTimers() === 0) break;
		}
		return vi;
	},
	runAllTimers() {
		installedClock().runAll();
		return vi;
	},
	async runAllTimersAsync() {
		await installedClock().runAllAsync();
		return vi;
	},
	runOnlyPendingTimers() {
		installedClock().runToLast();
		return vi;
	},
	clearAllTimers() {
		if (clock && !fakingDate) clock.reset();
		return vi;
	},
	getTimerCount() {
		return clock && !fakingDate ? clock.countTimers() : 0;
	},
};

Object.assign(vi, compat);

afterAll(() => {
	uninstall();
	for (const restore of accessorSpies) restore();
});

const forEachCase =
	<Case>(cases: readonly Case[]) =>
	(
		name: string,
		fn: (
			item: Case,
			context: { onTestFinished: typeof onTestFinished },
		) => void,
		options?: number | { timeout?: number },
	) =>
		test.each(cases.map((item): [Case] => [item]))(
			name,
			(item: Case) => fn(item, { onTestFinished }),
			options,
		);

Object.assign(test, { for: forEachCase, runIf: test.if, fails: test.failing });
Object.assign(describe, { runIf: describe.if });

Object.assign(expect, {
	poll: <T>(
		read: () => T | PromiseLike<T>,
		options: number | { timeout?: number; interval?: number } = {},
	) =>
		new Proxy(
			{},
			{
				get:
					(_target, matcher) =>
					(...expected: unknown[]) =>
						waitFor(async () => {
							const matchers = expect(await read());
							// oxlint-disable-next-line anti-slop/no-reflect-get -- expect.poll names its matcher at runtime, as Vitest's does.
							const check: unknown = Reflect.get(matchers, matcher);
							if (!(check instanceof Function)) {
								throw new TypeError(
									`expect.poll has no matcher ${String(matcher)}`,
								);
							}
							// oxlint-disable-next-line anti-slop/no-reflect-apply -- calls that runtime-named matcher on its own receiver.
							return Reflect.apply(check, matchers, expected);
						}, options),
			},
		),
});

// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns -- toMatchObject receives whatever value a test passes as its expected shape.
const asSubsetMatcher = (expected: unknown): unknown => {
	if (Array.isArray(expected)) return expected.map(asSubsetMatcher);
	if (!(expected instanceof Object)) return expected;
	const prototype: unknown = Object.getPrototypeOf(expected);
	if (prototype !== Object.prototype && prototype !== null) return expected;
	return expect.objectContaining(
		Object.fromEntries(
			Object.entries(expected).map(([key, entry]) => [
				key,
				asSubsetMatcher(entry),
			]),
		),
	);
};

expect.extend({
	toMatchObject(received, ...[expected]) {
		const pass = this.equals(received, asSubsetMatcher(expected));
		return {
			pass,
			message: () =>
				`expected ${this.utils.printReceived(received)} ${pass ? "not " : ""}to match ${this.utils.printExpected(expected)}`,
		};
	},
	toSatisfy(received, predicate: (value: typeof received) => boolean) {
		return {
			pass: predicate(received),
			message: () =>
				`expected ${this.utils.printReceived(received)} to satisfy ${predicate.name || "the predicate"}`,
		};
	},
	toHaveBeenCalledExactlyOnceWith(received, ...expected: unknown[]) {
		const mockState =
			received instanceof Function && "mock" in received
				? received.mock
				: undefined;
		const calls =
			mockState instanceof Object &&
			"calls" in mockState &&
			Array.isArray(mockState.calls)
				? mockState.calls
				: undefined;
		if (!calls) {
			return { pass: false, message: () => "expected a mock function" };
		}
		const pass = calls.length === 1 && this.equals(calls[0], expected);
		return {
			pass,
			message: () =>
				`expected the mock to be called exactly once with ${this.utils.printExpected(expected)}, received calls ${this.utils.printReceived(calls)}`,
		};
	},
	toMatchFileSnapshot(received, file: string) {
		if (!isText(received)) {
			return {
				pass: false,
				message: () => "toMatchFileSnapshot takes a string",
			};
		}
		const target = resolve(testDirectory(), file);
		const missing = !existsSync(target);
		if (
			process.env.UPDATE_FILE_SNAPSHOTS === "1" ||
			(missing && !process.env.CI)
		) {
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, received);
			return { pass: true, message: () => `wrote ${target}` };
		}
		if (missing) {
			return { pass: false, message: () => `snapshot ${target} is missing` };
		}
		const stored = readFileSync(target, "utf8");
		return {
			pass: stored === received,
			message: () =>
				`snapshot ${target} differs; rerun with UPDATE_FILE_SNAPSHOTS=1 to rewrite it\n${this.utils.printExpected(stored)}\n${this.utils.printReceived(received)}`,
		};
	},
});
