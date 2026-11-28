import { describe, expect, it, vi } from "vitest";

import type { WalletConnectPairInput, WalletPairing } from "../../src/wallet";
import {
	createWalletConnectTransport,
	WALLETCONNECT_LINK_FORMATS,
	type WalletConnectProvider,
	type WalletConnectProviderEvent,
	type WalletConnectProviderConnect,
	type WalletConnectProviderInit,
	type WalletConnectProviderRequest,
	type WalletConnectProviderSession,
} from "../../src/wallets/walletconnect-transport";
import {
	SIMULATED_ACCOUNT,
	SIMULATED_PAIRING_URI,
	SIMULATED_WALLETCONNECT_PROJECT_ID,
} from "../support/wallet-simulation";

const PAIR: WalletConnectPairInput = {
	projectId: SIMULATED_WALLETCONNECT_PROJECT_ID,
	network: { id: "base", chainId: "8453", name: "Base" },
	namespaces: {
		eip155: {
			chains: ["eip155:8453"],
			methods: ["eth_sendTransaction"],
			events: ["chainChanged", "accountsChanged"],
		},
	},
};

const sessionOn = (
	chain: string,
	methods: readonly string[] = ["eth_sendTransaction"],
): WalletConnectProviderSession => ({
	namespaces: {
		eip155: { accounts: [`${chain}:${SIMULATED_ACCOUNT}`], methods },
	},
	peer: {
		metadata: {
			redirect: {
				native: "wallet://",
				universal: "https://wallet.example/app",
			},
		},
	},
});

type ProviderListener = (value: string & WalletConnectProviderEvent) => void;

function simulatedProvider(restored?: WalletConnectProviderSession) {
	const listeners = new Map<string, Set<ProviderListener>>();
	const connects: WalletConnectProviderConnect[] = [];
	const requests: { method: string; chain: string }[] = [];
	let disconnects = 0;
	const emit = (event: string, value: string | WalletConnectProviderEvent) => {
		for (const listener of listeners.get(event) ?? [])
			// SAFETY: each event's listener takes the payload the test emits for that event.
			listener(value as string & WalletConnectProviderEvent);
	};
	const provider: WalletConnectProvider = {
		session: restored,
		connect: async (input) => {
			connects.push(input);
			emit("display_uri", SIMULATED_PAIRING_URI);
			provider.session = sessionOn("eip155:8453");
			return provider.session;
		},
		request: async (request, chain) => {
			requests.push({ method: request.method, chain });
			return `0x${"1".repeat(64)}`;
		},
		disconnect: async () => {
			disconnects += 1;
		},
		abortPairingAttempt: () => undefined,
		on: (event: string, listener: ProviderListener) => {
			const set = listeners.get(event) ?? new Set();
			set.add(listener);
			listeners.set(event, set);
		},
		removeListener: (event: string, listener: ProviderListener) => {
			listeners.get(event)?.delete(listener);
		},
	};
	return {
		provider,
		connects,
		requests,
		emit,
		get disconnects() {
			return disconnects;
		},
		get listenerCount() {
			return [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
		},
	};
}

function transportWith(provider: WalletConnectProvider) {
	const inits: WalletConnectProviderInit[] = [];
	const transport = createWalletConnectTransport({
		app: { name: "Senly Checkout", description: "Pay for Pro", icon: null },
		init: async (input) => {
			inits.push(input);
			return provider;
		},
	});
	return { transport, inits };
}

describe("walletConnect transport", () => {
	it("creates the library object on the first connect only and reuses it", async () => {
		const simulated = simulatedProvider();
		const { transport, inits } = transportWith(simulated.provider);
		expect(inits).toHaveLength(0);
		await transport.connect(
			PAIR,
			() => undefined,
			new AbortController().signal,
		);
		await transport.connect(
			PAIR,
			() => undefined,
			new AbortController().signal,
		);
		expect(inits).toHaveLength(1);
		expect(inits[0]?.projectId).toBe(SIMULATED_WALLETCONNECT_PROJECT_ID);
	});

	it("sends name, description, page origin and icons with no redirect", async () => {
		const simulated = simulatedProvider();
		const { transport, inits } = transportWith(simulated.provider);
		await transport.connect(
			PAIR,
			() => undefined,
			new AbortController().signal,
		);
		expect(inits[0]?.metadata).toEqual({
			name: "Senly Checkout",
			description: "Pay for Pro",
			url: globalThis.location?.origin ?? "",
			icons: [],
		});
		expect(Object.keys(inits[0]?.metadata ?? {})).not.toContain("redirect");
	});

	it("proposes the namespaces it was given and hands the display_uri link to onPairing with the pinned wallet links", async () => {
		const simulated = simulatedProvider();
		const { transport } = transportWith(simulated.provider);
		const pairings: WalletPairing[] = [];
		const session = await transport.connect(
			PAIR,
			(pairing) => pairings.push(pairing),
			new AbortController().signal,
		);
		expect(simulated.connects).toEqual([
			{
				optionalNamespaces: {
					eip155: {
						chains: ["eip155:8453"],
						methods: ["eth_sendTransaction"],
						events: ["chainChanged", "accountsChanged"],
					},
				},
			},
		]);
		expect(pairings).toEqual([
			{
				uri: SIMULATED_PAIRING_URI,
				links: WALLETCONNECT_LINK_FORMATS.map((row) => ({
					walletId: row.walletId,
					name: row.name,
					href: row.format.replace(
						"{uri}",
						encodeURIComponent(SIMULATED_PAIRING_URI),
					),
				})),
			},
		]);
		expect(session.account).toBe(SIMULATED_ACCOUNT);
		expect(session.appLink).toBe("https://wallet.example/app");
		expect(simulated.listenerCount).toBe(0);
	});

	it("returns a restored session with an account on the chain without pairing again", async () => {
		const simulated = simulatedProvider(sessionOn("eip155:8453"));
		const { transport } = transportWith(simulated.provider);
		const pairings: WalletPairing[] = [];
		const session = await transport.connect(
			PAIR,
			(pairing) => pairings.push(pairing),
			new AbortController().signal,
		);
		expect(simulated.connects).toHaveLength(0);
		expect(pairings).toHaveLength(0);
		expect(session.accounts()).toEqual([`eip155:8453:${SIMULATED_ACCOUNT}`]);
	});

	it("pairs again when the restored session holds no account on the chain", async () => {
		const simulated = simulatedProvider(sessionOn("eip155:1"));
		const { transport } = transportWith(simulated.provider);
		await transport.connect(
			PAIR,
			() => undefined,
			new AbortController().signal,
		);
		expect(simulated.connects).toHaveLength(1);
	});

	it("sends requests on the named chain, reports session events and ends the session on disconnect", async () => {
		const simulated = simulatedProvider();
		const { transport } = transportWith(simulated.provider);
		const session = await transport.connect(
			PAIR,
			() => undefined,
			new AbortController().signal,
		);
		await session.request(
			{
				chain: "eip155:8453",
				method: "eth_sendTransaction",
				params: [
					{ from: SIMULATED_ACCOUNT, to: SIMULATED_ACCOUNT, data: "0x" },
				],
			},
			new AbortController().signal,
		);
		expect(simulated.requests).toEqual([
			{ method: "eth_sendTransaction", chain: "eip155:8453" },
		]);
		const events: string[] = [];
		const stop = session.watch((event) =>
			events.push(
				event.type === "ended"
					? "ended"
					: `${event.name}:${event.values.join(",")}`,
			),
		);
		simulated.emit("session_event", {
			id: 1,
			topic: "session-topic",
			params: {
				event: { name: "chainChanged", data: 8453 },
				chainId: "eip155:8453",
			},
		});
		simulated.emit("session_delete", "");
		stop();
		expect(events).toEqual(["chainChanged:8453", "ended"]);
		expect(simulated.listenerCount).toBe(0);
		await session.disconnect();
		expect(simulated.disconnects).toBe(1);
	});

	it("rejects with an abort and stops the pairing attempt when the signal aborts", async () => {
		const simulated = simulatedProvider();
		let aborted = 0;
		simulated.provider.abortPairingAttempt = () => {
			aborted += 1;
		};
		let pairing = false;
		simulated.provider.connect = () => {
			pairing = true;
			return Promise.withResolvers<WalletConnectProviderSession>().promise;
		};
		const { transport } = transportWith(simulated.provider);
		const controller = new AbortController();
		const connecting = transport.connect(
			PAIR,
			() => undefined,
			controller.signal,
		);
		await vi.waitFor(() => expect(pairing).toBe(true));
		controller.abort();
		await expect(connecting).rejects.toThrow();
		expect(aborted).toBe(1);
	});

	it("passes an object of params through and reads the transaction id from the named result field", async () => {
		const simulated = simulatedProvider();
		const sent: WalletConnectProviderRequest[] = [];
		simulated.provider.request = async (request) => {
			sent.push(request);
			return { signature: "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnb" };
		};
		const { transport } = transportWith(simulated.provider);
		const session = await transport.connect(
			PAIR,
			() => undefined,
			new AbortController().signal,
		);
		const txId = await session.request(
			{
				chain: "eip155:8453",
				method: "solana_signAndSendTransaction",
				params: { transaction: "AQAB" },
				resultField: "signature",
			},
			new AbortController().signal,
		);
		expect(txId).toBe("5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnb");
		expect(sent).toEqual([
			{
				method: "solana_signAndSendTransaction",
				params: { transaction: "AQAB" },
			},
		]);
	});

	it("keeps the code of a plain JSON-RPC rejection from a request", async () => {
		const simulated = simulatedProvider();
		simulated.provider.request = () =>
			Promise.reject({ code: 5000, message: "User rejected." });
		const { transport } = transportWith(simulated.provider);
		const session = await transport.connect(
			PAIR,
			() => undefined,
			new AbortController().signal,
		);
		const failure = await session
			.request(
				{ chain: "eip155:8453", method: "eth_sendTransaction", params: [] },
				new AbortController().signal,
			)
			.then(
				() => null,
				(error) => error,
			);
		expect(failure).toBeInstanceOf(Error);
		expect(failure).toMatchObject({ code: 5000, message: "User rejected." });
	});

	it("rejects a declined pairing with user_rejected, which the flow notes as connection_declined", async () => {
		const simulated = simulatedProvider();
		simulated.provider.connect = () =>
			Promise.reject({ code: 5000, message: "User rejected." });
		const { transport } = transportWith(simulated.provider);
		await expect(
			transport.connect(PAIR, () => undefined, new AbortController().signal),
		).rejects.toMatchObject({ code: "user_rejected" });
	});

	it("disconnects and rejects with network_not_supported when the approved session lacks eth_sendTransaction", async () => {
		const simulated = simulatedProvider();
		simulated.provider.connect = async () => {
			simulated.provider.session = sessionOn("eip155:8453", ["personal_sign"]);
			return simulated.provider.session;
		};
		const { transport } = transportWith(simulated.provider);
		await expect(
			transport.connect(PAIR, () => undefined, new AbortController().signal),
		).rejects.toMatchObject({ code: "network_not_supported" });
		expect(simulated.disconnects).toBe(1);
	});

	it("disconnects a session the wallet approves after the pairing was aborted", async () => {
		const simulated = simulatedProvider();
		const approval = Promise.withResolvers<WalletConnectProviderSession>();
		simulated.provider.connect = () => approval.promise;
		const { transport } = transportWith(simulated.provider);
		const controller = new AbortController();
		const connecting = transport.connect(
			PAIR,
			() => undefined,
			controller.signal,
		);
		await vi.waitFor(() => expect(simulated.listenerCount).toBe(1));
		controller.abort();
		await expect(connecting).rejects.toThrow();
		approval.resolve(sessionOn("eip155:8453"));
		await vi.waitFor(() => expect(simulated.disconnects).toBe(1));
	});
});
