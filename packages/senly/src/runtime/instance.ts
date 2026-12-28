import { setTimeout as sleep } from "node:timers/promises";

import type { LogFieldInput, PublicLogger } from "@senly/logger";
import type { ConnectionOptions } from "bullmq";

const RUNTIME = Symbol.for("senly.runtime");

type RuntimeOwner = symbol | string | ConnectionOptions;
type Close = () => Promise<void>;

const PREVIOUS_CLOSE_WAIT_MS = 5_000;

interface SenlyRuntime {
	owners: Map<RuntimeOwner, Close>;
	warned: Set<string>;
}

// Kept on globalThis because `bun --hot` re-evaluates every module but keeps the old instance's workers running.
const senlyRuntime = (): SenlyRuntime => {
	// SAFETY: only this module writes the symbol key, always with a SenlyRuntime.
	const scope = globalThis as typeof globalThis & {
		[RUNTIME]?: SenlyRuntime;
	};
	scope[RUNTIME] ??= { owners: new Map(), warned: new Set() };
	return scope[RUNTIME];
};

export interface RunningSenly {
	/** Closes `close` when this instance is replaced; closers run last-registered first. */
	own(close: Close): void;
	close: Close;
}

/** Replace a previous worker for the same queue without closing other instances. */
export const replaceRunningSenly = async (
	owner: RuntimeOwner,
): Promise<RunningSenly> => {
	const runtime = senlyRuntime();
	const closers: Close[] = [];
	let closing: Promise<void> | undefined;
	const close = (): Promise<void> => {
		if (runtime.owners.get(owner) === close) runtime.owners.delete(owner);
		closing ??= (async () => {
			for (const closer of closers.splice(0).reverse()) {
				await Promise.allSettled([closer()]);
			}
		})();
		return closing;
	};
	const previous = runtime.owners.get(owner);
	runtime.owners.set(owner, close);
	// Closing workers stops them taking jobs at once; the wait is capped so a long job or a lost Redis cannot block startup.
	if (previous) {
		await Promise.race([
			previous(),
			sleep(PREVIOUS_CLOSE_WAIT_MS, undefined, { ref: false }),
		]);
	}
	return {
		own(closer) {
			if (closing) void Promise.allSettled([closer()]);
			else closers.push(closer);
		},
		close,
	};
};

/** Close all currently running instances on process shutdown. */
export const closeRunningSenly = async (): Promise<void> => {
	const owners = senlyRuntime().owners;
	await Promise.all([...owners.values()].map((close) => close()));
};

/** Logs a startup warning the first time any Senly instance in this process reaches it. */
export const logStartupWarning = (
	logger: PublicLogger,
	message: string,
	fields: LogFieldInput & { action: string },
): void => {
	const { warned } = senlyRuntime();
	if (warned.has(fields.action)) return;
	warned.add(fields.action);
	logger.logWarning(message, fields);
};
