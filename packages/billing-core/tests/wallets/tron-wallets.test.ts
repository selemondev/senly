import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createActor } from "xstate";

import { NILE_RECORDED } from "../../../senly/tests/support/tron/recorded-http";
import { startTronSimulator } from "../../../senly/tests/support/tron/simulator";
import type {
	StablecoinAttemptView,
	StablecoinNetworkOption,
} from "../../src/checkout-client";
import { STABLECOIN_LOGO_SOURCES } from "../../src/stablecoin-networks";
import {
	isWalletConnectorError,
	type StablecoinFamilyClient,
	type WalletConnectorErrorCode,
	type WalletNetwork,
	type WalletSession,
	type WalletInfo,
	type WalletWatchEvent,
} from "../../src/wallet";
import {
	walletFlowMachine,
	walletFlowState,
	walletFlowStep,
} from "../../src/wallet-flow";
import {
	listWallets,
	walletIcon,
	walletNetwork,
} from "../../src/wallet-resolve";
import {
	type TronBroadcastResult,
	type TronContractParameter,
	type TronLegacyConnectAnswer,
	type TronLegacyLink,
	type TronLegacyRequest,
	type TronLinkProvider,
	type TronLinkWeb,
	type TronProviderEvents,
	type TronRequest,
	type TronTransaction,
	TRONLINK_DEEP_LINK,
	TRONLINK_ICON,
	tronHexChainId,
	tronWallets,
} from "../../src/wallets/tron";
import { simulatedTransport } from "../support/wallet-simulation";

const MAINNET = "tron:728126428";
const NILE = "tron:3448148188";
const MAINNET_GENESIS =
	"00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc";
const NILE_GENESIS =
	"0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc";
const GENESIS_BY_HEX = new Map([
	["0x2b6653dc", MAINNET_GENESIS],
	["0xcd8690dc", NILE_GENESIS],
]);
const MAINNET_USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const NILE_USDT = "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf";
const PAYER = NILE_RECORDED.tokensOnlyAccount;
const SECOND_PAYER = "TSPrmJetAMo6S6RxMd4tswzeRCFVegBNig";
const RECIPIENT = NILE_RECORDED.merchant;
const PRO_PLAN_AMOUNT = "10350000";
const CHECKOUT_URL = "https://pay.example.com/c/cs_pro_monthly?lang=en";
const TRONLINK_ID = "org.tronlink.www";
const ANNOUNCED_TRONLINK_ID = "injected-1";
const ANNOUNCE_EVENT = "TIP6963:announceProvider";
const REQUEST_EVENT = "TIP6963:requestProvider";
const DECLINED = "Confirmation declined by user";

function tronOption(
	chainId: string,
	contract: string,
): StablecoinNetworkOption {
	const mainnet = chainId === MAINNET;
	return {
		id: mainnet ? "tron" : "tron_nile",
		family: "tron",
		chainId,
		name: mainnet ? "Tron" : "Tron Nile",
		feeAsset: "TRX",
		explorerName: "Tronscan",
		explorerTxUrl: "https://tronscan.org/#/transaction/{tx}",
		expectedWaitSeconds: 60,
		paymentUriVerified: false,
		assets: [
			{ symbol: "USDT", assetId: `${chainId}/trc20:${contract}`, decimals: 6 },
		],
		walletConnectProjectId: null,
	};
}

const MAINNET_OPTION = tronOption(MAINNET, MAINNET_USDT);
const NILE_OPTION = tronOption(NILE, NILE_USDT);
const mainnet: WalletNetwork = walletNetwork(MAINNET_OPTION);

type NodeBody = Readonly<Record<string, string | number | boolean>>;
type TronNode = (path: string, body: NodeBody) => Promise<NodeAnswer>;
type NodeAnswer = {
	blockID?: string;
	result?: boolean | { result?: boolean; message?: string };
	transaction?: TronTransaction;
	txid?: string;
	code?: string;
	message?: string;
};

type Build = {
	contract: string;
	selector: string;
	feeLimit: number;
	parameters: readonly TronContractParameter[];
	issuer: string;
};

type Listeners = {
	[E in keyof TronProviderEvents]: Set<
		(payload: TronProviderEvents[E]) => void
	>;
};

type SimulatedTronLinkOptions = {
	account?: string;
	chain?: string;
	node?: TronNode;
	tronLink?: boolean;
};

const localNode =
	(chain: () => string): TronNode =>
	async (path, body) => {
		if (path === "/wallet/getblock")
			return { blockID: GENESIS_BY_HEX.get(chain()) ?? "" };
		if (path === "/wallet/triggersmartcontract")
			return {
				result: { result: true },
				transaction: {
					txID: new Bun.CryptoHasher("sha256")
						.update(JSON.stringify(body))
						.digest("hex"),
				},
			};
		if (path === "/wallet/broadcasttransaction")
			return { result: true, txid: String(body.txID) };
		throw new Error(`no node answer for ${path}`);
	};

type WalletRefusal = { code: number; message: string };

type SimulatedTronLink = {
	readonly provider: TronLinkProvider;
	readonly requests: readonly TronRequest[];
	readonly builds: readonly Build[];
	readonly signs: readonly TronTransaction[];
	readonly broadcasts: readonly TronTransaction[];
	readonly messageRequests: number;
	listenerCount(): number;
	setChain(next: string): void;
	setAccount(next: string | null): void;
	failConnect(failure: WalletRefusal): void;
	refuseSwitch(failure: WalletRefusal | null): void;
	failNextSign(failure: Error | string): void;
	holdSign(): void;
	answerBroadcast(answer: TronBroadcastResult): void;
	answerBuild(answer: NodeAnswer): void;
};

function simulatedTronLink(
	options: SimulatedTronLinkOptions = {},
): SimulatedTronLink {
	let chain = options.chain ?? "0x2b6653dc";
	let account = options.account ?? PAYER;
	const node = options.node ?? localNode(() => chain);
	const listeners: Listeners = {
		accountsChanged: new Set(),
		chainChanged: new Set(),
	};
	const requests: TronRequest[] = [];
	const builds: Build[] = [];
	const signs: TronTransaction[] = [];
	const broadcasts: TronTransaction[] = [];
	let messageRequests = 0;
	let connectFailure: { code: number; message: string } | null = null;
	let switchFailure: { code: number; message: string } | null = null;
	let signFailure: Error | string | null = null;
	let signHold: Promise<never> | null = null;
	let broadcastAnswer: TronBroadcastResult | null = null;
	let buildAnswer: NodeAnswer | null = null;

	const emitChain = () => {
		for (const listener of listeners.chainChanged) listener({ chainId: chain });
	};

	const tronWeb: TronLinkWeb & {
		trx: { signMessageV2(message: string): Promise<string> };
	} = {
		trx: {
			getBlockByNumber: async (block) =>
				node("/wallet/getblock", {
					id_or_num: String(block),
					detail: false,
				}),
			sign: async (transaction) => {
				signs.push(transaction);
				if (signHold) return signHold;
				if (signFailure !== null) {
					const failure = signFailure;
					signFailure = null;
					// oxlint-disable-next-line prefer-promise-reject-errors
					return Promise.reject(failure);
				}
				return { ...transaction, signature: ["simulated-signature"] };
			},
			sendRawTransaction: async (transaction) => {
				broadcasts.push(transaction);
				if (broadcastAnswer) return broadcastAnswer;
				const answer = await node("/wallet/broadcasttransaction", {
					txID: transaction.txID,
					signature: (transaction.signature ?? []).join(","),
				});
				return {
					result: answer.result === true,
					txid: answer.txid,
					code: answer.code,
					message: answer.message,
				};
			},
			signMessageV2: async () => {
				messageRequests += 1;
				return "0x";
			},
		},
		transactionBuilder: {
			triggerSmartContract: async (
				contract,
				selector,
				{ feeLimit },
				parameters,
				issuer,
			) => {
				builds.push({ contract, selector, feeLimit, parameters, issuer });
				const answer =
					buildAnswer ??
					(await node("/wallet/triggersmartcontract", {
						owner_address: issuer,
						contract_address: contract,
						function_selector: selector,
						parameter: parameters.map((entry) => entry.value).join(","),
						fee_limit: feeLimit,
						visible: true,
					}));
				const result = answer.result instanceof Object ? answer.result : {};
				return { result, transaction: answer.transaction };
			},
		},
	};

	const provider: TronLinkProvider = {
		isTronLink: options.tronLink ?? true,
		tronWeb,
		request: async (request) => {
			requests.push(request);
			if (request.method === "eth_requestAccounts") {
				if (connectFailure) throw connectFailure;
				return [account];
			}
			if (switchFailure) throw switchFailure;
			chain = request.params[0].chainId;
			emitChain();
			return null;
		},
		on: (event, listener) => {
			listeners[event].add(listener);
		},
		removeListener: (event, listener) => {
			listeners[event].delete(listener);
		},
	};

	return {
		provider,
		requests,
		builds,
		signs,
		broadcasts,
		get messageRequests() {
			return messageRequests;
		},
		listenerCount: () =>
			listeners.accountsChanged.size + listeners.chainChanged.size,
		setChain(next: string) {
			chain = next;
			emitChain();
		},
		setAccount(next: string | null) {
			if (next !== null) account = next;
			for (const listener of listeners.accountsChanged)
				listener(next === null ? [] : [next]);
		},
		failConnect(failure: { code: number; message: string }) {
			connectFailure = failure;
		},
		refuseSwitch(failure: { code: number; message: string } | null) {
			switchFailure = failure;
		},
		failNextSign(failure: Error | string) {
			signFailure = failure;
		},
		holdSign() {
			signHold = new Promise<never>(() => undefined);
		},
		answerBroadcast(answer: TronBroadcastResult) {
			broadcastAnswer = answer;
		},
		answerBuild(answer: NodeAnswer) {
			buildAnswer = answer;
		},
	};
}

const responders = new Set<() => void>();

function announce(
	wallet: SimulatedTronLink,
	info = {
		uuid: "6b1e0f5c-tronlink",
		name: "TronLink",
		icon: "data:image/png;base64,iVBORw0KGgo=",
		rdns: TRONLINK_ID,
	},
) {
	const send = () =>
		globalThis.dispatchEvent(
			new CustomEvent(ANNOUNCE_EVENT, {
				detail: Object.freeze({ info, provider: wallet.provider }),
			}),
		);
	globalThis.addEventListener(REQUEST_EVENT, send);
	responders.add(() => globalThis.removeEventListener(REQUEST_EVENT, send));
	send();
}

afterEach(() => {
	for (const stop of responders) stop();
	responders.clear();
	Reflect.deleteProperty(globalThis, "window");
	vi.useRealTimers();
});

function discoverOnce(client: StablecoinFamilyClient) {
	let found: readonly WalletInfo[] = [];
	client.connector.discover((wallets) => {
		found = wallets;
	})();
	return found;
}

async function connected(
	wallet: SimulatedTronLink,
	signal = new AbortController().signal,
) {
	const client = tronWallets();
	announce(wallet);
	discoverOnce(client);
	const session = await client.connector.connect(
		{
			walletId: ANNOUNCED_TRONLINK_ID,
			network: mainnet,
			walletConnectProjectId: null,
		},
		signal,
	);
	return { client, session };
}

function injectedWeb(wallet: SimulatedTronLink): TronLinkWeb {
	const web = wallet.provider.tronWeb;
	if (!web) throw new Error("the simulated wallet has no tronWeb");
	return web;
}

function sendInput(session: WalletSession, network = mainnet) {
	return {
		session,
		network,
		assetId: `${network.chainId}/trc20:${network.chainId === MAINNET ? MAINNET_USDT : NILE_USDT}`,
		to: RECIPIENT,
		amount: PRO_PLAN_AMOUNT,
		decimals: 6,
		paymentUri: null,
	};
}

async function rejectionCode<T>(
	pending: Promise<T>,
): Promise<WalletConnectorErrorCode | "other"> {
	try {
		await pending;
	} catch (error) {
		return isWalletConnectorError(error) ? error.code : "other";
	}
	throw new Error("expected a rejection");
}

describe("tronWallets discovery", () => {
	it("lists a TIP-6963 wallet as injected and never a WalletConnect row", () => {
		const wallet = simulatedTronLink();
		const client = tronWallets();
		announce(wallet);
		expect(discoverOnce(client)).toEqual([
			{
				id: ANNOUNCED_TRONLINK_ID,
				name: "TronLink",
				icon: "data:image/png;base64,iVBORw0KGgo=",
				via: "injected",
			},
		]);
		expect(listWallets(discoverOnce(client), MAINNET_OPTION)).toHaveLength(1);
	});

	it("lists window.tron as TronLink with the bundled icon once 400 ms pass with no announcement", async () => {
		vi.useFakeTimers();
		const wallet = simulatedTronLink();
		Object.defineProperty(globalThis, "window", {
			value: { tron: wallet.provider },
			configurable: true,
		});
		const client = tronWallets();
		const seen: (readonly { id: string; icon: string | null }[])[] = [];
		const stop = client.connector.discover((wallets) => seen.push(wallets));
		expect(seen.at(-1)).toEqual([]);
		await vi.advanceTimersByTimeAsync(400);
		stop();
		expect(seen.at(-1)).toEqual([
			{
				id: TRONLINK_ID,
				name: "TronLink",
				icon: TRONLINK_ICON,
				via: "injected",
			},
		]);
	});

	it("bundles the TronLink icon as a data URL with a logo source entry", () => {
		expect(walletIcon(TRONLINK_ICON)).toBe(TRONLINK_ICON);
		expect(TRONLINK_ICON).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
		expect(
			STABLECOIN_LOGO_SOURCES.find((source) => source.mark === "TronLink"),
		).toEqual({
			mark: "TronLink",
			url: expect.stringMatching(/^https:\/\/github\.com\/tronweb3\//),
			checked: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
		});
	});
});

describe("tronWallets over the injected TronLink", () => {
	it("connects with eth_requestAccounts and reports the CAIP-2 chain read from the genesis block", async () => {
		const wallet = simulatedTronLink();
		const { session } = await connected(wallet);
		expect(session).toEqual({
			walletId: ANNOUNCED_TRONLINK_ID,
			account: PAYER,
			chainId: MAINNET,
		});
		expect(wallet.requests).toEqual([{ method: "eth_requestAccounts" }]);
	});

	it("maps a 4001 connect refusal to user_rejected", async () => {
		const wallet = simulatedTronLink();
		wallet.failConnect({ code: 4001, message: "User rejected the request." });
		await expect(rejectionCode(connected(wallet))).resolves.toBe(
			"user_rejected",
		);
	});

	it("waits for TronWeb after approval without requesting accounts twice", async () => {
		vi.useFakeTimers();
		const wallet = simulatedTronLink();
		const web = injectedWeb(wallet);
		let ready = false;
		Object.defineProperty(wallet.provider, "tronWeb", {
			get: () => ready && web,
		});
		const pending = connected(wallet);
		await vi.advanceTimersByTimeAsync(100);
		ready = true;
		await vi.advanceTimersByTimeAsync(100);
		expect((await pending).session.account).toBe(PAYER);
		expect(wallet.requests).toEqual([{ method: "eth_requestAccounts" }]);
	});

	it("stops waiting for TronWeb when the buyer cancels or the wallet stays locked", async () => {
		vi.useFakeTimers();
		const wallet = simulatedTronLink();
		Object.defineProperty(wallet.provider, "tronWeb", { value: false });
		const controller = new AbortController();
		const pending = connected(wallet, controller.signal);
		await vi.advanceTimersByTimeAsync(100);
		controller.abort();
		await expect(pending).rejects.toBe(controller.signal.reason);
		const retry = rejectionCode(connected(wallet));
		await vi.advanceTimersByTimeAsync(2_000);
		await expect(retry).resolves.toBe("wallet_unavailable");
	});

	it("derives 0x2b6653dc for tron:728126428 and 0xcd8690dc for tron:3448148188", () => {
		expect(tronHexChainId(MAINNET)).toBe("0x2b6653dc");
		expect(tronHexChainId(NILE)).toBe("0xcd8690dc");
		expect(tronHexChainId("eip155:1")).toBeNull();
	});

	it("asks wallet_switchEthereumChain with the derived hex id and gives network_switch_unavailable on a refusal or a missing method", async () => {
		const wallet = simulatedTronLink({ chain: "0xcd8690dc" });
		const { client, session } = await connected(wallet);
		const signal = new AbortController().signal;
		wallet.refuseSwitch({ code: 4001, message: "User rejected the request." });
		await expect(
			rejectionCode(
				client.connector.ensureNetwork({ session, network: mainnet }, signal),
			),
		).resolves.toBe("network_switch_unavailable");
		wallet.refuseSwitch({ code: 4200, message: "Unsupported method" });
		await expect(
			rejectionCode(
				client.connector.ensureNetwork({ session, network: mainnet }, signal),
			),
		).resolves.toBe("network_switch_unavailable");
		wallet.refuseSwitch(null);
		await client.connector.ensureNetwork({ session, network: mainnet }, signal);
		expect(wallet.requests.slice(1)).toEqual(
			Array.from({ length: 3 }, () => ({
				method: "wallet_switchEthereumChain",
				params: [{ chainId: "0x2b6653dc" }],
			})),
		);
	});

	it("builds one TRC-20 transfer to the server's recipient and contract with the base-unit amount", async () => {
		const wallet = simulatedTronLink();
		const { client, session } = await connected(wallet);
		const { txId } = await client.connector.send(
			sendInput(session),
			new AbortController().signal,
		);
		expect(wallet.builds).toEqual([
			{
				contract: MAINNET_USDT,
				selector: "transfer(address,uint256)",
				feeLimit: 100_000_000,
				parameters: [
					{ type: "address", value: RECIPIENT },
					{ type: "uint256", value: PRO_PLAN_AMOUNT },
				],
				issuer: PAYER,
			},
		]);
		expect(wallet.signs).toHaveLength(1);
		expect(txId).toBe(wallet.signs[0]?.txID);
		expect(wallet.requests).toEqual([{ method: "eth_requestAccounts" }]);
	});

	it("refuses an asset on another chain, a bad recipient or a non-integer amount with wallet_unavailable before the wallet is asked", async () => {
		const wallet = simulatedTronLink();
		const { client, session } = await connected(wallet);
		const signal = new AbortController().signal;
		for (const patch of [
			{ assetId: `${NILE}/trc20:${NILE_USDT}` },
			{ to: "0x8ba1f109551bD432803012645Ac136ddd64DBA72" },
			{ amount: "10.35" },
			{ amount: "0" },
		])
			await expect(
				rejectionCode(
					client.connector.send({ ...sendInput(session), ...patch }, signal),
				),
			).resolves.toBe("wallet_unavailable");
		expect(wallet.builds).toEqual([]);
		expect(wallet.signs).toEqual([]);
	});

	it("sends nothing when the wallet changes chain between ensureNetwork and send", async () => {
		const wallet = simulatedTronLink();
		const { client, session } = await connected(wallet);
		const signal = new AbortController().signal;
		await client.connector.ensureNetwork({ session, network: mainnet }, signal);
		wallet.setChain("0xcd8690dc");
		await expect(
			rejectionCode(client.connector.send(sendInput(session), signal)),
		).resolves.toBe("network_not_supported");
		expect(wallet.builds).toEqual([]);
		expect(wallet.signs).toEqual([]);
		expect(wallet.broadcasts).toEqual([]);
	});

	it("refuses a switch that leaves the wallet on the wrong network", async () => {
		const wallet = simulatedTronLink({ chain: "0xcd8690dc" });
		const { client, session } = await connected(wallet);
		wallet.provider.request = async () => null;
		await expect(
			rejectionCode(
				client.connector.ensureNetwork(
					{ session, network: mainnet },
					new AbortController().signal,
				),
			),
		).resolves.toBe("network_switch_unavailable");
	});

	it("never substitutes another payer while reading the network", async () => {
		const wallet = simulatedTronLink();
		const { client, session } = await connected(wallet);
		const stop = client.connector.watch(session, () => {});
		const pending = client.connector.send(
			sendInput(session),
			new AbortController().signal,
		);
		wallet.setAccount(SECOND_PAYER);
		await expect(rejectionCode(pending)).resolves.toBe("wallet_unavailable");
		expect(wallet.builds).toEqual([]);
		expect(wallet.signs).toEqual([]);
		stop();
		expect(wallet.listenerCount()).toBe(0);
	});

	it("does not sign after a network switch during the build", async () => {
		const wallet = simulatedTronLink();
		const { client, session } = await connected(wallet);
		const builder = injectedWeb(wallet).transactionBuilder;
		const build = builder.triggerSmartContract;
		builder.triggerSmartContract = (...args) => {
			const pending = build(...args);
			wallet.setChain("0xcd8690dc");
			return pending;
		};
		await expect(
			rejectionCode(
				client.connector.send(sendInput(session), new AbortController().signal),
			),
		).resolves.toBe("network_not_supported");
		expect(wallet.signs).toEqual([]);
		expect(wallet.listenerCount()).toBe(0);
	});

	it.each(["lock", "cancel"] as const)(
		"does not broadcast after a %s as the signature arrives",
		async (action) => {
			const wallet = simulatedTronLink();
			const { client, session } = await connected(wallet);
			const controller = new AbortController();
			const signature = Promise.withResolvers<TronTransaction>();
			const started = Promise.withResolvers<TronTransaction>();
			injectedWeb(wallet).trx.sign = (transaction) => {
				started.resolve(transaction);
				return signature.promise;
			};
			const pending = client.connector.send(
				sendInput(session),
				controller.signal,
			);
			const transaction = await started.promise;
			signature.resolve({ ...transaction, signature: ["simulated-signature"] });
			if (action === "lock") wallet.setAccount(null);
			else queueMicrotask(() => controller.abort());
			await expect(rejectionCode(pending)).resolves.toBe(
				action === "lock" ? "wallet_unavailable" : "outcome_unknown",
			);
			expect(wallet.broadcasts).toEqual([]);
			expect(wallet.listenerCount()).toBe(0);
		},
	);

	it("treats a lost broadcast response as unknown even if the provider reports a rejection", async () => {
		const wallet = simulatedTronLink();
		const { client, session } = await connected(wallet);
		injectedWeb(wallet).trx.sendRawTransaction = async () => {
			throw new Error(DECLINED);
		};
		await expect(
			rejectionCode(
				client.connector.send(sendInput(session), new AbortController().signal),
			),
		).resolves.toBe("outcome_unknown");
	});

	it.each<[string, () => SimulatedTronLink, WalletConnectorErrorCode]>([
		[
			"a declined signature",
			() => {
				const wallet = simulatedTronLink();
				wallet.failNextSign(DECLINED);
				return wallet;
			},
			"user_rejected",
		],
		[
			"BANDWITH_ERROR on broadcast",
			() => {
				const wallet = simulatedTronLink();
				wallet.answerBroadcast({
					result: false,
					code: "BANDWITH_ERROR",
					message:
						"4163636f756e74207265736f7572636520696e73756666696369656e74206572726f722e",
				});
				return wallet;
			},
			"insufficient_fee_funds",
		],
		[
			"a broadcast whose balance cannot pay for energy",
			() => {
				const wallet = simulatedTronLink();
				wallet.answerBroadcast({
					result: false,
					code: "CONTRACT_VALIDATE_ERROR",
					message: Buffer.from("balance is not sufficient").toString("hex"),
				});
				return wallet;
			},
			"insufficient_fee_funds",
		],
		[
			"a broadcast from an account that never received TRX",
			() => {
				const wallet = simulatedTronLink();
				wallet.answerBroadcast({
					result: false,
					code: "CONTRACT_VALIDATE_ERROR",
					message:
						"Contract validate error : account [TYERjqie9LNf1XcFSMmLLPj2Kx5nb4XjAn] does not exist",
				});
				return wallet;
			},
			"insufficient_fee_funds",
		],
		[
			"any other broadcast the node refused at validation",
			() => {
				const wallet = simulatedTronLink();
				wallet.answerBroadcast({
					result: false,
					code: "CONTRACT_VALIDATE_ERROR",
					message: Buffer.from(
						"Contract validate error : No contract or not a smart contract",
					).toString("hex"),
				});
				return wallet;
			},
			"wallet_unavailable",
		],
		[
			"an OTHER_ERROR broadcast",
			() => {
				const wallet = simulatedTronLink();
				wallet.answerBroadcast({ result: false, code: "OTHER_ERROR" });
				return wallet;
			},
			"outcome_unknown",
		],
		[
			"a transaction that expired while the buyer sat in the popup",
			() => {
				const wallet = simulatedTronLink();
				wallet.answerBroadcast({
					result: false,
					code: "TRANSACTION_EXPIRATION_ERROR",
				});
				return wallet;
			},
			"wallet_unavailable",
		],
		[
			"a TAPOS_ERROR broadcast",
			() => {
				const wallet = simulatedTronLink();
				wallet.answerBroadcast({ result: false, code: "TAPOS_ERROR" });
				return wallet;
			},
			"wallet_unavailable",
		],
		[
			"a throw after the transfer reached the wallet",
			() => {
				const wallet = simulatedTronLink();
				wallet.failNextSign(new Error("The wallet lost the connection."));
				return wallet;
			},
			"outcome_unknown",
		],
	])("maps %s to %s", async (_label, make, code) => {
		const wallet = make();
		const { client, session } = await connected(wallet);
		await expect(
			rejectionCode(
				client.connector.send(sendInput(session), new AbortController().signal),
			),
		).resolves.toBe(code);
		expect(wallet.signs).toHaveLength(1);
	});

	it("maps a build the fee balance cannot cover to insufficient_fee_funds without asking the wallet", async () => {
		const wallet = simulatedTronLink();
		wallet.answerBuild({
			result: { result: false, message: "balance is not sufficient" },
		});
		const { client, session } = await connected(wallet);
		await expect(
			rejectionCode(
				client.connector.send(sendInput(session), new AbortController().signal),
			),
		).resolves.toBe("insufficient_fee_funds");
		expect(wallet.signs).toEqual([]);
	});

	it("gives outcome_unknown when the signal aborts after the transfer reached the wallet", async () => {
		const wallet = simulatedTronLink();
		wallet.holdSign();
		const { client, session } = await connected(wallet);
		const controller = new AbortController();
		const pending = rejectionCode(
			client.connector.send(sendInput(session), controller.signal),
		);
		await vi.waitFor(() => expect(wallet.signs).toHaveLength(1));
		controller.abort();
		await expect(pending).resolves.toBe("outcome_unknown");
	});

	it("reports account and chain changes and leaves no listener after disconnect or after the watch stops", async () => {
		const wallet = simulatedTronLink();
		const { client, session } = await connected(wallet);
		const events: WalletWatchEvent[] = [];
		const stop = client.connector.watch(session, (event) => events.push(event));
		expect(wallet.listenerCount()).toBe(2);
		wallet.setAccount(SECOND_PAYER);
		wallet.setChain("0xcd8690dc");
		wallet.setAccount(null);
		expect(events).toEqual([
			{ type: "account", account: SECOND_PAYER },
			{ type: "network", chainId: NILE },
			{ type: "ended" },
		]);
		stop();
		expect(wallet.listenerCount()).toBe(0);

		client.connector.watch(session, (event) => events.push(event));
		client.connector.watch(session, (event) => events.push(event));
		expect(wallet.listenerCount()).toBe(4);
		await client.connector.disconnect(session);
		expect(wallet.listenerCount()).toBe(0);
		wallet.setChain("0x2b6653dc");
		expect(events).toHaveLength(3);
	});
});

type LegacyPage = {
	tron?: TronLinkProvider;
	tronLink?: TronLegacyLink;
	tronWeb?: TronLinkWeb | false;
};

function legacyInAppBrowser(
	wallet: SimulatedTronLink,
	answer: TronLegacyConnectAnswer,
	injects: "tronLink" | "tronWeb only" | "with window.tron",
): readonly TronLegacyRequest[] {
	const requests: TronLegacyRequest[] = [];
	const tronWeb: TronLinkWeb = {
		...injectedWeb(wallet),
		defaultAddress: { base58: PAYER },
	};
	const tronLink: TronLegacyLink = {
		tronWeb,
		request: async (request) => {
			requests.push(request);
			if (request.method === "wallet_switchEthereumChain") {
				await wallet.provider.request(request);
				return null;
			}
			return answer;
		},
	};
	const page: LegacyPage =
		injects === "tronWeb only"
			? { tronWeb }
			: injects === "with window.tron"
				? { tron: wallet.provider, tronLink, tronWeb }
				: { tronLink, tronWeb };
	Object.defineProperty(globalThis, "window", {
		value: page,
		configurable: true,
	});
	return requests;
}

async function discoverAfterWindow(client: StablecoinFamilyClient) {
	vi.useFakeTimers();
	let found: readonly WalletInfo[] = [];
	const stop = client.connector.discover((wallets) => {
		found = wallets;
	});
	await vi.advanceTimersByTimeAsync(400);
	stop();
	vi.useRealTimers();
	return found;
}

describe("tronWallets in the TronLink in-app browser", () => {
	const connectInput = {
		walletId: TRONLINK_ID,
		network: mainnet,
		walletConnectProjectId: null,
	};

	it("connects through window.tronLink with tron_requestAccounts when TIP-6963 and window.tron are absent, then pays with one signature", async () => {
		const wallet = simulatedTronLink();
		const requests = legacyInAppBrowser(
			wallet,
			{ code: 200, message: "User allowed the request." },
			"tronLink",
		);
		const client = tronWallets();
		expect(await discoverAfterWindow(client)).toEqual([
			{
				id: TRONLINK_ID,
				name: "TronLink",
				icon: TRONLINK_ICON,
				via: "injected",
			},
		]);
		const signal = new AbortController().signal;
		const session = await client.connector.connect(connectInput, signal);
		expect(session).toEqual({
			walletId: TRONLINK_ID,
			account: PAYER,
			chainId: MAINNET,
		});
		await client.connector.ensureNetwork({ session, network: mainnet }, signal);
		const { txId } = await client.connector.send(sendInput(session), signal);
		expect(txId).toBe(wallet.signs[0]?.txID);
		expect(wallet.signs).toHaveLength(1);
		expect(requests).toEqual([{ method: "tron_requestAccounts" }]);
	});

	it("asks the legacy wallet_switchEthereumChain when the in-app wallet is on Nile", async () => {
		const wallet = simulatedTronLink({ chain: "0xcd8690dc" });
		const requests = legacyInAppBrowser(
			wallet,
			{ code: 200, message: "The site is already in the whitelist" },
			"tronLink",
		);
		const client = tronWallets();
		await discoverAfterWindow(client);
		const signal = new AbortController().signal;
		const session = await client.connector.connect(connectInput, signal);
		expect(session.chainId).toBe(NILE);
		await client.connector.ensureNetwork({ session, network: mainnet }, signal);
		expect(requests).toEqual([
			{ method: "tron_requestAccounts" },
			{
				method: "wallet_switchEthereumChain",
				params: [{ chainId: "0x2b6653dc" }],
			},
		]);
	});

	it.each<[string, TronLegacyConnectAnswer, WalletConnectorErrorCode]>([
		["a locked wallet's empty answer", "", "wallet_unavailable"],
		[
			"a 4001 refusal",
			{ code: 4001, message: "User rejected the request" },
			"user_rejected",
		],
		[
			"a 4000 duplicate request",
			{ code: 4000, message: "Authorization requests are being processed" },
			"wallet_unavailable",
		],
	])("maps %s to %s", async (_label, answer, code) => {
		const wallet = simulatedTronLink();
		legacyInAppBrowser(wallet, answer, "tronLink");
		const client = tronWallets();
		await discoverAfterWindow(client);
		await expect(
			rejectionCode(
				client.connector.connect(connectInput, new AbortController().signal),
			),
		).resolves.toBe(code);
	});

	it("connects an app that injects only window.tronWeb with its authorized default address", async () => {
		const wallet = simulatedTronLink();
		legacyInAppBrowser(wallet, "", "tronWeb only");
		const client = tronWallets();
		expect(await discoverAfterWindow(client)).toHaveLength(1);
		const session = await client.connector.connect(
			connectInput,
			new AbortController().signal,
		);
		expect(session.account).toBe(PAYER);
	});

	it("prefers window.tron and never sends tron_requestAccounts when it exists", async () => {
		const wallet = simulatedTronLink();
		const requests = legacyInAppBrowser(
			wallet,
			{ code: 200, message: "User allowed the request." },
			"with window.tron",
		);
		const client = tronWallets();
		await discoverAfterWindow(client);
		await client.connector.connect(connectInput, new AbortController().signal);
		expect(requests).toEqual([]);
		expect(wallet.requests).toEqual([{ method: "eth_requestAccounts" }]);
	});
});

describe("tronWallets links", () => {
	it("returns Open in TronLink whose param decodes to the four-key open request with the checkout URL", () => {
		const [link, ...rest] =
			tronWallets().deepLinks?.({ url: CHECKOUT_URL }) ?? [];
		expect(rest).toEqual([]);
		expect(link?.walletId).toBe(TRONLINK_ID);
		expect(link?.name).toBe("TronLink");
		expect(link?.href.startsWith(TRONLINK_DEEP_LINK)).toBe(true);
		const param = new URL(link?.href ?? "").searchParams.get("param") ?? "";
		expect(Object.entries(JSON.parse(param))).toEqual([
			["url", CHECKOUT_URL],
			["action", "open"],
			["protocol", "TronLink"],
			["version", "1.0"],
		]);
	});
});

type FlowFixture = {
	option: StablecoinNetworkOption;
	attempt: Partial<StablecoinAttemptView>;
	wallet: SimulatedTronLink;
};

function startTronFlow(fixture: FlowFixture) {
	announce(fixture.wallet);
	const transport = simulatedTransport({
		networks: [fixture.option],
		attempt: fixture.attempt,
	});
	const actor = createActor(walletFlowMachine, {
		input: {
			transport,
			networks: [fixture.option],
			families: [tronWallets()],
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
	const toConnecting = async () => {
		await vi.waitFor(() => expect(state()).toBe("choosing_asset"));
		actor.send({
			type: "CHOOSE_ASSET",
			network: fixture.option.id,
			asset: "USDT",
		});
		await vi.waitFor(() => expect(state()).toBe("choosing_method"));
		actor.send({ type: "PAY_WITH_WALLET" });
		await vi.waitFor(() => expect(state()).toBe("choosing_wallet"), {
			timeout: 3_000,
		});
		actor.send({ type: "CHOOSE_WALLET", walletId: ANNOUNCED_TRONLINK_ID });
	};
	const view = (patch: Partial<StablecoinAttemptView>) => {
		actor.send({ type: "ATTEMPT_VIEW", view: transport.update(patch) });
	};
	return { actor, transport, state, toConnecting, view };
}

const proPlanAttempt = (to: string): Partial<StablecoinAttemptView> => ({
	amount: PRO_PLAN_AMOUNT,
	remaining: PRO_PLAN_AMOUNT,
	decimals: 6,
	address: to,
	paymentUri: null,
});

describe("tronWallets in the checkout wallet flow", () => {
	it("gives a wallet on Nile the Switch to Tron step, and a refusal shows the check-again form", async () => {
		const wallet = simulatedTronLink({ chain: "0xcd8690dc" });
		wallet.refuseSwitch({ code: 4001, message: "User rejected the request." });
		const flow = startTronFlow({
			option: MAINNET_OPTION,
			attempt: proPlanAttempt(RECIPIENT),
			wallet,
		});
		await flow.toConnecting();
		await vi.waitFor(() =>
			expect(flow.actor.getSnapshot().value).toEqual({
				switching_network: "waiting",
			}),
		);
		expect(walletFlowStep(flow.actor.getSnapshot())).toBe("switching_network");
		expect(flow.actor.getSnapshot().context.note).toBe("switch_unavailable");
		expect(flow.actor.getSnapshot().can({ type: "CHECK_AGAIN" })).toBe(true);
		wallet.refuseSwitch(null);
		flow.actor.send({ type: "CHECK_AGAIN" });
		await vi.waitFor(() => expect(flow.state()).toBe("ready"));
		expect(wallet.signs).toEqual([]);
		flow.actor.stop();
	});

	it("moves a send that throws after hand-off from awaiting_signature to submitted with no transaction id, keeps Pay and self-confirm closed, then expires", async () => {
		const wallet = simulatedTronLink();
		wallet.failNextSign(new Error("The wallet lost the connection."));
		const flow = startTronFlow({
			option: MAINNET_OPTION,
			attempt: proPlanAttempt(RECIPIENT),
			wallet,
		});
		const seen: string[] = [];
		flow.actor.subscribe((snapshot) => seen.push(walletFlowState(snapshot)));
		await flow.toConnecting();
		await vi.waitFor(() => expect(flow.state()).toBe("ready"));
		flow.actor.send({ type: "CONFIRM_PAY" });
		await vi.waitFor(() => expect(flow.state()).toBe("submitted"));
		expect(seen.slice(seen.indexOf("awaiting_signature")).at(-1)).toBe(
			"submitted",
		);
		const snapshot = flow.actor.getSnapshot();
		expect(snapshot.context.txId).toBeNull();
		expect(snapshot.can({ type: "CONFIRM_PAY" })).toBe(false);
		expect(
			snapshot.can({ type: "REPORT_TRANSACTION", txId: "a".repeat(64) }),
		).toBe(false);
		expect(flow.transport.gates.reportTransaction.calls).toEqual([]);
		flow.view({ serverTime: "2026-11-18T12:01:00.000Z" });
		expect(flow.state()).toBe("submitted");
		flow.view({ serverTime: "2026-11-18T12:15:01.000Z" });
		expect(flow.state()).toBe("expired");
		expect(wallet.signs).toHaveLength(1);
		flow.actor.stop();
	});
});

describe("tronWallets backed by the Tron simulator", () => {
	const simulatorReady = startTronSimulator({ sources: 1 });
	afterAll(async () => (await simulatorReady).stop());

	it("pays a USD 10.35 attempt on Nile through to the receipt with one approval request and no message signing", async () => {
		const simulator = await simulatorReady;
		const source = simulator.sources[0];
		if (source === undefined) throw new Error("no simulator source");
		const txId =
			"7c2d4f9e1a3b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f";
		const triggerBody = {
			owner_address: PAYER,
			contract_address: NILE_USDT,
			function_selector: "transfer(address,uint256)",
			parameter: `${RECIPIENT},${PRO_PLAN_AMOUNT}`,
			fee_limit: 100_000_000,
			visible: true,
		};
		simulator.script({
			method: "POST",
			path: "/wallet/triggersmartcontract",
			body: triggerBody,
			status: 200,
			response: { result: { result: true }, transaction: { txID: txId } },
		});
		simulator.script({
			method: "POST",
			path: "/wallet/broadcasttransaction",
			body: { txID: txId, signature: "simulated-signature" },
			status: 200,
			response: { result: true, txid: txId },
		});
		const node: TronNode = async (path, body) => {
			const response = await simulator.fetchFn(`${source.url}${path}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!response.ok)
				throw new Error(`simulator answered ${response.status}`);
			return response.json();
		};
		const wallet = simulatedTronLink({ chain: "0xcd8690dc", node });
		const flow = startTronFlow({
			option: NILE_OPTION,
			attempt: proPlanAttempt(RECIPIENT),
			wallet,
		});
		await flow.toConnecting();
		await vi.waitFor(() => expect(flow.state()).toBe("ready"));
		flow.actor.send({ type: "CONFIRM_PAY" });
		await vi.waitFor(() => expect(flow.state()).toBe("submitted"));
		expect(flow.actor.getSnapshot().context.txId).toBe(txId);
		await vi.waitFor(() =>
			expect(flow.transport.gates.reportTransaction.calls).toHaveLength(1),
		);
		flow.view({ stage: "succeeded", txId });
		await vi.waitFor(() => expect(flow.state()).toBe("succeeded"));
		expect(simulator.unmatched).toEqual([]);
		expect(wallet.requests).toEqual([{ method: "eth_requestAccounts" }]);
		expect(wallet.signs).toEqual([{ txID: txId }]);
		expect(wallet.messageRequests).toBe(0);
		flow.actor.stop();
	});
});
