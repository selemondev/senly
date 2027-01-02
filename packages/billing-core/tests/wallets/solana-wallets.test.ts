import {
	type Address,
	address,
	createSolanaRpc,
	generateKeyPairSigner,
	getBase58Encoder,
	getBase64EncodedWireTransaction,
	getCompiledTransactionMessageDecoder,
	getTransactionDecoder,
	type KeyPairSigner,
	signTransaction,
	signature as toSignature,
} from "@solana/kit";
import type { SolanaSignAndSendTransactionInput } from "@solana/wallet-standard-features";
import { getWallets, type Wallets } from "@wallet-standard/app";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { createActor } from "xstate";

import {
	createSolanaValidatorHarness,
	type SolanaValidatorHarness,
	solanaValidatorUnavailableReason,
} from "../../../senly/tests/support/solana/validator-harness";
import type {
	StablecoinAttemptView,
	StablecoinNetworkOption,
} from "../../src/checkout-client";
import {
	isWalletConnectorError,
	type StablecoinFamilyClient,
	type WalletNetwork,
	type WalletSendInput,
	type WalletSession,
	type WalletWatchEvent,
} from "../../src/wallet";
import { walletFlowMachine, walletFlowState } from "../../src/wallet-flow";
import { walletNetwork } from "../../src/wallet-resolve";
import {
	MOBILE_WALLET_ADAPTER_CHAIN_SELECTOR,
	PHANTOM_BROWSE_LINK,
	SOLANA_WALLET_CHAINS,
	solanaWallets,
} from "../../src/wallets/solana";
import {
	SIMULATED_WALLETCONNECT_PROJECT_ID,
	type SimulatedWalletConnect,
	simulatedTransport,
	simulatedWalletConnect,
} from "../support/wallet-simulation";

type StandardWallet = Parameters<Wallets["register"]>[number];
type StandardAccount = StandardWallet["accounts"][number];
type ChangeListener = (properties: {
	accounts?: readonly StandardAccount[];
	chains?: StandardWallet["chains"];
}) => void;
type SignAndSend = (
	input: SolanaSignAndSendTransactionInput,
) => Promise<Uint8Array>;

const MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const MAINNET_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TRANSFER_CHECKED = 12;
const PRO_PLAN_AMOUNT = "10350000";
const CHECKOUT_URL = "https://pay.example.com/c/cs_pro_monthly?lang=en";
const RECIPIENT = address("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM");
const REFERENCE = (await generateKeyPairSigner()).address;
const BLOCKHASH = "11111111111111111111111111111111";
const ICON =
	"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=";
const MWA_NAME = "Mobile Wallet Adapter";

function solanaNetwork(chainId: string, mint: string): StablecoinNetworkOption {
	return {
		id: "solana",
		family: "solana",
		chainId,
		name: "Solana",
		feeAsset: "SOL",
		explorerName: "Solana Explorer",
		explorerTxUrl: "https://explorer.solana.com/tx/{tx}",
		expectedWaitSeconds: 30,
		paymentUriVerified: false,
		assets: [
			{ symbol: "USDC", assetId: `${chainId}/token:${mint}`, decimals: 6 },
		],
		walletConnectProjectId: SIMULATED_WALLETCONNECT_PROJECT_ID,
	};
}

function paymentUri(to: Address, mint: string, reference: Address): string {
	return `solana:${to}?amount=10.35&spl-token=${mint}&reference=${reference}&label=Pro`;
}

const MAINNET_OPTION = solanaNetwork(MAINNET, MAINNET_USDC);
const mainnet: WalletNetwork = walletNetwork(MAINNET_OPTION);

type SimulatedSolanaWallet = {
	readonly name: string;
	readonly connects: number;
	readonly disconnects: number;
	readonly connected: boolean;
	readonly sends: readonly SolanaSignAndSendTransactionInput[];
	readonly messageRequests: number;
	readonly listeners: number;
	setChains(chains: StandardWallet["chains"]): void;
	setAccount(next: Address): void;
	holdConnect(): void;
	releaseConnect(): void;
	holdSends(): void;
	failNextSend(error: Error): void;
	unregister(): void;
};

let registered: SimulatedSolanaWallet[] = [];

function accountOf(
	owner: Address,
	chains: StandardWallet["chains"],
): StandardAccount {
	return {
		address: owner,
		publicKey: new Uint8Array(getBase58Encoder().encode(owner)),
		chains,
		features: ["solana:signAndSendTransaction"],
	};
}

function fakeSignature(): Promise<Uint8Array> {
	return Promise.resolve(crypto.getRandomValues(new Uint8Array(64)));
}

function registerSolanaWallet(input: {
	name: string;
	owner: Address;
	chains?: StandardWallet["chains"];
	signsAndSends?: boolean;
	signAndSend?: SignAndSend;
}): SimulatedSolanaWallet {
	let chains: StandardWallet["chains"] = input.chains ?? ["solana:mainnet"];
	let account = accountOf(input.owner, chains);
	let connected = false;
	let connects = 0;
	let disconnects = 0;
	let messageRequests = 0;
	let heldConnect: PromiseWithResolvers<void> | null = null;
	let holdSends = false;
	const failures: Error[] = [];
	const sends: SolanaSignAndSendTransactionInput[] = [];
	const listeners = new Set<ChangeListener>();
	const emit = (properties: Parameters<ChangeListener>[0]) => {
		for (const listener of listeners) listener(properties);
	};
	const answer = input.signAndSend ?? fakeSignature;
	const baseFeatures = {
		"standard:connect": {
			version: "1.0.0",
			connect: async () => {
				connects += 1;
				if (heldConnect !== null) await heldConnect.promise;
				connected = true;
				return { accounts: [account] };
			},
		},
		"standard:disconnect": {
			version: "1.0.0",
			disconnect: async () => {
				disconnects += 1;
				connected = false;
			},
		},
		"standard:events": {
			version: "1.0.0",
			on: (_event: "change", listener: ChangeListener) => {
				listeners.add(listener);
				return () => {
					listeners.delete(listener);
				};
			},
		},
		"solana:signMessage": {
			version: "1.0.0",
			signMessage: async () => {
				messageRequests += 1;
				return [];
			},
		},
	};
	const signAndSendFeature = {
		version: "1.0.0",
		supportedTransactionVersions: ["legacy", 0],
		signAndSendTransaction: async (
			...inputs: readonly SolanaSignAndSendTransactionInput[]
		) => {
			sends.push(...inputs);
			const [first] = inputs;
			if (first === undefined) return [];
			const failure = failures.shift();
			if (failure) throw failure;
			if (holdSends) await Promise.withResolvers<void>().promise;
			return [{ signature: await answer(first) }];
		},
	};
	const wallet: StandardWallet = {
		version: "1.0.0",
		name: input.name,
		icon: ICON,
		get chains() {
			return chains;
		},
		get accounts() {
			return connected ? [account] : [];
		},
		features:
			input.signsAndSends === false
				? baseFeatures
				: {
						...baseFeatures,
						"solana:signAndSendTransaction": signAndSendFeature,
					},
	};
	const unregisterWallet = getWallets().register(wallet);
	const simulated: SimulatedSolanaWallet = {
		name: input.name,
		get connects() {
			return connects;
		},
		get disconnects() {
			return disconnects;
		},
		get connected() {
			return connected;
		},
		get sends() {
			return sends;
		},
		get messageRequests() {
			return messageRequests;
		},
		get listeners() {
			return listeners.size;
		},
		setChains: (next) => {
			chains = next;
			emit({ chains: next });
		},
		setAccount: (next) => {
			account = accountOf(next, chains);
			emit({ accounts: [account] });
		},
		holdConnect: () => {
			heldConnect = Promise.withResolvers<void>();
		},
		releaseConnect: () => {
			heldConnect?.resolve();
			heldConnect = null;
		},
		holdSends: () => {
			holdSends = true;
		},
		failNextSend: (error) => {
			failures.push(error);
		},
		unregister: unregisterWallet,
	};
	registered.push(simulated);
	return simulated;
}

function decodedTransfer(input: SolanaSignAndSendTransactionInput) {
	const transaction = getTransactionDecoder().decode(input.transaction);
	const message = getCompiledTransactionMessageDecoder().decode(
		transaction.messageBytes,
	);
	if (!("instructions" in message)) throw new Error("not a legacy message");
	const accounts = message.staticAccounts.map(String);
	const [instruction] = message.instructions;
	if (instruction === undefined) throw new Error("no instruction");
	const data = instruction.data ?? new Uint8Array();
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const readonlyNonSigners = message.header.numReadonlyNonSignerAccounts;
	const signers = message.header.numSignerAccounts;
	return {
		instructions: message.instructions.length,
		program: accounts[instruction.programAddressIndex],
		discriminator: data[0],
		amount: view.getBigUint64(1, true),
		decimals: data[9],
		feePayer: accounts[0],
		signers: accounts.slice(0, signers),
		readonlyNonSigners: accounts.slice(accounts.length - readonlyNonSigners),
		instructionAccounts: (instruction.accountIndices ?? []).map(
			(index) => accounts[index],
		),
	};
}

async function rejection(
	promise: Promise<object | undefined | void>,
): Promise<string | null> {
	try {
		await promise;
		return null;
	} catch (error) {
		return isWalletConnectorError(error) ? error.code : "not_a_connector_error";
	}
}

function discoverOnce(client: StablecoinFamilyClient) {
	let found: readonly { id: string; name: string; via: string }[] = [];
	client.connector.discover((wallets) => {
		found = wallets;
	})();
	return found;
}

function blockhashServer() {
	const server = Bun.serve({
		port: 0,
		fetch: async (request) => {
			const body: { id: number; method: string } = await request.json();
			return Response.json({
				jsonrpc: "2.0",
				id: body.id,
				result: {
					context: { slot: 1 },
					value: { blockhash: BLOCKHASH, lastValidBlockHeight: 100 },
				},
			});
		},
	});
	return { server, url: `http://127.0.0.1:${server.port}` };
}

const rpc = blockhashServer();

afterAll(() => {
	rpc.server.stop(true);
});

afterEach(() => {
	for (const wallet of registered) wallet.unregister();
	registered = [];
});

function mainnetClient(walletConnect?: SimulatedWalletConnect) {
	return solanaWallets({
		walletConnect,
		rpcUrls: { [MAINNET]: rpc.url },
	});
}

async function payer(): Promise<Address> {
	return (await generateKeyPairSigner()).address;
}

function sendInput(
	session: WalletSession,
	overrides: Partial<WalletSendInput> = {},
): WalletSendInput {
	return {
		session,
		network: mainnet,
		assetId: MAINNET_OPTION.assets[0]?.assetId ?? "",
		to: RECIPIENT,
		amount: PRO_PLAN_AMOUNT,
		decimals: 6,
		paymentUri: paymentUri(RECIPIENT, MAINNET_USDC, REFERENCE),
		...overrides,
	};
}

async function connectedStandard(
	name = "Phantom",
	chains?: StandardWallet["chains"],
) {
	const owner = await payer();
	const wallet = registerSolanaWallet({ name, owner, chains });
	const client = mainnetClient();
	const signal = new AbortController().signal;
	const session = await client.connector.connect(
		{ walletId: name, network: mainnet, walletConnectProjectId: null },
		signal,
	);
	return { wallet, client, session, owner, signal };
}

describe("solanaWallets discovery", () => {
	it("lists Wallet Standard wallets that sign and send, and skips the rest", () => {
		registerSolanaWallet({ name: "Phantom", owner: RECIPIENT });
		registerSolanaWallet({
			name: "Signer Only",
			owner: RECIPIENT,
			signsAndSends: false,
		});
		const names = discoverOnce(mainnetClient()).map((wallet) => wallet.name);
		expect(names).toContain("Phantom");
		expect(names).not.toContain("Signer Only");
	});

	it("lists a wallet registered under the Mobile Wallet Adapter name as on this phone", () => {
		registerSolanaWallet({ name: MWA_NAME, owner: RECIPIENT });
		const listed = discoverOnce(mainnetClient()).find(
			(wallet) => wallet.name === MWA_NAME,
		);
		expect(listed?.via).toBe("mobile_wallet_adapter");
	});

	it("adds one WalletConnect entry only when a transport is passed", () => {
		const without = discoverOnce(mainnetClient());
		const withTransport = discoverOnce(mainnetClient(simulatedWalletConnect()));
		expect(without.filter((wallet) => wallet.via === "walletconnect")).toEqual(
			[],
		);
		expect(
			withTransport.filter((wallet) => wallet.via === "walletconnect"),
		).toHaveLength(1);
	});

	it("reports a wallet that registers after discovery starts", () => {
		const client = mainnetClient();
		const seen: string[][] = [];
		const stop = client.connector.discover((wallets) =>
			seen.push(wallets.map((wallet) => wallet.name)),
		);
		registerSolanaWallet({ name: "Solflare", owner: RECIPIENT });
		stop();
		expect(seen.at(-1)).toContain("Solflare");
	});

	it("connects the selected wallet when two extensions use the same name", async () => {
		const first = registerSolanaWallet({ name: "Solflare", owner: RECIPIENT });
		const second = registerSolanaWallet({ name: "Solflare", owner: REFERENCE });
		const client = mainnetClient();
		const [one, two] = discoverOnce(client).filter(
			(wallet) => wallet.name === "Solflare",
		);
		if (!one || !two) throw new Error("missing wallet");
		expect(one.id).not.toBe(two.id);
		await client.connector.connect(
			{ walletId: two.id, network: mainnet, walletConnectProjectId: null },
			new AbortController().signal,
		);
		expect(first.connects).toBe(0);
		expect(second.connects).toBe(1);
	});
});

describe("solanaWallets over Wallet Standard", () => {
	it("builds one TransferChecked with the reference as a read-only non-signer and the Wallet Standard chain", async () => {
		const { wallet, client, session, owner, signal } =
			await connectedStandard();
		await client.connector.ensureNetwork({ session, network: mainnet }, signal);
		const { txId } = await client.connector.send(sendInput(session), signal);
		expect(txId).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
		expect(wallet.sends).toHaveLength(1);
		const [sent] = wallet.sends;
		if (sent === undefined) throw new Error("no send");
		expect(sent.chain).toBe("solana:mainnet");
		expect(sent.account.address).toBe(owner);
		const transfer = decodedTransfer(sent);
		expect(transfer).toMatchObject({
			instructions: 1,
			program: TOKEN_PROGRAM,
			discriminator: TRANSFER_CHECKED,
			amount: 10_350_000n,
			decimals: 6,
			feePayer: owner,
			signers: [owner],
		});
		expect(transfer.instructionAccounts.at(-1)).toBe(REFERENCE);
		expect(transfer.readonlyNonSigners).toContain(REFERENCE);
		expect(wallet.messageRequests).toBe(0);
	});

	it("rejects ensureNetwork with network_not_supported when the wallet's chains lack the mapped chain", async () => {
		const { wallet, client, session, signal } = await connectedStandard(
			"Devnet Only",
			["solana:devnet"],
		);
		expect(session.chainId).not.toBe(MAINNET);
		expect(
			await rejection(
				client.connector.ensureNetwork({ session, network: mainnet }, signal),
			),
		).toBe("network_not_supported");
		expect(wallet.sends).toHaveLength(0);
	});

	it("rejects ensureNetwork with network_not_supported for a chain the entry has not pinned", async () => {
		const { client, session, signal } = await connectedStandard();
		expect(
			await rejection(
				client.connector.ensureNetwork(
					{
						session,
						network: { id: "x", chainId: "solana:unknown", name: "X" },
					},
					signal,
				),
			),
		).toBe("network_not_supported");
	});

	it("fails send before any signing request when the wallet changes chain after ensureNetwork", async () => {
		const { wallet, client, session, signal } = await connectedStandard();
		await client.connector.ensureNetwork({ session, network: mainnet }, signal);
		wallet.setChains(["solana:devnet"]);
		expect(
			await rejection(client.connector.send(sendInput(session), signal)),
		).toBe("network_not_supported");
		expect(wallet.sends).toHaveLength(0);
	});

	it("requires the account to support the requested chain even when the wallet supports both", async () => {
		const { wallet, client, session, signal } = await connectedStandard(
			"Solflare",
			["solana:devnet"],
		);
		wallet.setChains(["solana:mainnet", "solana:devnet"]);
		expect(
			await rejection(
				client.connector.ensureNetwork({ session, network: mainnet }, signal),
			),
		).toBe("network_not_supported");
	});

	it("keeps the selected chain when the wallet reorders its supported chains", async () => {
		const { wallet, client, session } = await connectedStandard("Solflare", [
			"solana:mainnet",
			"solana:devnet",
		]);
		const events: WalletWatchEvent[] = [];
		const stop = client.connector.watch(session, (event) => events.push(event));
		wallet.setChains(["solana:devnet", "solana:mainnet"]);
		expect(events).toEqual([]);
		stop();
	});

	it("stops before approval if the payer changes while building the transfer", async () => {
		const { wallet, client, session, signal } = await connectedStandard();
		const sending = client.connector.send(sendInput(session), signal);
		wallet.setAccount(REFERENCE);
		expect(await rejection(sending)).toBe("wallet_unavailable");
		expect(wallet.sends).toHaveLength(0);
	});

	it("drops the old watch and pending transfer when a new connection replaces it", async () => {
		const { wallet, client, session, signal } = await connectedStandard();
		client.connector.watch(session, () => undefined);
		const sending = client.connector.send(sendInput(session), signal);
		await client.connector.connect(
			{ walletId: wallet.name, network: mainnet, walletConnectProjectId: null },
			signal,
		);
		expect(await rejection(sending)).toBe("wallet_unavailable");
		expect(wallet.sends).toHaveLength(0);
		expect(wallet.listeners).toBe(0);
	});

	it.each([
		["throws after reaching the wallet", false],
		["is aborted after reaching the wallet", true],
	])(
		"maps a send that %s to outcome_unknown after one request",
		async (_label, abort) => {
			const { wallet, client, session } = await connectedStandard();
			const controller = new AbortController();
			if (abort) wallet.holdSends();
			else wallet.failNextSend(new Error("The wallet lost the connection."));
			const sending = rejection(
				client.connector.send(sendInput(session), controller.signal),
			);
			await vi.waitFor(() => expect(wallet.sends).toHaveLength(1));
			if (abort) controller.abort();
			expect(await sending).toBe("outcome_unknown");
			expect(wallet.sends).toHaveLength(1);
		},
	);

	it.each([
		[
			"InsufficientFundsForFee",
			new Error(
				"Transaction simulation failed: Error processing Instruction 0: InsufficientFundsForFee",
			),
			"insufficient_fee_funds",
		],
		[
			"a token balance error",
			new Error(
				"Transaction simulation failed: custom program error: 0x1 (insufficient funds)",
			),
			"insufficient_funds",
		],
		[
			"a 4001 rejection",
			Object.assign(new Error("User rejected the request."), { code: 4001 }),
			"user_rejected",
		],
		[
			"a relay failure after submission",
			new Error("RPC rejected the request after submission"),
			"outcome_unknown",
		],
	])("maps %s to a wallet connector error", async (_label, error, code) => {
		const { wallet, client, session, signal } = await connectedStandard();
		wallet.failNextSend(error);
		expect(
			await rejection(client.connector.send(sendInput(session), signal)),
		).toBe(code);
	});

	it.each([
		[
			"asset id on another chain",
			{
				assetId: `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:${MAINNET_USDC}`,
			},
		],
		[
			"payment URI without a reference",
			{ paymentUri: `solana:${RECIPIENT}?amount=10.35` },
		],
		["amount that is not integer base units", { amount: "10.35" }],
	])(
		"refuses an %s with wallet_unavailable before the wallet is asked",
		async (_label, overrides) => {
			const { wallet, client, session, signal } = await connectedStandard();
			expect(
				await rejection(
					client.connector.send(sendInput(session, overrides), signal),
				),
			).toBe("wallet_unavailable");
			expect(wallet.sends).toHaveLength(0);
		},
	);

	it("rejects an aborted connect and disconnects the wallet once it answers", async () => {
		const owner = await payer();
		const wallet = registerSolanaWallet({ name: "Phantom", owner });
		const client = mainnetClient();
		wallet.holdConnect();
		const controller = new AbortController();
		const connecting = client.connector.connect(
			{ walletId: "Phantom", network: mainnet, walletConnectProjectId: null },
			controller.signal,
		);
		await vi.waitFor(() => expect(wallet.connects).toBe(1));
		controller.abort();
		await expect(connecting).rejects.toThrow();
		wallet.releaseConnect();
		await vi.waitFor(() => expect(wallet.disconnects).toBe(1));
		expect(wallet.connected).toBe(false);
		expect(
			await rejection(
				client.connector.send(
					sendInput({ walletId: "Phantom", account: owner, chainId: MAINNET }),
					new AbortController().signal,
				),
			),
		).toBe("wallet_unavailable");
	});

	it("rejects ensureNetwork on an aborted signal", async () => {
		const { client, session } = await connectedStandard();
		const controller = new AbortController();
		controller.abort();
		await expect(
			client.connector.ensureNetwork(
				{ session, network: mainnet },
				controller.signal,
			),
		).rejects.toThrow();
	});

	it("reports an account change and stops reporting after disconnect", async () => {
		const { wallet, client, session } = await connectedStandard();
		const events: WalletWatchEvent[] = [];
		client.connector.watch(session, (event) => events.push(event));
		expect(wallet.listeners).toBe(1);
		const next = await payer();
		wallet.setAccount(next);
		expect(events).toEqual([{ type: "account", account: next }]);
		await client.connector.disconnect(session);
		expect(wallet.listeners).toBe(0);
		wallet.setAccount(await payer());
		expect(events).toHaveLength(1);
		expect(wallet.disconnects).toBe(1);
	});
});

describe("solanaWallets through WalletConnect", () => {
	async function connectedWalletConnect() {
		const owner = await payer();
		const walletConnect = simulatedWalletConnect({ account: owner });
		const client = mainnetClient(walletConnect);
		const signal = new AbortController().signal;
		const session = await client.connector.connect(
			{
				walletId: "walletconnect",
				network: mainnet,
				walletConnectProjectId: SIMULATED_WALLETCONNECT_PROJECT_ID,
			},
			signal,
		);
		return { walletConnect, client, session, owner, signal };
	}

	it("pairs once for the attempt's chain and solana_signAndSendTransaction only, with the project id from connect", async () => {
		const { walletConnect } = await connectedWalletConnect();
		expect(walletConnect.gate.calls).toHaveLength(1);
		const pair = walletConnect.gate.calls[0]?.args[0];
		expect(pair?.projectId).toBe(SIMULATED_WALLETCONNECT_PROJECT_ID);
		expect(pair?.namespaces).toEqual({
			solana: {
				chains: [MAINNET],
				methods: ["solana_signAndSendTransaction"],
				events: ["chainChanged", "accountsChanged"],
			},
		});
	});

	it("sends one solana_signAndSendTransaction with the base64 transfer and reads the signature field", async () => {
		const { walletConnect, client, session, owner, signal } =
			await connectedWalletConnect();
		await client.connector.ensureNetwork({ session, network: mainnet }, signal);
		const { txId } = await client.connector.send(sendInput(session), signal);
		expect(txId).toBeTruthy();
		expect(walletConnect.requests.calls).toHaveLength(1);
		const request = walletConnect.requests.calls[0]?.args[0];
		expect(request?.chain).toBe(MAINNET);
		expect(request?.method).toBe("solana_signAndSendTransaction");
		expect(request?.resultField).toBe("signature");
		const [params] = [request?.params ?? []].flat();
		const transaction = Buffer.from(params?.transaction ?? "", "base64");
		const transfer = decodedTransfer({
			account: {
				address: owner,
				publicKey: new Uint8Array(),
				chains: [],
				features: [],
			},
			chain: "solana:mainnet",
			transaction: new Uint8Array(transaction),
		});
		expect(transfer.feePayer).toBe(owner);
		expect(transfer.readonlyNonSigners).toContain(REFERENCE);
	});

	it("rejects ensureNetwork and send with network_not_supported when the session holds no account on the chain", async () => {
		const { walletConnect, client, session, signal } =
			await connectedWalletConnect();
		walletConnect.setAccounts([]);
		expect(
			await rejection(
				client.connector.ensureNetwork({ session, network: mainnet }, signal),
			),
		).toBe("network_not_supported");
		expect(
			await rejection(client.connector.send(sendInput(session), signal)),
		).toBe("network_not_supported");
		expect(walletConnect.requests.calls).toHaveLength(0);
	});

	it("stops before approval if WalletConnect replaces the payer on the same chain", async () => {
		const { walletConnect, client, session, signal } =
			await connectedWalletConnect();
		const sending = client.connector.send(sendInput(session), signal);
		walletConnect.setAccounts([`${MAINNET}:${REFERENCE}`]);
		expect(await rejection(sending)).toBe("wallet_unavailable");
		expect(walletConnect.requests.calls).toHaveLength(0);
	});

	it("tracks the selected Solana payer only on the checkout chain", async () => {
		const { walletConnect, client, session, signal, owner } =
			await connectedWalletConnect();
		const events: WalletWatchEvent[] = [];
		const stop = client.connector.watch(session, (event) => events.push(event));
		const change = (chain: string, value: string) =>
			walletConnect.emit({
				type: "event",
				name: "accountsChanged",
				chain,
				values: [value],
			});
		walletConnect.setAccounts([
			`${MAINNET}:${owner}`,
			`${MAINNET}:${REFERENCE}`,
		]);
		change("solana:localnet", REFERENCE);
		expect(events).toEqual([]);
		const sending = client.connector.send(sendInput(session), signal);
		change(MAINNET, `${MAINNET}:${REFERENCE}`);
		expect(await rejection(sending)).toBe("wallet_unavailable");
		expect(walletConnect.requests.calls).toHaveLength(0);
		expect(events).toEqual([{ type: "account", account: REFERENCE }]);
		await client.connector.ensureNetwork(
			{ session: { ...session, account: REFERENCE }, network: mainnet },
			signal,
		);
		stop();
		expect(walletConnect.openWatches).toBe(0);
	});

	it("ends the session when WalletConnect revokes all accounts", async () => {
		const { walletConnect, client, session } = await connectedWalletConnect();
		const events: WalletWatchEvent[] = [];
		client.connector.watch(session, (event) => events.push(event));
		walletConnect.emit({
			type: "event",
			chain: MAINNET,
			name: "accountsChanged",
			values: [],
		});
		expect(events).toEqual([{ type: "ended" }]);
		expect(walletConnect.disconnects).toBe(1);
		expect(walletConnect.openWatches).toBe(0);
	});

	it.each([
		[
			"a 5000 rejection",
			{ code: 5000, message: "User rejected." },
			"user_rejected",
		],
		[
			"InsufficientFundsForFee",
			new Error("InsufficientFundsForFee"),
			"insufficient_fee_funds",
		],
		["an unknown failure", new Error("relay closed"), "outcome_unknown"],
	])("maps %s through the same table", async (_label, error, code) => {
		const { walletConnect, client, session, signal } =
			await connectedWalletConnect();
		walletConnect.requests.failNext(error);
		expect(
			await rejection(client.connector.send(sendInput(session), signal)),
		).toBe(code);
	});

	it.each([false, true])(
		"rejects an aborted pairing and keeps no session (resolved before abort: %s)",
		async (resolved) => {
			const walletConnect = simulatedWalletConnect({
				account: await payer(),
				appLink: "https://wallet.example/",
			});
			walletConnect.gate.hold();
			const client = mainnetClient(walletConnect);
			const controller = new AbortController();
			const connecting = client.connector.connect(
				{
					walletId: "walletconnect",
					network: mainnet,
					walletConnectProjectId: SIMULATED_WALLETCONNECT_PROJECT_ID,
				},
				controller.signal,
			);
			if (resolved) walletConnect.gate.resolve();
			controller.abort();
			await expect(connecting).rejects.toThrow();
			expect(walletConnect.gate.pending).toBe(0);
			expect(walletConnect.disconnects).toBe(resolved ? 1 : 0);
			expect(
				client.connector.appLink?.({ walletId: "walletconnect" }),
			).toBeNull();
		},
	);
});

describe("solanaWallets links", () => {
	it("returns Open in Phantom filled with the checkout URL", () => {
		const [link] = solanaWallets().deepLinks?.({ url: CHECKOUT_URL }) ?? [];
		expect(link?.name).toBe("Phantom");
		expect(link?.href).toBe(
			PHANTOM_BROWSE_LINK.replace(
				"{url}",
				encodeURIComponent(CHECKOUT_URL),
			).replace("{ref}", encodeURIComponent("https://pay.example.com")),
		);
		expect(link?.href).toBe(
			"https://phantom.com/ul/browse/https%3A%2F%2Fpay.example.com%2Fc%2Fcs_pro_monthly%3Flang%3Den?ref=https%3A%2F%2Fpay.example.com",
		);
	});

	it("pins the three CAIP-2 chains to their Wallet Standard chains", () => {
		expect(
			SOLANA_WALLET_CHAINS.map(({ caip2, chain }) => [caip2, chain]),
		).toEqual([
			[MAINNET, "solana:mainnet"],
			["solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "solana:devnet"],
			["solana:localnet", "solana:localnet"],
		]);
	});
});

type FlowFixture = {
	option: StablecoinNetworkOption;
	attempt: Partial<StablecoinAttemptView>;
	client: StablecoinFamilyClient;
	walletId: string;
};

async function payThroughFlow(fixture: FlowFixture) {
	const transport = simulatedTransport({
		networks: [fixture.option],
		attempt: fixture.attempt,
	});
	const actor = createActor(walletFlowMachine, {
		input: {
			transport,
			networks: [fixture.option],
			families: [fixture.client],
			handheld: false,
			customer: {
				email: "ada@example.com",
				firstName: "Ada",
				lastName: "Lovelace",
			},
			createIdempotencyKey: () => crypto.randomUUID(),
		},
	});
	actor.start();
	const state = () => walletFlowState(actor.getSnapshot());
	await vi.waitFor(() => expect(state()).toBe("choosing_asset"));
	actor.send({
		type: "CHOOSE_ASSET",
		network: fixture.option.id,
		asset: "USDC",
	});
	await vi.waitFor(() => expect(state()).toBe("choosing_method"));
	actor.send({ type: "PAY_WITH_WALLET" });
	await vi.waitFor(
		() => expect(["choosing_wallet", "ready"]).toContain(state()),
		{ timeout: 3_000 },
	);
	if (state() === "choosing_wallet")
		actor.send({ type: "CHOOSE_WALLET", walletId: fixture.walletId });
	await vi.waitFor(() => expect(state()).toBe("ready"), { timeout: 3_000 });
	actor.send({ type: "CONFIRM_PAY" });
	await vi.waitFor(() => expect(state()).toBe("submitted"), {
		timeout: 30_000,
	});
	const { txId } = actor.getSnapshot().context;
	actor.stop();
	return { txId, transport };
}

describe("solanaWallets in the checkout wallet flow", () => {
	const attempt = (
		to: Address,
		mint: string,
	): Partial<StablecoinAttemptView> => ({
		network: "solana",
		asset: "USDC",
		amount: PRO_PLAN_AMOUNT,
		remaining: PRO_PLAN_AMOUNT,
		decimals: 6,
		address: to,
		paymentUri: paymentUri(to, mint, REFERENCE),
	});

	it("moves a send that throws after reaching the wallet to submitted with no transaction id", async () => {
		const wallet = registerSolanaWallet({
			name: "Phantom",
			owner: await payer(),
		});
		wallet.failNextSend(new Error("The wallet lost the connection."));
		const { txId, transport } = await payThroughFlow({
			option: MAINNET_OPTION,
			attempt: attempt(RECIPIENT, MAINNET_USDC),
			client: mainnetClient(),
			walletId: "Phantom",
		});
		expect(txId).toBeNull();
		expect(wallet.sends).toHaveLength(1);
		expect(transport.gates.reportTransaction.calls).toEqual([]);
	});

	it("completes a WalletConnect payment with one approval request and no message signing", async () => {
		const walletConnect = simulatedWalletConnect({ account: await payer() });
		const { txId } = await payThroughFlow({
			option: MAINNET_OPTION,
			attempt: attempt(RECIPIENT, MAINNET_USDC),
			client: mainnetClient(walletConnect),
			walletId: "walletconnect",
		});
		expect(txId).toBeTruthy();
		expect(walletConnect.gate.calls).toHaveLength(1);
		expect(
			walletConnect.requests.calls.map((call) => call.args[0].method),
		).toEqual(["solana_signAndSendTransaction"]);
	});
});

const unavailable = solanaValidatorUnavailableReason();

describe.skipIf(unavailable !== null)(
	"solanaWallets paying on solana-test-validator",
	() => {
		let validator: SolanaValidatorHarness;
		let option: StablecoinNetworkOption;

		beforeAll(async () => {
			validator = await createSolanaValidatorHarness();
			option = solanaNetwork("solana:localnet", validator.mint);
		}, 180_000);

		afterAll(async () => {
			await validator?.teardown();
		}, 30_000);

		const backedBy =
			(sender: KeyPairSigner): SignAndSend =>
			async (input) => {
				const transaction = getTransactionDecoder().decode(input.transaction);
				const signed = await signTransaction([sender.keyPair], transaction);
				const sent = await createSolanaRpc(validator.rpcUrl)
					.sendTransaction(getBase64EncodedWireTransaction(signed), {
						encoding: "base64",
					})
					.send();
				return new Uint8Array(getBase58Encoder().encode(sent));
			};

		it.each([
			["a Wallet Standard wallet", "Validator Wallet"],
			["a wallet under the Mobile Wallet Adapter name", MWA_NAME],
		])(
			"%s pays a USD 10.35 attempt and the transfer carries the reference",
			async (_label, name) => {
				const sender = await validator.newWallet();
				await validator.fund(sender.address, 50_000_000n);
				const wallet = registerSolanaWallet({
					name,
					owner: sender.address,
					chains: ["solana:localnet"],
					signAndSend: backedBy(sender),
				});
				const client = solanaWallets({
					rpcUrls: { "solana:localnet": validator.rpcUrl },
				});
				const listed = discoverOnce(client).find(
					(entry) => entry.name === name,
				);
				expect(listed?.via).toBe(
					name === MWA_NAME ? "mobile_wallet_adapter" : "injected",
				);
				const { txId } = await payThroughFlow({
					option,
					attempt: {
						network: "solana",
						asset: "USDC",
						amount: PRO_PLAN_AMOUNT,
						remaining: PRO_PLAN_AMOUNT,
						decimals: 6,
						address: validator.merchant,
						paymentUri: paymentUri(
							validator.merchant,
							validator.mint,
							REFERENCE,
						),
					},
					client,
					walletId: name,
				});
				if (txId === null) throw new Error("no transaction id");
				expect(wallet.sends).toHaveLength(1);
				expect(wallet.messageRequests).toBe(0);
				const confirmed = await vi.waitFor(
					async () => {
						const found = await createSolanaRpc(validator.rpcUrl)
							.getTransaction(toSignature(txId), {
								commitment: "confirmed",
								encoding: "json",
								maxSupportedTransactionVersion: 0,
							})
							.send();
						if (found === null) throw new Error("not confirmed yet");
						return found;
					},
					{ timeout: 30_000, interval: 250 },
				);
				expect(confirmed.meta?.err).toBeNull();
				expect(confirmed.transaction.message.accountKeys).toContain(REFERENCE);
				const merchantAccount = await validator.associatedAccount(
					validator.merchant,
				);
				const index =
					confirmed.transaction.message.accountKeys.indexOf(merchantAccount);
				const before = confirmed.meta?.preTokenBalances?.find(
					(entry) => entry.accountIndex === index,
				)?.uiTokenAmount.amount;
				const after = confirmed.meta?.postTokenBalances?.find(
					(entry) => entry.accountIndex === index,
				)?.uiTokenAmount.amount;
				expect(BigInt(after ?? "0") - BigInt(before ?? "0")).toBe(10_350_000n);
			},
			60_000,
		);
	},
);

describe("solanaWallets chain and RPC choice", () => {
	it("refuses a mainnet send with wallet_unavailable before the wallet is asked when rpcUrls names no mainnet URL", async () => {
		const owner = await payer();
		const wallet = registerSolanaWallet({ name: "Phantom", owner });
		const client = solanaWallets();
		const signal = new AbortController().signal;
		const session = await client.connector.connect(
			{ walletId: "Phantom", network: mainnet, walletConnectProjectId: null },
			signal,
		);
		await client.connector.ensureNetwork({ session, network: mainnet }, signal);
		expect(
			await rejection(client.connector.send(sendInput(session), signal)),
		).toBe("wallet_unavailable");
		expect(wallet.sends).toHaveLength(0);
	});

	it("makes Mobile Wallet Adapter authorize solana:devnet for a devnet connect", async () => {
		const devnet = walletNetwork(
			solanaNetwork(
				"solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
				"4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
			),
		);
		registerSolanaWallet({
			name: MWA_NAME,
			owner: await payer(),
			chains: SOLANA_WALLET_CHAINS.map((entry) => entry.chain),
		});
		await solanaWallets().connector.connect(
			{ walletId: MWA_NAME, network: devnet, walletConnectProjectId: null },
			new AbortController().signal,
		);
		await connectedStandard();
		expect(
			await MOBILE_WALLET_ADAPTER_CHAIN_SELECTOR.select(
				SOLANA_WALLET_CHAINS.map((entry) => entry.chain),
			),
		).toBe("solana:devnet");
	});
});
