import { randomBytes } from "node:crypto";

import {
	createEvmAdapter,
	EVM_NETWORKS,
	EVM_PROVIDER_ID,
	type ViemModule,
} from "@senly/provider/stablecoins";
import { STABLECOIN_CATALOG } from "@senly/provider/stablecoins/catalog";
import { Currency } from "@senly/shared";
import { encodeFunctionData, parseAbi, parseSignature, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type {
	AuthorizationPort,
	PaymentProviderAdapter,
	TransferFact,
	X402Requirements,
} from "@/core/payments/contract";
import { matchReceipt } from "@/core/payments/match-receipt";
import { loadCatalogPeer } from "@/core/providers/catalog";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	PaymentAttemptMatchKeyRecord,
	PaymentAttemptRecord,
} from "@/core/types/context";
import {
	ANVIL_DEFAULT_RECIPIENT,
	ANVIL_DEFAULT_SENDER,
	anvilUnavailableReason,
	createAnvilHarness,
	type AnvilHarness,
} from "@/test-support/evm/anvil-harness";
import { EIP3009_TOKEN_RUNTIME_BYTECODE } from "@/test-support/evm/eip3009-token";
import { partialFake } from "@/test-support/partial-fake";

const PAYER_KEY: Hex =
	"0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";

const TOKEN_ABI = parseAbi([
	"function mint(address to, uint256 value)",
	"function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

const unavailable = anvilUnavailableReason();

describe.skipIf(unavailable !== null)(
	"EIP-3009 authorization on real Anvil",
	() => {
		const base = EVM_NETWORKS.find((network) => network.id === "base")!;
		const usdc = base.assets.find((asset) => asset.symbol === "USDC")!;
		const payer = privateKeyToAccount(PAYER_KEY);
		const receiving = ANVIL_DEFAULT_RECIPIENT.toLowerCase();
		let anvil: AnvilHarness;
		let adapter: PaymentProviderAdapter;
		let authorization: AuthorizationPort;

		const send = async (data: Hex): Promise<string> =>
			(
				await anvil.rpc<string>("eth_sendTransaction", [
					{
						from: ANVIL_DEFAULT_SENDER,
						to: usdc.address,
						data,
						gas: "0x100000",
					},
				])
			).toLowerCase();

		beforeAll(async () => {
			anvil = await createAnvilHarness({ chainId: base.chainId });
			await anvil.rpc("anvil_setCode", [
				usdc.address,
				EIP3009_TOKEN_RUNTIME_BYTECODE,
			]);
			await send(
				encodeFunctionData({
					abi: TOKEN_ABI,
					functionName: "mint",
					args: [payer.address, 1_000_000n],
				}),
			);
			await anvil.mine(3);
			// SAFETY: loadCatalogPeer("evm") returns the installed viem module matching ViemModule.
			const viem = (await loadCatalogPeer(
				"evm",
				STABLECOIN_CATALOG,
			)) as ViemModule;
			adapter = createEvmAdapter({
				viem,
				networks: [
					{
						network: base,
						receivingAccount: receiving,
						rpcUrls: [anvil.rpcUrl],
						assets: [usdc],
					},
				],
			});
			authorization = adapter.authorization!;
		}, 120_000);

		afterAll(async () => {
			await anvil?.teardown();
		}, 30_000);

		test("stores one transferWithAuthorization receipt bound to its attempt by the ref:auth key", async () => {
			const signal = AbortSignal.timeout(60_000);
			const required = authorization.requirements({
				network: base.id,
				assetId: usdc.id,
				amount: 5n,
			});
			if (required.type !== "required") throw new Error(required.code);
			const expected: X402Requirements = required.requirements;
			const nonce: Hex = `0x${randomBytes(32).toString("hex")}`;
			const message = {
				from: payer.address,
				to: ANVIL_DEFAULT_RECIPIENT,
				value: expected.amount,
				validAfter: 0n,
				validBefore: BigInt(Math.floor(Date.now() / 1000) + 3_600),
				nonce,
			} as const;
			const signature = await payer.signTypedData({
				domain: {
					name: expected.extra.name,
					version: expected.extra.version,
					chainId: base.chainId,
					verifyingContract: `0x${usdc.address.slice(2)}`,
				},
				types: {
					TransferWithAuthorization: [
						{ name: "from", type: "address" },
						{ name: "to", type: "address" },
						{ name: "value", type: "uint256" },
						{ name: "validAfter", type: "uint256" },
						{ name: "validBefore", type: "uint256" },
						{ name: "nonce", type: "bytes32" },
					],
				},
				primaryType: "TransferWithAuthorization",
				message,
			});
			const inspected = authorization.inspect(
				{
					x402Version: 2,
					accepted: {
						scheme: "exact",
						network: expected.network,
						asset: expected.asset,
					},
					payload: {
						signature,
						authorization: {
							from: message.from,
							to: message.to,
							value: message.value.toString(),
							validAfter: message.validAfter.toString(),
							validBefore: message.validBefore.toString(),
							nonce,
						},
					},
				},
				expected,
				new Date(),
			);
			if (inspected.type !== "accepted") throw new Error(inspected.code);
			const stateInput = {
				network: base.id,
				assetId: usdc.id,
				payer: inspected.payer,
				nonce: inspected.nonce,
			};
			expect(await authorization.used(stateInput, signal)).toBe(false);

			const after = await anvil.blockNumber("finalized");
			const { v, r, s } = parseSignature(signature);
			const transaction = await send(
				encodeFunctionData({
					abi: TOKEN_ABI,
					functionName: "transferWithAuthorization",
					args: [
						message.from,
						message.to,
						message.value,
						message.validAfter,
						message.validBefore,
						nonce,
						Number(v),
						r,
						s,
					],
				}),
			);
			await anvil.mine(3);
			const upTo = await anvil.blockNumber("finalized");
			expect(await authorization.used(stateInput, signal)).toBe(true);

			const scanned = await adapter.observe!.scan(
				{
					stream: base.id,
					after: { order: after, token: after.toString() },
					upTo: { order: upTo, token: upTo.toString() },
					pending: [],
					now: new Date(),
				},
				signal,
			);
			const facts = scanned.facts.filter(
				(fact): fact is TransferFact =>
					fact.type === "transfer" && fact.transaction === transaction,
			);
			expect(facts).toHaveLength(1);
			const [fact] = facts;
			expect(fact).toMatchObject({
				type: "transfer",
				transaction,
				origin: { source: 0, sources: 1, eventIndex: 1 },
				from: inspected.payer,
				to: receiving,
				amount: 50_000n,
				matchKeys: [inspected.matchKey],
			});
			expect(fact!.origin?.blockId).toMatch(/^0x[0-9a-f]{64}$/);

			const looked = await adapter.collect!.lookup(
				{
					network: base.id,
					transaction,
					purpose: "settle",
					prior: { source: 0, blockId: fact!.origin!.blockId },
					events: [],
					now: new Date(),
				},
				signal,
			);
			expect(looked).toMatchObject({
				status: "final",
				transfers: [
					{
						transaction,
						origin: fact!.origin,
						matchKeys: [inspected.matchKey],
					},
				],
			});

			const attempt = partialFake<PaymentAttemptRecord>({
				id: "attempt_x402",
				payment_intent_id: "pi_x402",
				provider: EVM_PROVIDER_ID,
				network: base.id,
				currency: Currency.USD,
			});
			const held = partialFake<PaymentAttemptMatchKeyRecord>({
				attempt_id: attempt.id,
				match_key: inspected.matchKey,
			});
			const matched = await matchReceipt(
				{
					findPaymentAttempt: async (id) =>
						id === attempt.id ? attempt : null,
					findPaymentAttemptByProviderReference: async () => null,
					findHeldPaymentAttemptMatchKey: async (_provider, _network, key) =>
						key === inspected.matchKey ? held : null,
					findPaymentIntentById: async (id) =>
						id === attempt.payment_intent_id
							? partialFake<PaymentIntentResponse>({
									id,
									currency: Currency.USD,
									invoice_id: null,
								})
							: null,
					findInvoiceById: async () => null,
					findInvoiceByNumber: async () => null,
					findCustomerById: async () => null,
					findCustomerByAccountReference: async () => null,
				},
				{
					provider: EVM_PROVIDER_ID,
					network: base.id,
					currency: Currency.USD,
					matchKeys: fact!.matchKeys,
				},
			);
			expect(matched).toMatchObject({
				matched: true,
				step: "attempt_match_key",
				attempt: { id: attempt.id },
			});
		}, 120_000);
	},
);
