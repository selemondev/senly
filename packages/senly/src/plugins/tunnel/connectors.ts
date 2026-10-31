import type { Connector } from "./cloudflared";

const CONNECTORS = Symbol.for("senly.tunnel.connectors");

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const stopAll = (connectors: Map<string, Connector>) => {
	for (const connector of connectors.values()) void connector.stop();
};

/** Process-wide tunnel connectors, kept on globalThis so `bun --hot` reloads share them and their exit handlers. */
export const runningConnectors = (): Map<string, Connector> => {
	const scope = globalThis as typeof globalThis & {
		[CONNECTORS]?: Map<string, Connector>;
	};
	if (scope[CONNECTORS]) return scope[CONNECTORS];
	const connectors = new Map<string, Connector>();
	scope[CONNECTORS] = connectors;
	process.on("exit", () => stopAll(connectors));
	for (const signal of STOP_SIGNALS) {
		const onSignal = () => {
			stopAll(connectors);
			process.off(signal, onSignal);
			// Re-raise only when no other handler owns shutdown, so the default exit still happens.
			if (process.listenerCount(signal) === 0)
				process.kill(process.pid, signal);
		};
		process.on(signal, onSignal);
	}
	return connectors;
};
