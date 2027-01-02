export type WalletVia = "injected" | "mobile_wallet_adapter" | "walletconnect";

export type WalletInfo = {
	id: string;
	name: string;
	icon: string | null;
	via: WalletVia;
};

export type WalletDeepLink = {
	walletId: string;
	name: string;
	href: string;
};

export type WalletPairing = {
	uri: string;
	links: readonly WalletDeepLink[];
};

export type WalletNetwork = {
	id: string;
	chainId: string;
	name: string;
};

export type WalletConnectInput = {
	walletId: string;
	network: WalletNetwork;
	walletConnectProjectId: string | null;
	onPairing?: (pairing: WalletPairing) => void;
};

export type WalletSession = {
	walletId: string;
	account: string;
	chainId: string;
};

export type WalletWatchEvent =
	| { type: "account"; account: string }
	| { type: "network"; chainId: string }
	| { type: "ended" };

export type WalletEnsureNetworkInput = {
	session: WalletSession;
	network: WalletNetwork;
};

export type WalletBalanceInput = WalletEnsureNetworkInput & {
	assetId: string;
	decimals: number;
};

export type WalletBalance = {
	assetId: string;
	/** Unsigned integer in the token’s smallest units. */
	amount: string;
	decimals: number;
};

export type WalletSendInput = WalletBalanceInput & {
	to: string;
	amount: string;
	/** The attempt's payment URI; a Solana Pay URI carries the attempt's reference key. */
	paymentUri: string | null;
};

export type WalletSendResult = {
	txId: string;
};

export type WalletAppLinkInput = {
	walletId: string;
};

export interface WalletConnector {
	readonly family: string;
	discover(onChange: (wallets: readonly WalletInfo[]) => void): () => void;
	connect(
		input: WalletConnectInput,
		signal: AbortSignal,
	): Promise<WalletSession>;
	watch(
		session: WalletSession,
		onEvent: (event: WalletWatchEvent) => void,
	): () => void;
	ensureNetwork(
		input: WalletEnsureNetworkInput,
		signal: AbortSignal,
	): Promise<void>;
	/** Read the connected account’s token balance without asking the buyer to sign. */
	getBalance?(
		input: WalletBalanceInput,
		signal: AbortSignal,
	): Promise<WalletBalance>;
	send(input: WalletSendInput, signal: AbortSignal): Promise<WalletSendResult>;
	disconnect(session: WalletSession): Promise<void>;
	appLink?(input: WalletAppLinkInput): string | null;
}

export type WalletConnectorErrorCode =
	| "user_rejected"
	| "network_switch_unavailable"
	| "network_not_supported"
	| "insufficient_funds"
	| "insufficient_fee_funds"
	| "wallet_unavailable"
	| "outcome_unknown"
	| "unknown";

export const WALLET_DISCOVERY_WINDOW_MS = 400;

const WALLET_CONNECTOR_ERROR = Symbol.for("senly.wallet-connector-error");

export class WalletConnectorError extends Error {
	readonly code: WalletConnectorErrorCode;
	readonly [WALLET_CONNECTOR_ERROR] = true;

	constructor(code: WalletConnectorErrorCode, message?: string) {
		super(message ?? code);
		this.name = "WalletConnectorError";
		this.code = code;
	}
}

interface BrandedWalletConnectorError {
	readonly [WALLET_CONNECTOR_ERROR]?: boolean;
}

export function isWalletConnectorError(
	value: unknown,
): value is WalletConnectorError {
	if (!(value instanceof Object) || value instanceof Function) return false;
	if (!(WALLET_CONNECTOR_ERROR in value)) return false;
	// SAFETY: checked non-function Object with the brand symbol key present above.
	return (
		(value as BrandedWalletConnectorError)[WALLET_CONNECTOR_ERROR] === true
	);
}

export type WalletAppIdentity = {
	name: string;
	description: string;
	icon: string | null;
};

export type WalletConnectNamespace = {
	chains: readonly string[];
	methods: readonly string[];
	events: readonly string[];
};

export type WalletConnectProposal = Readonly<
	Record<string, WalletConnectNamespace>
>;

export type WalletConnectPairInput = {
	projectId: string;
	network: WalletNetwork;
	namespaces: WalletConnectProposal;
};

export type WalletConnectRequestParam = Readonly<Record<string, string>>;

export type WalletConnectRequest = {
	chain: string;
	method: string;
	params: WalletConnectRequestParam | readonly WalletConnectRequestParam[];
	/** The field of an object answer that holds the transaction id; a string answer is the id itself. */
	resultField?: string;
};

export type WalletConnectSessionEvent =
	| { type: "event"; name: string; chain: string; values: readonly string[] }
	| { type: "ended" };

export interface WalletConnectSession extends WalletSession {
	readonly appLink: string | null;
	accounts(): readonly string[];
	request(request: WalletConnectRequest, signal: AbortSignal): Promise<string>;
	watch(onEvent: (event: WalletConnectSessionEvent) => void): () => void;
	disconnect(): Promise<void>;
}

export interface WalletConnectTransport {
	connect(
		input: WalletConnectPairInput,
		onPairing: (pairing: WalletPairing) => void,
		signal: AbortSignal,
	): Promise<WalletConnectSession>;
}

export type WalletStepCopy = {
	connectBody: string;
	pairBody: string;
	switchBody: string;
	switchUnavailableBody: string;
	approveBody: string;
	sendFailedBody: string;
	feeFundsBody: string;
	noWalletBody: string;
};

export type WalletExplorerInput = {
	template: string;
	txId: string;
};

export interface StablecoinFamilyClient {
	readonly family: string;
	readonly connector: WalletConnector;
	readonly deepLinks?: (input: { url: string }) => readonly WalletDeepLink[];
	readonly explorerTxUrl?: (input: WalletExplorerInput) => string | null;
	readonly copy?: Partial<WalletStepCopy>;
}
