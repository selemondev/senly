/// <reference types="bun" />

declare module "vitest" {
	import type { Mock, vi as bunVi } from "bun:test";

	import type { Config } from "@sinonjs/fake-timers";

	export * from "bun:test";

	type Procedure<F> = F extends (...args: infer A) => infer R
		? (...args: A) => R
		: F extends new (...args: infer A) => infer R
			? (...args: A) => R
			: never;

	export type MockInstance<T = (...args: never[]) => unknown> = Mock<
		Procedure<T>
	>;

	type ReplacedKeys =
		| "spyOn"
		| "restoreAllMocks"
		| "useFakeTimers"
		| "useRealTimers"
		| "advanceTimersByTime"
		| "advanceTimersToNextTimer"
		| "runAllTimers"
		| "runOnlyPendingTimers"
		| "getTimerCount"
		| "clearAllTimers"
		| "isFakeTimers";

	interface VitestCompat {
		spyOn<T extends object, K extends keyof T>(
			object: T,
			method: K,
		): MockInstance<T[K]>;
		spyOn<T extends object, K extends keyof T>(
			object: T,
			property: K,
			access: "get",
		): MockInstance<() => T[K]>;
		spyOn<T extends object, K extends keyof T>(
			object: T,
			property: K,
			access: "set",
		): MockInstance<(value: T[K]) => void>;
		restoreAllMocks(): VitestCompat;
		stubEnv(name: string, value: string | undefined): VitestCompat;
		unstubAllEnvs(): VitestCompat;
		stubGlobal(name: PropertyKey, value: unknown): VitestCompat;
		unstubAllGlobals(): VitestCompat;
		setConfig(config: { testTimeout?: number; hookTimeout?: number }): void;
		waitFor<T>(
			callback: () => T | PromiseLike<T>,
			options?: number | { timeout?: number; interval?: number },
		): Promise<T>;
		hoisted<T>(factory: () => T): T;
		mocked<T>(
			item: T,
		): T extends (...args: never[]) => unknown ? T & Mock<T> : T;
		doMock(id: string, factory: () => unknown): void;
		doUnmock(id: string): void;
		resetModules(): VitestCompat;
		useFakeTimers(config?: Config): VitestCompat;
		useRealTimers(): VitestCompat;
		isFakeTimers(): boolean;
		setSystemTime(now: Date | number | string): VitestCompat;
		advanceTimersByTime(ms: number): VitestCompat;
		advanceTimersByTimeAsync(ms: number): Promise<VitestCompat>;
		advanceTimersToNextTimer(steps?: number): VitestCompat;
		runAllTimers(): VitestCompat;
		runAllTimersAsync(): Promise<VitestCompat>;
		runOnlyPendingTimers(): VitestCompat;
		clearAllTimers(): VitestCompat;
		getTimerCount(): number;
	}

	export const vi: Omit<typeof bunVi, ReplacedKeys> & VitestCompat;
}

declare module "bun:test" {
	interface Matchers<T = unknown> {
		toBe(expected: unknown): void;
		toEqual(expected: unknown): void;
		toStrictEqual(expected: unknown): void;
		toContain(expected: unknown): void;
		toContainEqual(expected: unknown): void;
		toBeOneOf(expected: Iterable<unknown>): void;
		toHaveBeenCalledExactlyOnceWith(...expected: unknown[]): void;
		toMatchFileSnapshot(file: string): Promise<void>;
	}

	interface Expect {
		poll<T>(
			read: () => T | PromiseLike<T>,
			options?: number | { timeout?: number; interval?: number },
		): {
			[K in keyof Matchers<Awaited<T>>]: Matchers<Awaited<T>>[K] extends (
				...args: infer A
			) => unknown
				? (...args: A) => Promise<void>
				: never;
		};
		objectContaining<T = unknown>(expected: Partial<T>): AsymmetricMatcher;
		toSatisfy<T>(predicate: (value: T) => boolean): AsymmetricMatcher;
		getState(): { currentTestName: string | undefined };
	}

	interface Test<T extends ReadonlyArray<unknown>> {
		runIf(condition: boolean): Test<T>;
		fails: Test<T>;
		for<const Case>(
			cases: readonly Case[],
		): (
			label: string,
			fn: (
				item: Case,
				context: { onTestFinished: typeof onTestFinished },
			) => void | Promise<unknown>,
			options?: number | TestOptions,
		) => void;
	}

	interface Describe<T extends Readonly<any[]>> {
		runIf(condition: boolean): Describe<T>;
	}
}
