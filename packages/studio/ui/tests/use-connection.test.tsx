// @vitest-environment happy-dom
import {
	QueryClient,
	QueryClientProvider,
	useQuery,
} from "@tanstack/react-query";
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ConnectorError } from "../src/lib/connector";
import type { Handshake } from "../src/lib/connector";
import { useConnection } from "../src/shell/use-connection";
import type { Connection } from "../src/shell/use-connection";
import {
	shownCheck,
	useConnectionCheck,
} from "../src/shell/use-connection-check";
import type {
	ConnectionCheck,
	ConnectionCheckState,
} from "../src/shell/use-connection-check";

const HANDSHAKE: Handshake = {
	connectorVersion: "0.4.0",
	protocolVersion: "1.0",
	apiVersion: "2026-10-01",
	appName: "Acme",
	environment: "development",
	readOnly: false,
};

const UNREACHABLE = new ConnectorError("unreachable", "fetch failed");

let root: Root | null = null;
let host: HTMLElement | null = null;

const mount = async (element: ReactElement): Promise<void> => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root?.render(element);
	});
};

beforeAll(() => {
	Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	host?.remove();
	root = null;
	host = null;
});

describe("useConnection", () => {
	const answers: Array<Handshake | Error | Promise<Handshake>> = [];
	const seen: Connection[] = [];
	const client = new QueryClient();

	beforeEach(() => {
		client.clear();
		answers.length = 0;
		seen.length = 0;
	});

	const Probe = () => {
		const result = useQuery({
			queryKey: ["handshake"],
			queryFn: async () => {
				const answer = await answers.shift();
				if (answer === undefined || answer instanceof Error) {
					throw answer ?? new Error("no answer queued");
				}
				return answer;
			},
			retry: false,
			refetchOnMount: false,
			staleTime: Number.POSITIVE_INFINITY,
		});
		seen.push(useConnection(result));
		return null;
	};

	const latest = (): Connection => {
		const connection = seen.at(-1);
		if (connection === undefined) throw new Error("Probe never rendered");
		return connection;
	};

	const settle = async (work: () => Promise<void>): Promise<void> => {
		await act(async () => {
			await work();
			const notified = Promise.withResolvers<void>();
			setTimeout(notified.resolve, 0);
			await notified.promise;
		});
	};

	const poll = async (
		answer: Handshake | Error | Promise<Handshake>,
	): Promise<void> => {
		answers.push(answer);
		await settle(() => client.refetchQueries({ queryKey: ["handshake"] }));
	};

	const mountProbe = async (first: Handshake | Error): Promise<void> => {
		answers.push(first);
		await mount(
			<QueryClientProvider client={client}>
				<Probe />
			</QueryClientProvider>,
		);
		await settle(async () => {
			await client
				.getQueryCache()
				.find({ queryKey: ["handshake"] })
				?.promise?.catch(() => undefined);
		});
	};

	it("follows handshake results through connected, disconnected and back", async () => {
		await mountProbe(HANDSHAKE);
		expect(latest()).toMatchObject({
			state: "connected",
			handshake: HANDSHAKE,
			error: null,
		});

		await poll(UNREACHABLE);
		expect(latest()).toMatchObject({
			state: "connected",
			handshake: HANDSHAKE,
			error: UNREACHABLE,
		});

		const secondFailure = new ConnectorError("unreachable", "fetch failed");
		await poll(secondFailure);
		expect(latest()).toMatchObject({
			state: "disconnected",
			handshake: HANDSHAKE,
			error: secondFailure,
		});

		await poll({ ...HANDSHAKE, readOnly: true });
		expect(latest()).toMatchObject({
			state: "connected",
			handshake: { ...HANDSHAKE, readOnly: true },
			error: null,
		});
	});

	it("counts a cached failed poll once when the shell mounts again", async () => {
		await mountProbe(HANDSHAKE);
		await poll(UNREACHABLE);
		expect(latest()).toMatchObject({ state: "connected", error: UNREACHABLE });

		await act(async () => {
			root?.unmount();
		});
		host?.remove();
		seen.length = 0;
		await mount(
			<QueryClientProvider client={client}>
				<Probe />
			</QueryClientProvider>,
		);
		expect(seen.map((connection) => connection.state)).not.toContain(
			"disconnected",
		);
		expect(latest()).toMatchObject({
			state: "connected",
			handshake: HANDSHAKE,
			error: UNREACHABLE,
		});

		await poll(new ConnectorError("unreachable", "fetch failed"));
		expect(latest()).toMatchObject({ state: "disconnected" });
	});

	it("keeps the failure through a retry and clears it on the first handshake", async () => {
		await mountProbe(UNREACHABLE);
		expect(latest()).toEqual({
			state: "failed",
			handshake: null,
			error: UNREACHABLE,
			at: expect.any(Number),
		});

		const retry = Promise.withResolvers<Handshake>();
		answers.push(retry.promise);
		let retrying: Promise<void> = Promise.resolve();
		await act(async () => {
			retrying = client.refetchQueries({ queryKey: ["handshake"] });
		});
		expect(latest()).toMatchObject({ state: "failed", error: UNREACHABLE });

		await settle(async () => {
			retry.resolve(HANDSHAKE);
			await retrying;
		});
		expect(latest()).toMatchObject({
			state: "connected",
			handshake: HANDSHAKE,
			error: null,
		});
	});
});

describe("useConnectionCheck", () => {
	let check: ConnectionCheckState | null = null;

	const Probe = ({ run }: { run: () => Promise<Error | null> }) => {
		check = useConnectionCheck(run);
		return null;
	};

	const current = (): ConnectionCheckState => {
		if (check === null) throw new Error("Probe never rendered");
		return check;
	};

	it("ends the check and reports the failure when the check throws", async () => {
		const thrown = new TypeError("refetch exploded");
		const run = Promise.withResolvers<Error | null>();
		await mount(<Probe run={() => run.promise} />);

		let pending: Promise<void> = Promise.resolve();
		await act(async () => {
			pending = current().check();
		});
		expect(current().checking).toBe(true);

		await act(async () => {
			run.reject(thrown);
			await pending;
		});
		expect(current().checking).toBe(false);
		expect(current().lastCheck?.error).toBe(thrown);
	});

	it("records the error a finished check returns", async () => {
		await mount(<Probe run={() => Promise.resolve(UNREACHABLE)} />);
		await act(async () => {
			await current().check();
		});
		expect(current().checking).toBe(false);
		expect(current().lastCheck?.error).toBe(UNREACHABLE);
	});
});

describe("shownCheck", () => {
	const ok = (seconds: number): ConnectionCheck => ({
		error: null,
		at: new Date(seconds * 1000),
	});
	const lost = (seconds: number): ConnectionCheck => ({
		error: UNREACHABLE,
		at: new Date(seconds * 1000),
	});

	it("shows nothing while the polls succeed and no one checked", () => {
		expect(shownCheck(null, ok(10))).toBeNull();
		expect(shownCheck(null, null)).toBeNull();
	});

	it("shows a failed poll even when no one checked", () => {
		expect(shownCheck(null, lost(10))).toEqual(lost(10));
	});

	it("shows a manual check over an older poll", () => {
		expect(shownCheck(lost(20), ok(10))).toEqual(lost(20));
	});

	it("shows a newer poll over an older manual check", () => {
		expect(shownCheck(ok(10), lost(20))).toEqual(lost(20));
		expect(shownCheck(lost(10), ok(20))).toEqual(ok(20));
	});
});
