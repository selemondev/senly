import type {
	StablecoinAssetOption,
	StablecoinAttemptView,
	StablecoinNetworkOption,
} from "./checkout-client";
import { type FUNDING_NETWORKS, fundingDestination } from "./funding-assets";
import { fill } from "./template";
import type { WalletStepCopy } from "./wallet";
import type { WalletFlowContext, WalletFlowStep } from "./wallet-flow";

export const STABLECOIN_WALLET_STEP_COPY: WalletStepCopy = {
	connectBody: "Approve the connection in {wallet}.",
	pairBody: "Scan the QR code with a wallet app on a phone.",
	switchBody: "Approve the switch to {network} in {wallet}.",
	switchUnavailableBody:
		"{wallet} cannot switch networks from this page. Switch to {network} in the wallet, then check again.",
	approveBody:
		"Check that {wallet} shows {amount} {asset} to an address that starts with {first6} and ends with {last6}, then approve.",
	sendFailedBody: "The wallet could not send the transfer.",
	feeFundsBody:
		"The wallet does not hold enough {fee_asset} on {network} to pay the network fee. Nothing was sent.",
	noWalletBody: "Pay by sending the amount to an address instead.",
};

export const STABLECOIN_CHECKOUT_DEFAULTS = {
	backLabel: "Back",
	copyLabel: "Copy",
	copiedLabel: "Copied",
	orLabel: "or",
	tryAgainLabel: "Try again",
	checkAgainLabel: "Check again",

	chooseAssetTitle: "Choose token and network",
	tokenLabel: "Token",
	networkLabel: "Network",
	networkFeeNote: "Network fee paid in {fee_asset}.",
	tronFeeNote:
		"Network fee paid in {fee_asset}. Sending {asset} on Tron uses energy and bandwidth, which cost {fee_asset}.",
	continueLabel: "Continue",
	changeNetworkLabel: "Change token or network",
	reservingLabel: "Reserving amount…",

	tokenAmount: "{amount} {asset}",
	fiatAmount: "{currency} {amount}",
	reservedFor: "Amount reserved for {time}",
	remainingNote: "{amount} {asset} left to send.",
	paidWithTemplate: "{asset} on {network}",

	payTitle: "Pay {amount} {asset}",
	payBySendingLabel: "Pay by sending",

	installedLabel: "Installed",
	onThisPhoneLabel: "On this phone",
	walletConnectLabel: "WalletConnect",

	openInWalletLabel: "Open in {wallet}",
	sendFromPhoneWalletLabel: "Send from a wallet on this phone",
	anotherWalletLabel: "Another wallet",
	copyAmountAndAddressLabel: "Copy amount and address",
	payFromAnotherDeviceLabel: "Pay from another device",
	linkFallbackNote:
		"No wallet opened. The amount and address can be copied instead.",

	noWalletTitle: "No wallet found in this browser",

	connectingTitle: "Requesting connection",
	connectWalletTitle: "Connect a wallet",
	connectWalletLabel: "Connect wallet",
	otherWalletsLabel: "Other wallets",
	noWalletLinkLabel: "I don't have a wallet",
	disconnectLabel: "Disconnect",
	payAmountLabel: "Pay {amount} {asset}",
	connectPhoneWalletTitle: "Connect a wallet on a phone",
	openWalletLabel: "Open {wallet}",
	otherWalletLabel: "Other wallet",
	copyConnectionLinkLabel: "Copy connection link",

	switchNetworkTitle: "Switch to {network}",

	reviewTitle: "Review and pay",
	amountLabel: "Amount",
	toLabel: "To",
	reviewFeeNote:
		"The wallet shows a separate network fee, paid in {fee_asset}.",

	approveTitle: "Approve in {wallet}",

	sentTitle: "Transfer sent",
	sentBody:
		"Checking {network} for the transfer. Nothing needs to be sent again.",
	sentUnknownTitle: "Checking for payment on {network}",
	sentUnknownBody:
		"The wallet may have already sent the payment. Checkout will update automatically when the payment appears on {network}. Do not pay again.",

	connectionDeclinedNote: "The wallet declined the connection.",
	transferDeclinedNote: "The wallet declined the transfer. Nothing was sent.",
	connectionFailedNote: "The wallet could not connect.",
	reserveFailedNote: "The amount could not be reserved.",
	fundsNote:
		"The wallet does not hold enough {asset} on {network}. Nothing was sent.",

	fundingLinkLabel: "View funding options at {host} (opens in a new tab)",
	fundingAction: "View funding options",
	shortfallTitle: "Not enough {asset} on {network}",
	shortfallBody:
		"Nothing was sent. Add {asset} to this wallet, then try again.",
	balanceTitle: "{amount} more {asset} needed on {network}",
	balanceBody: "This wallet holds {balance} {asset}. Add funds before paying.",
	retryAmountLabel: "Retry payment · {amount} {asset}",

	sendTitle: "Send {amount} {asset}",
	addressLabel: "Address",
	lookAlikeWarning:
		"Compare every character of the address in the wallet before sending. Look-alike addresses can share the first and last characters.",
	transactionIdLabel: "Enter a transaction ID",
	transactionIdSubmitLabel: "Submit",

	transferSeenTitle: "Transfer seen",
	confirmingTitle: "Confirming payment",
	sentStopLabel: "Sent",
	seenStopLabel: "Seen",
	finalStopLabel: "Final",
	networkDelayedNote: "{network} is delayed",

	paidTitle: "Payment successful",
	viewOnExplorerLabel: "View on {explorer}",

	expiredTitle: "Amount no longer reserved",
	expiredBody: "The reserved amount expired before a transfer arrived.",
	startAgainLabel: "Start again",

	underReviewTitle: "Payment under review",
	underReviewBody:
		"The transfer arrived and needs a manual check before the payment completes.",

	failedTitle: "Payment failed",
	failedBody: "The payment did not go through.",

	installedWalletName: "{wallet}, installed",
	phoneWalletName: "{wallet}, on this phone",
	sharedNameLabel: "Two wallets use this name",
	sharedNameWalletName: "{wallet}. Two wallets use this name",
	openInWalletName: "Open in {wallet}",
	anotherWalletName: "Another wallet, through WalletConnect",
	pairingQrName: "QR code for connecting a wallet on a phone",
	sendQrName: "QR code for the {network} address",
	copyAmountName: "Copy amount",
	copyAddressName: "Copy address",
	amountCopiedMessage: "Amount copied",
	addressCopiedMessage: "Address copied",
	connectionLinkCopiedMessage: "Connection link copied",
	progressName: "Payment progress",

	walletStepCopy: STABLECOIN_WALLET_STEP_COPY,
} as const;

export type StablecoinCheckoutCopy = typeof STABLECOIN_CHECKOUT_DEFAULTS;

/** Words that never appear in stablecoin checkout copy, matched as whole words regardless of case. */
export const STABLECOIN_COPY_BANNED_WORDS = [
	"you",
	"your",
	"gas",
	"hash",
	"M-PESA",
	"pairing",
	"session",
	"relay",
	"deep link",
] as const;

type FeeNoteNetwork = Pick<StablecoinNetworkOption, "family" | "feeAsset">;

/** The fee line for a network row: Tron adds that energy and bandwidth cost the fee asset. */
export function stablecoinFeeNote(
	network: FeeNoteNetwork,
	asset: string,
): string {
	return (
		stablecoinSendFeeNote(network, asset) ??
		fill(STABLECOIN_CHECKOUT_DEFAULTS.networkFeeNote, {
			fee_asset: network.feeAsset,
		})
	);
}

/** The fee line the Send step shows, or null for a family whose fee needs no explanation there. */
export function stablecoinSendFeeNote(
	network: FeeNoteNetwork,
	asset: string,
): string | null {
	return network.family === "tron"
		? fill(STABLECOIN_CHECKOUT_DEFAULTS.tronFeeNote, {
				fee_asset: network.feeAsset,
				asset,
			})
		: null;
}

/** Formats a base-unit integer string with exactly `decimals` fraction digits and a "." separator in every locale. */
export function formatTokenAmount(baseUnits: string, decimals: number): string {
	if (!/^\d+$/.test(baseUnits)) {
		throw new RangeError(`"${baseUnits}" is not a base-unit amount.`);
	}
	if (!Number.isInteger(decimals) || decimals < 0) {
		throw new RangeError(`${decimals} is not a decimal count.`);
	}
	const digits = baseUnits.replace(/^0+/, "").padStart(decimals + 1, "0");
	if (decimals === 0) return digits;
	const split = digits.length - decimals;
	return `${digits.slice(0, split)}.${digits.slice(split)}`;
}

export type SplitAddress = {
	start: string;
	middle: string;
	end: string;
};

const ADDRESS_EDGE = 6;

/** Splits an address into its first six, middle and last six characters. */
export function splitAddress(address: string): SplitAddress {
	const start = address.slice(0, ADDRESS_EDGE);
	const endStart = Math.max(start.length, address.length - ADDRESS_EDGE);
	return {
		start,
		middle: address.slice(start.length, endStart),
		end: address.slice(endStart),
	};
}

/** Formats a remaining duration as "m:ss" (or "h:mm:ss"), rounded up to the second and clamped at "0:00". */
export function formatCountdown(ms: number): string {
	const totalSeconds = Number.isFinite(ms)
		? Math.max(0, Math.ceil(ms / 1000))
		: 0;
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = String(totalSeconds % 60).padStart(2, "0");
	return hours > 0
		? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
		: `${minutes}:${seconds}`;
}

type FundingNetworks = typeof FUNDING_NETWORKS;
type Destinations = Readonly<Record<string, string>>;

/** Merchant URLs by network ID and built-in token symbol. An exact assetId takes precedence and supports custom tokens. */
export type StablecoinFundingLinks = Readonly<
	Record<string, Destinations> & {
		[N in keyof FundingNetworks]?: Destinations &
			Readonly<Partial<Record<keyof FundingNetworks[N]["assets"], string>>>;
	}
>;

type WalletPayment = Pick<
	WalletFlowContext,
	"network" | "asset" | "attempt" | "txId"
>;

export function isActiveWalletPayment(
	step: WalletFlowStep,
	context: WalletPayment,
	remainingMs: number | null,
): context is {
	network: StablecoinNetworkOption;
	asset: StablecoinAssetOption;
	attempt: StablecoinAttemptView;
	txId: null;
} {
	const { attempt, network, asset } = context;
	if (!attempt || !network || !asset) return false;
	return (
		step === "ready" &&
		attempt.network === network.id &&
		attempt.asset === asset.symbol &&
		(attempt.stage === "awaiting_transfer" ||
			attempt.stage === "partially_paid") &&
		!attempt.networkDelayed &&
		attempt.txId === null &&
		context.txId === null &&
		remainingMs !== null &&
		Number.isFinite(remainingMs) &&
		remainingMs > 0
	);
}

/** Only an unexpired, unsent wallet payment can offer help with a token shortfall. */
export function stablecoinFundingLink(
	links: StablecoinFundingLinks | undefined,
	step: WalletFlowStep,
	context: Pick<
		WalletFlowContext,
		"note" | "network" | "asset" | "attempt" | "txId"
	>,
	remainingMs: number | null,
): { href: string; hostname: string } | null {
	if (
		!links ||
		context.note !== "insufficient_funds" ||
		!isActiveWalletPayment(step, context, remainingMs)
	) {
		return null;
	}

	const { network, asset } = context;
	if (!Object.hasOwn(links, network.id)) return null;
	const destinations = links[network.id];
	if (!destinations) return null;
	const value = fundingDestination(destinations, network, asset);
	if (!value) return null;
	try {
		if (!value.match(/^https:\/\/[^/\\\s]/i)) return null;
		const url = new URL(value);
		if (url.protocol !== "https:" || url.username || url.password) return null;
		return { href: url.href, hostname: url.hostname };
	} catch {
		return null;
	}
}

/** Fills the server's explorer template's `{tx}` placeholder; null unless the result is an https URL. */
export function explorerTxUrl(template: string, txId: string): string | null {
	if (!template.includes("{tx}") || !txId) return null;
	let url: URL;
	try {
		url = new URL(template.replaceAll("{tx}", encodeURIComponent(txId)));
	} catch {
		return null;
	}
	return url.protocol === "https:" ? url.href : null;
}
