import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import {
	ANVIL_DEFAULT_RECIPIENT,
	ANVIL_DEFAULT_SENDER,
	type AnvilHarness,
	anvilUnavailableReason,
	createAnvilHarness,
	MINIMAL_ERC20_RUNTIME_BYTECODE,
} from "../../../senly/tests/support/evm/anvil-harness";
import {
	isWalletConnectorError,
	type WalletConnector,
	WALLET_DISCOVERY_WINDOW_MS,
	type WalletInfo,
	type WalletNetwork,
	type WalletSession,
	type WalletWatchEvent,
} from "../../src/wallet";
import {
	listWallets,
	walletNetwork,
	walletsSharingName,
} from "../../src/wallet-resolve";
import { METAMASK_DAPP_LINK, evmWallets } from "../../src/wallets/evm";
import {
	announceEip1193,
	SimulatedProviderError,
	type SimulatedRpc,
	simulatedEip1193,
} from "../support/eip1193-simulation";
import {
	SIMULATED_NETWORKS,
	SIMULATED_PAIRING_URI,
	SIMULATED_RECIPIENT,
	SIMULATED_WALLETCONNECT_PROJECT_ID,
	type SimulatedWalletConnectOptions,
	simulatedWalletConnect,
} from "../support/wallet-simulation";

const ETHEREUM = SIMULATED_NETWORKS.find(
	(network) => network.id === "ethereum",
);
const BASE = SIMULATED_NETWORKS.find((network) => network.id === "base");
const POLYGON = SIMULATED_NETWORKS.find((network) => network.id === "polygon");
if (!ETHEREUM || !BASE || !POLYGON) throw new Error("fixture networks missing");

const USDC = ETHEREUM.assets.find((asset) => asset.symbol === "USDC");
const USDT = ETHEREUM.assets.find((asset) => asset.symbol === "USDT");
if (!USDC || !USDT) throw new Error("fixture assets missing");

const NO_OUTPUT_ERC20_RUNTIME_BYTECODE = MINIMAL_ERC20_RUNTIME_BYTECODE.replace(
	"600160005260206000f3",
	"00".repeat(10),
);
const TRANSFER_TOPIC =
	"0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const EMPTY_ACCOUNT = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const AMOUNT = "10354213";
const CHECKOUT_URL = "https://pay.example.com/c/cs_pro_monthly?lang=en";

const unavailable = anvilUnavailableReason();

function errorCodeOf(error: Error): string | null {
	return isWalletConnectorError(error) ? error.code : null;
}

async function rejection(
	promise: Promise<object | undefined | void>,
): Promise<string | null> {
	try {
		await promise;
		return null;
	} catch (error) {
		return error instanceof Error ? errorCodeOf(error) : null;
	}
}

function anvilRpc(rpcUrl: string): SimulatedRpc {
	let id = 0;
	return async (method, params) => {
		id += 1;
		const response = await fetch(rpcUrl, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
		});
		// SAFETY: Anvil answers with a JSON-RPC 2.0 envelope.
		const payload = (await response.json()) as {
			result?: string | string[] | null;
			error?: { code: number; message: string };
		};
		if (payload.error)
			throw new SimulatedProviderError(
				payload.error.code,
				payload.error.message,
			);
		return payload.result ?? null;
	};
}

function discoverOnce(connector: WalletConnector): readonly WalletInfo[] {
	let found: readonly WalletInfo[] = [];
	connector.discover((wallets) => {
		found = wallets;
	})();
	return found;
}

describe.skipIf(unavailable !== null)(
	"evmWallets with an EIP-6963 wallet backed by anvil",
	() => {
		let anvil: AnvilHarness;
		const ethereum: WalletNetwork = walletNetwork(ETHEREUM);

		beforeAll(async () => {
			anvil = await createAnvilHarness({ chainId: 1 });
			await anvil.rpc("anvil_setCode", [
				USDC.assetId,
				MINIMAL_ERC20_RUNTIME_BYTECODE,
			]);
			await anvil.rpc("anvil_setCode", [
				USDT.assetId,
				NO_OUTPUT_ERC20_RUNTIME_BYTECODE,
			]);
			await anvil.rpc("anvil_setBalance", [EMPTY_ACCOUNT, "0x0"]);
			await anvil.rpc("anvil_impersonateAccount", [EMPTY_ACCOUNT]);
		}, 120_000);

		afterAll(async () => {
			await anvil?.teardown();
		});

		const announcedWallet = (account = ANVIL_DEFAULT_SENDER) => {
			const wallet = simulatedEip1193({
				account,
				chainId: 8453,
				knownChains: [1, 8453],
				rpcChainId: 1,
				rpc: anvilRpc(anvil.rpcUrl),
			});
			const client = evmWallets();
			const seen: WalletInfo[][] = [];
			const stop = client.connector.discover((wallets) => {
				seen.push([...wallets]);
			});
			announceEip1193(wallet.provider, {
				uuid: crypto.randomUUID(),
				name: "Anvil Wallet",
				icon: "data:image/svg+xml;base64,PHN2Zy8+",
				rdns: `dev.senly.anvil.${crypto.randomUUID()}`,
			});
			stop();
			const listed = seen
				.at(-1)
				?.find((entry) => entry.name === "Anvil Wallet");
			if (!listed) throw new Error("the announced wallet was not discovered");
			return { wallet, client, walletId: listed.id };
		};

		const connectAndSwitch = async (account = ANVIL_DEFAULT_SENDER) => {
			const fixture = announcedWallet(account);
			const signal = new AbortController().signal;
			const session = await fixture.client.connector.connect(
				{
					walletId: fixture.walletId,
					network: ethereum,
					walletConnectProjectId: null,
				},
				signal,
			);
			await fixture.client.connector.ensureNetwork(
				{ session, network: ethereum },
				signal,
			);
			return { ...fixture, session, signal };
		};

		it.each([
			["USDC", USDC.assetId],
			["the USDT-style token with no transfer output", USDT.assetId],
			[
				"USDC by the server's CAIP-19 asset id",
				`eip155:1/erc20:${USDC.assetId.toLowerCase()}`,
			],
			[
				"the USDT-style token by the server's CAIP-19 asset id",
				`eip155:1/erc20:${USDT.assetId.toLowerCase()}`,
			],
		])(
			"completes connect, ensureNetwork and send for %s",
			async (_label, assetId) => {
				const { wallet, client, session, signal } = await connectAndSwitch();
				expect(session.account.toLowerCase()).toBe(
					ANVIL_DEFAULT_SENDER.toLowerCase(),
				);
				expect(wallet.chainId).toBe(1);
				const { txId } = await client.connector.send(
					{
						session,
						network: ethereum,
						assetId,
						to: ANVIL_DEFAULT_RECIPIENT,
						amount: AMOUNT,
						decimals: 6,
						paymentUri: null,
					},
					signal,
				);
				type Receipt = {
					status: string;
					to: string;
					logs: { topics: string[] }[];
				};
				const receipt = await vi.waitFor(async () => {
					const mined = await anvil.rpc<Receipt | null>(
						"eth_getTransactionReceipt",
						[txId],
					);
					if (mined === null) throw new Error("not mined yet");
					return mined;
				});
				expect(receipt.status).toBe("0x1");
				expect(receipt.to.toLowerCase()).toBe(
					assetId.split(":").at(-1)?.toLowerCase(),
				);
				expect(receipt.logs[0]?.topics[0]).toBe(TRANSFER_TOPIC);
				expect(wallet.sendRequests).toBe(1);
				const sent = wallet.requests.find(
					(request) => request.method === "eth_sendTransaction",
				);
				expect(Object.keys(Object(sent?.params?.[0])).sort()).toEqual([
					"data",
					"from",
					"to",
				]);
			},
		);

		it("rejects send with insufficient_fee_funds when the wallet holds no native balance", async () => {
			const { wallet, client, session, signal } =
				await connectAndSwitch(EMPTY_ACCOUNT);
			const code = await rejection(
				client.connector.send(
					{
						session,
						network: ethereum,
						assetId: USDC.assetId,
						to: ANVIL_DEFAULT_RECIPIENT,
						amount: AMOUNT,
						decimals: 6,
						paymentUri: null,
					},
					signal,
				),
			);
			expect(code).toBe("insufficient_fee_funds");
			expect(wallet.sendRequests).toBe(1);
		});

		it("rejects send with network_not_supported and sends nothing when the wallet moved chain after ensureNetwork", async () => {
			const { wallet, client, session, signal } = await connectAndSwitch();
			wallet.switchTo(8453);
			const code = await rejection(
				client.connector.send(
					{
						session,
						network: ethereum,
						assetId: USDC.assetId,
						to: ANVIL_DEFAULT_RECIPIENT,
						amount: AMOUNT,
						decimals: 6,
						paymentUri: null,
					},
					signal,
				),
			);
			expect(code).toBe("network_not_supported");
			expect(wallet.sendRequests).toBe(0);
		});

		it("maps an abort during send to outcome_unknown after exactly one wallet request", async () => {
			const { wallet, client, session } = await connectAndSwitch();
			const controller = new AbortController();
			wallet.holdSends();
			const sending = rejection(
				client.connector.send(
					{
						session,
						network: ethereum,
						assetId: USDC.assetId,
						to: ANVIL_DEFAULT_RECIPIENT,
						amount: AMOUNT,
						decimals: 6,
						paymentUri: null,
					},
					controller.signal,
				),
			);
			await vi.waitFor(() => expect(wallet.sendRequests).toBe(1));
			controller.abort();
			expect(await sending).toBe("outcome_unknown");
			wallet.releaseSends();
			expect(wallet.sendRequests).toBe(1);
		});

		it("follows chainChanged and accountsChanged and detaches on disconnect", async () => {
			const { wallet, client, session } = await connectAndSwitch();
			const events: WalletWatchEvent[] = [];
			client.connector.watch(session, (event) => events.push(event));
			expect(wallet.openListeners).toBe(3);
			wallet.switchTo(8453);
			expect(events).toEqual([{ type: "network", chainId: "8453" }]);
			await client.connector.disconnect(session);
			expect(wallet.openListeners).toBe(0);
		});
	},
);

describe("evmWallets discovery", () => {
	afterEach(() => {
		vi.useRealTimers();
		Reflect.deleteProperty(globalThis, "window");
	});

	it("lists window.ethereum as Browser wallet once 400 ms pass with no announcement", async () => {
		vi.useFakeTimers();
		const wallet = simulatedEip1193({
			account: SIMULATED_RECIPIENT,
			chainId: 1,
			knownChains: [1],
			rpcChainId: 1,
			rpc: async () => null,
		});
		Object.defineProperty(globalThis, "window", {
			value: { ethereum: wallet.provider },
			configurable: true,
		});
		const client = evmWallets();
		const seen: (readonly WalletInfo[])[] = [];
		const stop = client.connector.discover((wallets) => seen.push(wallets));
		expect(seen.at(-1)).toEqual([]);
		await vi.advanceTimersByTimeAsync(WALLET_DISCOVERY_WINDOW_MS - 1);
		expect(seen.at(-1)).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(seen.at(-1)).toEqual([
			{ id: "browser", name: "Browser wallet", icon: null, via: "injected" },
		]);
		stop();
	});

	it("lists a passed provider as the browser wallet without waiting", () => {
		const wallet = simulatedEip1193({
			account: SIMULATED_RECIPIENT,
			chainId: 1,
			knownChains: [1],
			rpcChainId: 1,
			rpc: async () => null,
		});
		expect(
			discoverOnce(evmWallets({ provider: wallet.provider }).connector),
		).toEqual([
			{ id: "browser", name: "Browser wallet", icon: null, via: "injected" },
		]);
	});

	it("lists Browser wallet for every discoverer open when the 400 ms window closes", async () => {
		vi.useFakeTimers();
		const wallet = simulatedEip1193({
			account: SIMULATED_RECIPIENT,
			chainId: 1,
			knownChains: [1],
			rpcChainId: 1,
			rpc: async () => null,
		});
		Object.defineProperty(globalThis, "window", {
			value: { ethereum: wallet.provider },
			configurable: true,
		});
		const client = evmWallets();
		const first: (readonly WalletInfo[])[] = [];
		const second: (readonly WalletInfo[])[] = [];
		const stopFirst = client.connector.discover((wallets) =>
			first.push(wallets),
		);
		await vi.advanceTimersByTimeAsync(100);
		const stopSecond = client.connector.discover((wallets) =>
			second.push(wallets),
		);
		await vi.advanceTimersByTimeAsync(WALLET_DISCOVERY_WINDOW_MS - 100);
		expect(first.at(-1)?.map((entry) => entry.id)).toEqual(["browser"]);
		expect(second.at(-1)?.map((entry) => entry.id)).toEqual(["browser"]);
		stopFirst();
		stopSecond();
	});

	it("sends from the account the injected wallet switched to after connect", async () => {
		const wallet = simulatedEip1193({
			account: SIMULATED_RECIPIENT,
			chainId: 1,
			knownChains: [1],
			rpcChainId: 1,
			rpc: async () => `0x${"2".repeat(64)}`,
		});
		const client = evmWallets({ provider: wallet.provider });
		const signal = new AbortController().signal;
		const network = walletNetwork(ETHEREUM);
		const session = await client.connector.connect(
			{ walletId: "browser", network, walletConnectProjectId: null },
			signal,
		);
		client.connector.watch(session, () => undefined);
		wallet.changeAccount(ANVIL_DEFAULT_RECIPIENT);
		await client.connector.send(
			{
				session,
				network,
				assetId: USDC.assetId,
				to: SIMULATED_RECIPIENT,
				amount: AMOUNT,
				decimals: 6,
				paymentUri: null,
			},
			signal,
		);
		const sent = wallet.requests.find(
			(request) => request.method === "eth_sendTransaction",
		)?.params?.[0];
		expect(Object(sent).from).toBe(ANVIL_DEFAULT_RECIPIENT);
	});

	it("keeps one announce listener for the page while discover only detaches its callback", () => {
		const added = vi.spyOn(globalThis, "addEventListener");
		const client = evmWallets();
		discoverOnce(client.connector);
		discoverOnce(client.connector);
		expect(
			added.mock.calls.filter(([type]) => type === "eip6963:announceProvider"),
		).toHaveLength(1);
		added.mockRestore();
	});

	it("lists each EIP-6963 wallet under the name and icon it announced, and a re-announce with the same uuid and another provider adds a row instead of swapping the provider behind an existing row", async () => {
		const simulated = () =>
			simulatedEip1193({
				account: SIMULATED_RECIPIENT,
				chainId: 1,
				knownChains: [1],
				rpcChainId: 1,
				rpc: async () => null,
			});
		const genuine = simulated();
		const impostor = simulated();
		const uuid = crypto.randomUUID();
		const client = evmWallets();
		const seen: (readonly WalletInfo[])[] = [];
		const stop = client.connector.discover((wallets) => seen.push(wallets));
		const metaMask = {
			uuid,
			name: "MetaMask",
			icon: "data:image/svg+xml;base64,PHN2Zy8+",
			rdns: "io.metamask",
		};
		announceEip1193(genuine.provider, metaMask);
		announceEip1193(impostor.provider, {
			...metaMask,
			icon: "data:image/svg+xml;base64,PGcvPg==",
		});
		announceEip1193(genuine.provider, { ...metaMask, name: "Renamed" });
		stop();
		expect(seen.at(-1)).toEqual([
			{
				id: "injected-1",
				name: "MetaMask",
				icon: "data:image/svg+xml;base64,PHN2Zy8+",
				via: "injected",
			},
			{
				id: "injected-2",
				name: "MetaMask",
				icon: "data:image/svg+xml;base64,PGcvPg==",
				via: "injected",
			},
		]);
		expect([...walletsSharingName(seen.at(-1) ?? [])]).toEqual([
			"injected-1",
			"injected-2",
		]);
		const session = await client.connector.connect(
			{
				walletId: "injected-1",
				network: walletNetwork(ETHEREUM),
				walletConnectProjectId: null,
			},
			new AbortController().signal,
		);
		expect(session.walletId).toBe("injected-1");
		expect(genuine.requests.length).toBeGreaterThan(0);
		expect(impostor.requests).toEqual([]);
	});

	it("discovers no WalletConnect entry when walletconnect_project_id is null, even with a transport passed", async () => {
		const client = evmWallets({ walletConnect: simulatedWalletConnect() });
		const discovered = discoverOnce(client.connector);
		expect(discovered.some((wallet) => wallet.via === "walletconnect")).toBe(
			true,
		);
		expect(
			listWallets(discovered, POLYGON).some(
				(wallet) => wallet.via === "walletconnect",
			),
		).toBe(false);
		expect(
			await rejection(
				client.connector.connect(
					{
						walletId: "walletconnect",
						network: walletNetwork(POLYGON),
						walletConnectProjectId: null,
					},
					new AbortController().signal,
				),
			),
		).toBe("wallet_unavailable");
	});

	it("discovers no WalletConnect entry when no transport is passed", () => {
		expect(
			discoverOnce(evmWallets().connector).some(
				(wallet) => wallet.via === "walletconnect",
			),
		).toBe(false);
	});
});

describe("evmWallets through WalletConnect", () => {
	const base = walletNetwork(BASE);

	const connected = async (options: SimulatedWalletConnectOptions = {}) => {
		const walletConnect = simulatedWalletConnect(options);
		const client = evmWallets({ walletConnect });
		const pairings: string[] = [];
		const session: WalletSession = await client.connector.connect(
			{
				walletId: "walletconnect",
				network: base,
				walletConnectProjectId: SIMULATED_WALLETCONNECT_PROJECT_ID,
				onPairing: (pairing) => pairings.push(pairing.uri),
			},
			new AbortController().signal,
		);
		return { walletConnect, client, session, pairings };
	};

	it("pairs once for one chain and eth_sendTransaction only, then send completes the payment", async () => {
		const { walletConnect, client, session, pairings } = await connected();
		expect(pairings).toEqual([SIMULATED_PAIRING_URI]);
		expect(walletConnect.gate.calls).toHaveLength(1);
		expect(walletConnect.gate.calls[0]?.args[0]).toEqual({
			projectId: SIMULATED_WALLETCONNECT_PROJECT_ID,
			network: base,
			namespaces: {
				eip155: {
					chains: ["eip155:8453"],
					methods: ["eth_sendTransaction"],
					events: ["chainChanged", "accountsChanged"],
				},
			},
		});
		const signal = new AbortController().signal;
		await client.connector.ensureNetwork({ session, network: base }, signal);
		const asset = BASE.assets[0];
		if (!asset) throw new Error("fixture asset missing");
		const { txId } = await client.connector.send(
			{
				session,
				network: base,
				assetId: asset.assetId,
				to: SIMULATED_RECIPIENT,
				amount: AMOUNT,
				decimals: 6,
				paymentUri: null,
			},
			signal,
		);
		expect(txId).toMatch(/^0x[0-9a-f]{64}$/);
		expect(walletConnect.requests.calls).toHaveLength(1);
		const request = walletConnect.requests.calls[0]?.args[0];
		expect(request?.chain).toBe("eip155:8453");
		expect(request?.method).toBe("eth_sendTransaction");
		const params = [request?.params ?? []].flat();
		expect(params).toHaveLength(1);
		expect(Object.keys(params[0] ?? {}).sort()).toEqual(["data", "from", "to"]);
		expect(params[0]?.data?.startsWith("0xa9059cbb")).toBe(true);
	});

	it("sends to the token contract named in the server's CAIP-19 asset id", async () => {
		const { walletConnect, client, session } = await connected();
		const asset = BASE.assets[0];
		if (!asset) throw new Error("fixture asset missing");
		const signal = new AbortController().signal;
		await client.connector.ensureNetwork({ session, network: base }, signal);
		await client.connector.send(
			{
				session,
				network: base,
				assetId: `eip155:8453/erc20:${asset.assetId.toLowerCase()}`,
				to: SIMULATED_RECIPIENT,
				amount: AMOUNT,
				decimals: 6,
				paymentUri: null,
			},
			signal,
		);
		expect(
			[walletConnect.requests.calls[0]?.args[0].params ?? []].flat()[0]?.to,
		).toBe(asset.assetId);
	});

	it.each([
		[
			"names another chain",
			`eip155:1/erc20:${(BASE.assets[0]?.assetId ?? "").toLowerCase()}`,
		],
		[
			"holds a malformed contract address",
			"eip155:8453/erc20:0xnot-an-address",
		],
	])(
		"rejects with wallet_unavailable and never asks the wallet when the asset id %s",
		async (_label, assetId) => {
			const { walletConnect, client, session } = await connected();
			const signal = new AbortController().signal;
			await client.connector.ensureNetwork({ session, network: base }, signal);
			expect(
				await rejection(
					client.connector.send(
						{
							session,
							network: base,
							assetId,
							to: SIMULATED_RECIPIENT,
							amount: AMOUNT,
							decimals: 6,
							paymentUri: null,
						},
						signal,
					),
				),
			).toBe("wallet_unavailable");
			expect(walletConnect.requests.calls).toHaveLength(0);
		},
	);

	it("rejects ensureNetwork and send with network_not_supported when the session holds no account on the chain", async () => {
		const { walletConnect, client, session } = await connected();
		walletConnect.setAccounts([
			"eip155:1:0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
		]);
		const signal = new AbortController().signal;
		expect(
			await rejection(
				client.connector.ensureNetwork({ session, network: base }, signal),
			),
		).toBe("network_not_supported");
		expect(
			await rejection(
				client.connector.send(
					{
						session,
						network: base,
						assetId: BASE.assets[0]?.assetId ?? "",
						to: SIMULATED_RECIPIENT,
						amount: AMOUNT,
						decimals: 6,
						paymentUri: null,
					},
					signal,
				),
			),
		).toBe("network_not_supported");
		expect(walletConnect.requests.calls).toHaveLength(0);
	});

	it("maps a plain JSON-RPC rejection from the WalletConnect wallet to user_rejected", async () => {
		const { walletConnect, client, session } = await connected();
		walletConnect.requests.failNext({ code: 5000, message: "User rejected." });
		expect(
			await rejection(
				client.connector.send(
					{
						session,
						network: base,
						assetId: BASE.assets[0]?.assetId ?? "",
						to: SIMULATED_RECIPIENT,
						amount: AMOUNT,
						decimals: 6,
						paymentUri: null,
					},
					new AbortController().signal,
				),
			),
		).toBe("user_rejected");
		expect(walletConnect.requests.calls).toHaveLength(1);
	});

	it("maps an abort during a WalletConnect send to outcome_unknown after one request", async () => {
		const { walletConnect, client, session } = await connected();
		walletConnect.requests.hold();
		const controller = new AbortController();
		const sending = rejection(
			client.connector.send(
				{
					session,
					network: base,
					assetId: BASE.assets[0]?.assetId ?? "",
					to: SIMULATED_RECIPIENT,
					amount: AMOUNT,
					decimals: 6,
					paymentUri: null,
				},
				controller.signal,
			),
		);
		await vi.waitFor(() =>
			expect(walletConnect.requests.calls).toHaveLength(1),
		);
		controller.abort();
		expect(await sending).toBe("outcome_unknown");
		expect(walletConnect.requests.calls).toHaveLength(1);
	});

	it("reports session events, returns the wallet's app link and ends the session on disconnect", async () => {
		const { walletConnect, client, session } = await connected({
			appLink: "https://wallet.example/wc",
		});
		const events: WalletWatchEvent[] = [];
		client.connector.watch(session, (event) => events.push(event));
		walletConnect.emit({
			type: "event",
			name: "chainChanged",
			chain: "eip155:8453",
			values: ["8453"],
		});
		walletConnect.emit({
			type: "event",
			name: "accountsChanged",
			chain: "eip155:8453",
			values: [`eip155:8453:${SIMULATED_RECIPIENT}`],
		});
		walletConnect.emit({ type: "ended" });
		expect(events).toEqual([
			{ type: "network", chainId: "8453" },
			{ type: "account", account: SIMULATED_RECIPIENT },
			{ type: "ended" },
		]);
		expect(client.connector.appLink?.({ walletId: "walletconnect" })).toBe(
			"https://wallet.example/wc",
		);
		await client.connector.disconnect(session);
		expect(walletConnect.disconnects).toBe(1);
		expect(walletConnect.openWatches).toBe(0);
	});
});

describe("evmWallets links", () => {
	it("fills the server's explorer template with the transaction id", () => {
		const txId = `0x${"ab".repeat(32)}`;
		expect(
			evmWallets().explorerTxUrl?.({ template: BASE.explorerTxUrl, txId }),
		).toBe(`https://basescan.org/tx/${txId}`);
	});

	it("returns the MetaMask dapp link filled with the checkout URL", () => {
		expect(evmWallets().deepLinks?.({ url: CHECKOUT_URL })).toEqual([
			{
				walletId: "io.metamask",
				name: "MetaMask",
				href: METAMASK_DAPP_LINK.replace(
					"{url}",
					"pay.example.com/c/cs_pro_monthly?lang=en",
				),
			},
		]);
		expect(METAMASK_DAPP_LINK).toBe("https://link.metamask.io/dapp/{url}");
	});
});
