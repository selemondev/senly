import type { Relay } from "./client";

const RELAYS = Symbol.for("senly.tunnel.relays");

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const stopAll = (relays: Map<string, Relay>) => {
	for (const relay of relays.values()) void relay.stop();
};

/** Process-wide tunnel relays, kept on globalThis so `bun --hot` reloads share them and their exit handlers. */
export const runningRelays = (): Map<string, Relay> => {
	// SAFETY: `globalThis` is extended with a private `Symbol.for` slot so hot reloads share the same relay map.
	const scope = globalThis as typeof globalThis & {
		[RELAYS]?: Map<string, Relay>;
	};
	if (scope[RELAYS]) return scope[RELAYS];
	const relays = new Map<string, Relay>();
	scope[RELAYS] = relays;
	process.on("exit", () => stopAll(relays));
	for (const signal of STOP_SIGNALS) {
		const onSignal = () => {
			stopAll(relays);
			process.off(signal, onSignal);
			// Re-raise only when no other handler owns shutdown, so the default exit still happens.
			if (process.listenerCount(signal) === 0)
				process.kill(process.pid, signal);
		};
		process.on(signal, onSignal);
	}
	return relays;
};
