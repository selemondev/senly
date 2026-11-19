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

export type WalletSendInput = {
	session: WalletSession;
	network: WalletNetwork;
	assetId: string;
	to: string;
	amount: string;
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

export function isWalletConnectorError(
	value: unknown,
): value is WalletConnectorError {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as Record<symbol, unknown>)[WALLET_CONNECTOR_ERROR] === true
	);
}

export type WalletAppIdentity = {
	name: string;
	url: string;
	icon: string | null;
};

export interface WalletConnectTransport {
	readonly projectId: string;
	connect(
		input: { network: WalletNetwork; app: WalletAppIdentity },
		onPairing: (pairing: WalletPairing) => void,
		signal: AbortSignal,
	): Promise<WalletSession>;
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

export interface StablecoinFamilyClient {
	readonly family: string;
	readonly connector: WalletConnector;
	readonly deepLinks?: (input: { url: string }) => readonly WalletDeepLink[];
	readonly copy?: Partial<WalletStepCopy>;
}
