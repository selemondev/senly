import { createHttpCheckoutTransport } from "@senly/billing-core";
import { solana } from "@senly/provider/solana";
import {
	amountMatchKey,
	referenceMatchKey,
	SOLANA_LOCAL_NETWORK_ID,
	solanaReference,
} from "@senly/provider/stablecoins";
import { CollectionMethod, Currency } from "@senly/shared";
import { address } from "@solana/kit";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type { TransferFact } from "@/core/payments/contract";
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
import {
	BASE_URL,
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = solanaValidatorUnavailableReason();
const PRO_PLAN_ENTROPY = new Uint8Array(16).fill(42);
const PRO_PLAN_REFERENCE = address(solanaReference(PRO_PLAN_ENTROPY));

const openInvoice = async (app: TestClockApp, channel: "manual" | "wallet") => {
	const create = async (
		path: string,
		body: Record<string, string | number>,
	) => {
		const result = await app.request<{ id: string }>("POST", path, body);
		expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
		return result.json.id;
	};
	const customer = await create("/customers", {
		email: `solana.${channel}@example.com`,
		first_name: "Sam",
		last_name: "Lee",
	});
	const invoice = await create("/invoices", {
		customer_id: customer,
		currency: Currency.USD,
		collection_method: CollectionMethod.SEND_INVOICE,
		days_until_due: 7,
	});
	await create("/invoice_line_items", {
		invoice_id: invoice,
		description: "Pro plan",
		unit_amount: 1035,
		currency: Currency.USD,
	});
	await create(`/invoices/${invoice}/finalize`, {});
	const { rows } = await app.database.pool.query<{ payment_token: string }>(
		"select payment_token from invoices where id = $1",
		[stripPrefix(invoice)],
	);
	const transport = createHttpCheckoutTransport({
		apiURL: `${BASE_URL}/api/billing`,
		token: rows[0]!.payment_token,
		kind: "pay",
		fetch: (url, init) => app.senly.handler(new Request(url, init)),
	});
	const signal = new AbortController().signal;
	const { nextAction } = await transport.pay(
		{
			selection: {
				type: "stablecoin",
				network: SOLANA_LOCAL_NETWORK_ID,
				asset: "USDC",
				channel,
			},
			idempotencyKey: crypto.randomUUID(),
		},
		signal,
	);
	if (nextAction.type !== "send_transfer")
		throw new Error("expected a transfer");
	const attempt = nextAction.attempt;
	const reference = new URL(attempt.paymentUri!).searchParams.get("reference");
	return {
		invoice,
		amount: BigInt(attempt.amount),
		reference: address(reference!),
		current: () => transport.attempt(signal),
	};
};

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

		describe.skipIf(testClockUnavailable() !== null)(
			"Solana invoice payments",
			() => {
				test("settles equal USD invoices independently by amount and by reference after a short transfer", async () => {
					const app = await createTestClockApp({
						providers: { solana: solana() },
						env: {
							SENLY_SOLANA_LOCAL_ADDRESS: validator.merchant,
							SENLY_SOLANA_LOCAL_RPC_URLS: validator.rpcUrl,
						},
					});
					try {
						await app.waitFor(
							async () =>
								(
									await app.database.pool.query(
										"select status from provider_network_health where provider = 'SOLANA' and network = $1",
										[SOLANA_LOCAL_NETWORK_ID],
									)
								).rows[0]?.status,
							(status) => status === "healthy",
							60_000,
						);
						const [manual, wallet] = await Promise.all([
							openInvoice(app, "manual"),
							openInvoice(app, "wallet"),
						]);
						expect(manual.amount / 10_000n).toBe(1035n);
						expect(wallet.amount / 10_000n).toBe(1035n);
						expect(wallet.amount).not.toBe(manual.amount);
						expect(wallet.reference).not.toBe(manual.reference);
						const to = validator.merchant;
						await validator.transfer({ to, amount: manual.amount });
						await validator.transfer({
							to,
							amount: 10_300_000n,
							reference: wallet.reference,
						});
						const partial = await vi.waitFor(
							async () => {
								const view = await wallet.current();
								if (
									view?.type !== "stablecoin" ||
									view.stage !== "partially_paid"
								)
									throw new Error("waiting for the top-up amount");
								return view;
							},
							{ timeout: 90_000, interval: 2_000 },
						);
						const uri = new URL(partial.paymentUri!);
						expect(uri.searchParams.get("reference")).toBe(wallet.reference);
						expect(uri.searchParams.get("spl-token")).toBe(validator.mint);
						expect(BigInt(partial.remaining) / 10_000n).toBe(5n);
						expect(uri.searchParams.get("amount")).toBe(
							`0.${partial.remaining.padStart(6, "0")}`,
						);
						await validator.transfer({
							to,
							amount: 50_000n,
							reference: wallet.reference,
						});
						for (const payment of [manual, wallet]) {
							const paid = await app.waitFor(
								async () =>
									(await app.request("GET", `/invoices/${payment.invoice}`))
										.json,
								(invoice) => invoice.status === "PAID",
								90_000,
							);
							expect(paid).toMatchObject({
								amount_paid: 1035,
								amount_remaining: 0,
							});
							expect(await payment.current()).toMatchObject({
								stage: "succeeded",
								remaining: "0",
							});
						}
						expect(await app.ledgerBalanced()).toBe(true);
					} finally {
						await app.teardown();
					}
				}, 300_000);
			},
		);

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
