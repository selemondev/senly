import { address } from "@solana/kit";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { TransferFact } from "@/core/payments/contract";
import {
	amountMatchKey,
	referenceMatchKey,
	solanaReference,
} from "@/core/providers/stablecoins";
import { adapterConformanceCases } from "@/test-support/conformance/adapter";
import { familyConformanceCases } from "@/test-support/conformance/family";
import {
	createSolanaAdapterHarness,
	createSolanaFamilyHarness,
	type SeededSolanaFixture,
	seedSolanaValidator,
} from "@/test-support/solana/conformance";
import {
	createSolanaValidatorHarness,
	type SolanaValidatorHarness,
	solanaValidatorUnavailableReason,
} from "@/test-support/solana/validator-harness";

const unavailable = solanaValidatorUnavailableReason();
const PRO_PLAN_ENTROPY = new Uint8Array(16).fill(42);
const PRO_PLAN_REFERENCE = address(solanaReference(PRO_PLAN_ENTROPY));

describe.skipIf(unavailable !== null)(
	"Solana conformance on solana-test-validator",
	() => {
		let validator: SolanaValidatorHarness;
		let fixture: SeededSolanaFixture;

		beforeAll(async () => {
			validator = await createSolanaValidatorHarness();
			fixture = await seedSolanaValidator(validator, PRO_PLAN_REFERENCE);
		}, 180_000);

		afterAll(async () => {
			await validator?.teardown();
		}, 30_000);

		const freshPending = () =>
			validator.transfer({ to: validator.merchant, amount: 1_000_000n });

		test("passes runAdapterConformance", async () => {
			const harness = createSolanaAdapterHarness(fixture, await freshPending());
			for (const entry of adapterConformanceCases(harness)) {
				await entry.run();
			}
		}, 180_000);

		test("passes runFamilyConformance", async () => {
			const harness = createSolanaFamilyHarness(fixture, await freshPending());
			for (const entry of familyConformanceCases(harness)) {
				await entry.run();
			}
		}, 180_000);

		test("a hint lookup for a transfer not yet finalized returns pending with the transfer under trust seen", async () => {
			const { adapter } = createSolanaAdapterHarness(
				fixture,
				"",
			).createWithFaults();
			const transaction = await freshPending();
			const result = await adapter.collect!.lookup!(
				{
					network: fixture.network.id,
					transaction,
					purpose: "settle",
					prior: null,
					events: [],
					now: new Date(),
				},
				new AbortController().signal,
			);
			expect(result.status).toBe("pending");
			if (result.status !== "pending") return;
			expect(result.transfers).toHaveLength(1);
			expect(result.transfers[0]).toMatchObject({
				transaction,
				trust: "seen",
				to: fixture.recipient,
				amount: 1_000_000n,
			});
		}, 60_000);

		test("binds a short USD 10.30 transfer to the USD 10.35 attempt through the reference key", async () => {
			const { adapter } = createSolanaAdapterHarness(
				fixture,
				"",
			).createWithFaults();
			const prepared = adapter.collect!.prepare({
				reference: "pi_pro_plan",
				network: fixture.network.id,
				assetId: fixture.asset.id,
				payer: null,
				expectedAmount: 10_350_000n,
				offset: 0n,
				entropy: PRO_PLAN_ENTROPY,
			});
			expect(prepared.kind).toBe("prepared");
			if (prepared.kind !== "prepared") return;
			const referenceKey = referenceMatchKey({
				recipient: fixture.recipient,
				assetId: fixture.asset.id,
				reference: PRO_PLAN_REFERENCE,
			});
			expect(prepared.matchKeys).toContain(referenceKey);

			const after = await validator.finalizedSlot();
			const short = await validator.transfer({
				to: validator.merchant,
				amount: 10_300_000n,
				reference: PRO_PLAN_REFERENCE,
			});
			await validator.waitFinalized(short);
			const upTo = await validator.finalizedSlot();
			const scanned = await adapter.observe!.scan(
				{
					stream: fixture.network.id,
					after: { order: after, token: after.toString() },
					upTo: { order: upTo, token: upTo.toString() },
					pending: [],
					now: new Date(),
				},
				new AbortController().signal,
			);
			const fact = scanned.facts.find(
				(item): item is TransferFact =>
					item.kind === "transfer" && item.transaction === short,
			);
			expect(fact).toMatchObject({
				amount: 10_300_000n,
				trust: "final",
			});
			expect(fact?.origin?.eventIndex).toBeGreaterThan(0);
			expect(fact?.receipt).toBe(`${short}:${fact?.origin?.eventIndex}`);
			expect(fact?.matchKeys).toEqual([
				referenceKey,
				amountMatchKey({
					recipient: fixture.recipient,
					assetId: fixture.asset.id,
					amount: 10_300_000n,
				}),
			]);
		}, 120_000);

		test("makes the network unhealthy when the configured address is a token account", async () => {
			const tokenAccount = await validator.associatedAccount(
				validator.merchant,
			);
			const { adapter } = createSolanaAdapterHarness(
				{ ...fixture, recipient: tokenAccount },
				"",
			).createWithFaults();
			const result = await adapter.check!(
				{ network: fixture.network.id },
				new AbortController().signal,
			);
			expect(result).toMatchObject({
				outcome: "failed",
				code: "STABLECOIN_RECEIVING_ACCOUNT_NOT_READY",
			});
		}, 60_000);

		test("makes the network unhealthy when an active mint has no token account or a frozen one", async () => {
			const wallet = await validator.newWallet();
			const missing = await createSolanaAdapterHarness(
				{ ...fixture, recipient: wallet.address },
				"",
			).createWithFaults().adapter.check!(
				{ network: fixture.network.id },
				new AbortController().signal,
			);
			expect(missing).toMatchObject({
				outcome: "failed",
				code: "STABLECOIN_RECEIVING_ACCOUNT_NOT_READY",
			});

			await validator.fund(wallet.address, 1_000_000n);
			const freeze = await validator.freeze(wallet.address);
			await validator.waitFinalized(freeze);
			const frozen = await createSolanaAdapterHarness(
				{ ...fixture, recipient: wallet.address },
				"",
			).createWithFaults().adapter.check!(
				{ network: fixture.network.id },
				new AbortController().signal,
			);
			expect(frozen).toMatchObject({
				outcome: "failed",
				code: "STABLECOIN_RECEIVING_ADDRESS_BLOCKED",
			});
		}, 120_000);

		test("gives inconclusive, not STABLECOIN_CHAIN_MISMATCH, when the source hangs during check", async () => {
			const { adapter, setFault } = createSolanaAdapterHarness(
				fixture,
				"",
			).createWithFaults();
			setFault("hang");
			const result = await adapter.check!(
				{ network: fixture.network.id },
				AbortSignal.timeout(200),
			);
			expect(result.outcome).toBe("inconclusive");
			expect(result.code).not.toBe("STABLECOIN_CHAIN_MISMATCH");
		}, 30_000);
	},
);
