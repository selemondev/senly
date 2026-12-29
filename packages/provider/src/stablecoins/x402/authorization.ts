import { ProviderUnavailableError } from "@senly/errors";

import { authorizationMatchKey } from "../../payments/match-keys";
import type { ConfiguredStablecoinNetwork } from "../adapter";
import type {
	AuthorizationPort,
	ChainFamily,
	X402InspectResult,
	X402RequirementsResult,
} from "../contract";
import type {
	StablecoinRegistryAsset,
	StablecoinX402Data,
} from "../networks/registry";
import type { SourcePool } from "../networks/source-pool";

export const X402_MAX_TIMEOUT_SECONDS = 60;

const X402_VERSION = 2;
const UINT_PATTERN = /^\d{1,78}$/;
const NONCE_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const MAX_DATE_SECONDS = 8_640_000_000_000n;

type X402Asset = StablecoinRegistryAsset & {
	readonly x402: StablecoinX402Data;
};

const isX402Asset = (asset: StablecoinRegistryAsset): asset is X402Asset =>
	asset.x402 !== undefined;

export const x402NetworkOf = (asset: Pick<StablecoinRegistryAsset, "id">) =>
	asset.id.slice(0, asset.id.indexOf("/"));

export const createX402Authorization = (input: {
	readonly family: ChainFamily;
	readonly networks: readonly ConfiguredStablecoinNetwork[];
	readonly pool: SourcePool;
}): AuthorizationPort | undefined => {
	const { family, pool } = input;
	const authorizationState = family.authorizationState?.bind(family);
	const entries = input.networks.flatMap((configured) =>
		configured.assets
			.filter(isX402Asset)
			.map((asset) => ({ configured, asset })),
	);
	if (entries.length === 0) return undefined;
	const canonical = (network: string, value: string) =>
		family.canonicalAddress(network, value);

	const requirements = ({
		network,
		assetId,
		amount,
	}: {
		network: string;
		assetId: string;
		amount: bigint;
	}): X402RequirementsResult => {
		const entry = entries.find(
			({ configured, asset }) =>
				configured.network.id === network && asset.id === assetId,
		);
		if (entry === undefined) {
			return {
				type: "refused",
				code: "PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE",
			};
		}
		const { configured, asset } = entry;
		const baseUnits = amount * 10n ** BigInt(asset.decimals - 2);
		if (amount <= 0n || baseUnits < asset.x402.min) {
			return { type: "refused", code: "INVALID_AMOUNT" };
		}
		if (baseUnits > asset.x402.max) {
			return { type: "refused", code: "PAYMENT_AMOUNT_EXCEEDS_LIMIT" };
		}
		return {
			type: "required",
			requirements: {
				scheme: "exact",
				network: x402NetworkOf(asset),
				amount: baseUnits,
				asset: asset.address,
				payTo: configured.receivingAccount,
				maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
				extra: { ...asset.x402.domain },
			},
		};
	};

	const inspect: AuthorizationPort["inspect"] = (
		payload,
		expected,
		now,
	): X402InspectResult => {
		const refuse = (
			code: Extract<X402InspectResult, { type: "refused" }>["code"],
		): X402InspectResult => ({ type: "refused", code });
		const networkEntries = entries.filter(
			({ asset }) => x402NetworkOf(asset) === expected.network,
		);
		if (networkEntries.length === 0) return refuse("X402_NETWORK_MISMATCH");
		const entry = networkEntries.find(
			({ configured, asset }) =>
				canonical(configured.network.id, expected.asset) ===
				canonical(configured.network.id, asset.address),
		);
		if (entry === undefined) return refuse("X402_ASSET_MISMATCH");
		const { configured, asset } = entry;
		const networkId = configured.network.id;
		if (payload.x402Version !== X402_VERSION) {
			return refuse("X402_VERSION_UNSUPPORTED");
		}
		if (payload.accepted.scheme !== "exact") {
			return refuse("X402_SCHEME_MISMATCH");
		}
		if (payload.accepted.network !== x402NetworkOf(asset)) {
			return refuse("X402_NETWORK_MISMATCH");
		}
		const acceptedAsset = canonical(networkId, payload.accepted.asset);
		if (
			acceptedAsset === null ||
			acceptedAsset !== canonical(networkId, asset.address)
		) {
			return refuse("X402_ASSET_MISMATCH");
		}
		const authorization = payload.payload.authorization;
		const to = canonical(networkId, authorization.to);
		if (
			to === null ||
			to !== canonical(networkId, configured.receivingAccount)
		) {
			return refuse("X402_RECIPIENT_MISMATCH");
		}
		if (
			!UINT_PATTERN.test(authorization.value) ||
			BigInt(authorization.value) !== expected.amount
		) {
			return refuse("X402_AMOUNT_MISMATCH");
		}
		const payer = canonical(networkId, authorization.from);
		if (payer === null) return refuse("X402_PAYER_INVALID");
		if (!NONCE_PATTERN.test(authorization.nonce)) {
			return refuse("X402_NONCE_INVALID");
		}
		if (
			!UINT_PATTERN.test(authorization.validAfter) ||
			!UINT_PATTERN.test(authorization.validBefore)
		) {
			return refuse("X402_WINDOW_INVALID");
		}
		const validAfter = BigInt(authorization.validAfter);
		const validBefore = BigInt(authorization.validBefore);
		if (validBefore > MAX_DATE_SECONDS) return refuse("X402_WINDOW_INVALID");
		const nowSeconds = BigInt(Math.floor(now.getTime() / 1000));
		if (validAfter > nowSeconds) return refuse("X402_NOT_YET_VALID");
		if (validBefore <= nowSeconds) return refuse("X402_EXPIRED");
		const nonce = authorization.nonce.toLowerCase();
		return {
			type: "accepted",
			payer,
			nonce,
			validAfter: new Date(Number(validAfter) * 1000),
			validBefore: new Date(Number(validBefore) * 1000),
			matchKey: authorizationMatchKey({ assetId: asset.id, payer, nonce }),
		};
	};

	const used: AuthorizationPort["used"] = async (
		{ network, assetId, payer, nonce },
		signal,
	) => {
		const entry = entries.find(
			({ configured, asset }) =>
				configured.network.id === network && asset.id === assetId,
		);
		if (entry === undefined || authorizationState === undefined) {
			throw new ProviderUnavailableError();
		}
		const result = await pool.runAcrossSources(
			network,
			(source, s) =>
				authorizationState(
					{ network, asset: assetId, authorizer: payer, nonce, source },
					s,
				),
			signal,
		);
		return result.value;
	};

	return { requirements, inspect, used };
};
