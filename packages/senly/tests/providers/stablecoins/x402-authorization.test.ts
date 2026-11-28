import { maxUint256 } from "viem";
import { describe, expect, it } from "vitest";

import type {
	PaymentProviderAdapter,
	X402ExactPayload,
	X402Requirements,
} from "@/core/payments/contract";
import {
	ProviderRegistrationError,
	ProviderRegistry,
} from "@/core/payments/provider-registry";
import {
	authorizationMatchKey,
	matchKeysForAttempt,
	matchKeysForTransfer,
} from "@/core/providers/stablecoins";
import { createEvmAdapter } from "@/core/providers/stablecoins/evm";
import type {
	ViemModule,
	ViemPublicClient,
} from "@/core/providers/stablecoins/evm/viem-types";
import { findEvmNetworkById } from "@/core/providers/stablecoins/registry";
import { partialFake } from "@/test-support/partial-fake";

const RECEIVING = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
const PAYER = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
const NONCE = `0x${"ab".repeat(32)}`;
const NOW = new Date("2026-11-28T12:00:00.000Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

const base = () => {
	const network = findEvmNetworkById("base");
	if (network === undefined) throw new Error("base is missing");
	const usdc = network.assets.find((asset) => asset.symbol === "USDC");
	if (usdc === undefined) throw new Error("base USDC is missing");
	return { network, usdc };
};

const setup = () => {
	const { network, usdc } = base();
	const calls: string[] = [];
	const record = (name: string) => async (): Promise<never> => {
		calls.push(name);
		throw new Error(`${name} must not be called`);
	};
	const client = partialFake<ViemPublicClient>({
		getChainId: record("getChainId"),
		getBlock: record("getBlock"),
		getLogs: record("getLogs"),
		getTransactionReceipt: record("getTransactionReceipt"),
		getCode: record("getCode"),
		call: record("call"),
	});
	const viem: ViemModule = {
		createPublicClient: () => client,
		http: () => ({}),
		parseAbiItem: () => ({ type: "event", name: "Transfer" }),
		decodeEventLog: () => ({ eventName: "Transfer", args: {} }),
	};
	const adapter = createEvmAdapter({
		viem,
		networks: [
			{
				network,
				receivingAccount: RECEIVING,
				rpcUrls: ["https://rpc.internal"],
				assets: [usdc],
			},
		],
	});
	const authorization = adapter.authorization;
	if (authorization === undefined) throw new Error("no authorization port");
	return { adapter, authorization, calls, usdc };
};

const required = (
	authorization: NonNullable<PaymentProviderAdapter["authorization"]>,
	amount: bigint,
): X402Requirements => {
	const result = authorization.requirements({
		network: "base",
		assetId: base().usdc.id,
		amount,
	});
	if (result.kind !== "required") throw new Error(result.code);
	return result.requirements;
};

const payloadFor = (
	expected: X402Requirements,
	overrides: {
		readonly accepted?: Partial<X402ExactPayload["accepted"]>;
		readonly authorization?: Partial<
			X402ExactPayload["payload"]["authorization"]
		>;
	} = {},
): X402ExactPayload => ({
	x402Version: 2,
	accepted: {
		scheme: "exact",
		network: expected.network,
		asset: expected.asset,
		...overrides.accepted,
	},
	payload: {
		signature: `0x${"11".repeat(65)}`,
		authorization: {
			from: PAYER,
			to: expected.payTo,
			value: expected.amount.toString(),
			validAfter: String(NOW_SECONDS - 10),
			validBefore: String(NOW_SECONDS + 60),
			nonce: NONCE,
			...overrides.authorization,
		},
	},
});

describe("EVM authorization port", () => {
	it("requires cents times 10^4 base units on the pinned Base USDC domain", () => {
		const { authorization, usdc } = setup();
		expect(required(authorization, 5n)).toEqual({
			scheme: "exact",
			network: "eip155:8453",
			amount: 50_000n,
			asset: usdc.address,
			payTo: RECEIVING,
			maxTimeoutSeconds: 60,
			extra: { name: "USD Coin", version: "2" },
		});
		expect(
			authorization.requirements({
				network: "base",
				assetId: usdc.id,
				amount: 0n,
			}),
		).toEqual({ kind: "refused", code: "INVALID_AMOUNT" });
		expect(
			authorization.requirements({
				network: "base",
				assetId: usdc.id,
				amount: 100_001n,
			}),
		).toEqual({ kind: "refused", code: "PAYMENT_AMOUNT_EXCEEDS_LIMIT" });
	});

	it("accepts an exact payload and returns the ref:auth match key", () => {
		const { authorization, usdc } = setup();
		const expected = required(authorization, 5n);
		expect(authorization.inspect(payloadFor(expected), expected, NOW)).toEqual({
			kind: "accepted",
			payer: PAYER,
			nonce: NONCE,
			validAfter: new Date((NOW_SECONDS - 10) * 1000),
			validBefore: new Date((NOW_SECONDS + 60) * 1000),
			matchKey: `ref:auth:${usdc.id}:${PAYER}:${NONCE}`,
		});
	});

	it("refuses a value one base unit below the requirement", () => {
		const { authorization } = setup();
		const expected = required(authorization, 5n);
		expect(
			authorization.inspect(
				payloadFor(expected, { authorization: { value: "49999" } }),
				expected,
				NOW,
			),
		).toEqual({ kind: "refused", code: "X402_AMOUNT_MISMATCH" });
	});

	it("refuses another chain id or contract without reading any payload address", () => {
		const { authorization, calls } = setup();
		const expected = required(authorization, 5n);
		const otherContract = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
		expect(
			authorization.inspect(
				payloadFor(expected, { accepted: { network: "eip155:84532" } }),
				expected,
				NOW,
			),
		).toEqual({ kind: "refused", code: "X402_NETWORK_MISMATCH" });
		expect(
			authorization.inspect(
				payloadFor(expected, { accepted: { asset: otherContract } }),
				expected,
				NOW,
			),
		).toEqual({ kind: "refused", code: "X402_ASSET_MISMATCH" });
		expect(
			authorization.inspect(
				payloadFor(expected),
				{ ...expected, network: "eip155:1" },
				NOW,
			),
		).toEqual({ kind: "refused", code: "X402_NETWORK_MISMATCH" });
		expect(
			authorization.inspect(
				payloadFor(expected),
				{ ...expected, asset: otherContract },
				NOW,
			),
		).toEqual({ kind: "refused", code: "X402_ASSET_MISMATCH" });
		expect(calls).toEqual([]);
	});

	it("refuses another recipient, a bad nonce and an authorization outside its window", () => {
		const { authorization } = setup();
		const expected = required(authorization, 5n);
		const inspect = (
			overrides: Partial<X402ExactPayload["payload"]["authorization"]>,
		) =>
			authorization.inspect(
				payloadFor(expected, { authorization: overrides }),
				expected,
				NOW,
			);
		expect(inspect({ to: PAYER })).toEqual({
			kind: "refused",
			code: "X402_RECIPIENT_MISMATCH",
		});
		expect(inspect({ nonce: "0x01" })).toEqual({
			kind: "refused",
			code: "X402_NONCE_INVALID",
		});
		expect(inspect({ validAfter: String(NOW_SECONDS + 1) })).toEqual({
			kind: "refused",
			code: "X402_NOT_YET_VALID",
		});
		expect(inspect({ validBefore: String(NOW_SECONDS) })).toEqual({
			kind: "refused",
			code: "X402_EXPIRED",
		});
		expect(inspect({ validBefore: "-1" })).toEqual({
			kind: "refused",
			code: "X402_WINDOW_INVALID",
		});
		expect(inspect({ validBefore: maxUint256.toString() })).toEqual({
			kind: "refused",
			code: "X402_WINDOW_INVALID",
		});
	});
});

describe("X402 registration", () => {
	it("registers the EVM adapter, which offers the authorization port", () => {
		const { adapter } = setup();
		expect(() => new ProviderRegistry().register(adapter)).not.toThrow();
	});

	it("fails to register an adapter that offers X402 without an authorization port", () => {
		const { adapter } = setup();
		const { authorization: _authorization, ...withoutPort } = adapter;
		const register = () =>
			new ProviderRegistry().register({
				...withoutPort,
				id: "evm-without-authorization",
			});
		expect(register).toThrow(ProviderRegistrationError);
		expect(register).toThrow(/offers the X402 flow/);
	});
});

describe("x402 and Checkout match keys", () => {
	it("never match each other on the same receiving address", () => {
		const { usdc } = setup();
		const x402Key = authorizationMatchKey({
			assetId: usdc.id,
			payer: PAYER,
			nonce: NONCE,
		});
		const x402Transfer = matchKeysForTransfer({
			assetId: usdc.id,
			recipient: RECEIVING,
			amount: 50_000n,
			references: [],
			payer: PAYER,
			authorizationNonce: NONCE,
		});
		expect(x402Transfer).toEqual([x402Key]);

		const checkoutAttempt = matchKeysForAttempt({
			assetId: usdc.id,
			recipient: RECEIVING,
			amount: 50_000n,
			reference: null,
		});
		const checkoutTransfer = matchKeysForTransfer({
			assetId: usdc.id,
			recipient: RECEIVING,
			amount: 50_000n,
			references: [],
			payer: PAYER,
		});
		expect(x402Transfer.some((key) => checkoutAttempt.includes(key))).toBe(
			false,
		);
		expect(checkoutTransfer).not.toContain(x402Key);
	});
});
