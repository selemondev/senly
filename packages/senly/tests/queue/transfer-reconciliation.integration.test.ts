import { createProviderRegistry } from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
import { describe, expect, test, vi } from "vitest";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { reconciliationId } from "@/core/payments/inbound/configured";
import { createPaymentRegistry } from "@/core/payments/provider-registry";
import { inspectConfigured } from "@/core/providers/configured";
import {
	registerScheduledJobs,
	removeScheduledJobs,
} from "@/core/queue/scheduler";
import { reconcileTransfers } from "@/core/queue/workers/transfer-reconciliation";
import {
	openPaybill,
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

test.skipIf(paybillUnavailable !== null)(
	"the scheduled BullMQ worker recovers a missed receipt on startup without a callback",
	async () => {
		const missed = paybill("QKSTART001", "NOACCOUNT");
		const app = await openPaybill(missed);
		try {
			await vi.waitFor(
				async () => {
					expect(
						await app.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
							"mobile",
							"mpesa",
							missed.TransID,
						),
					).toMatchObject({
						amount: 10000,
						currency: "KES",
						status: "NEEDS_REVIEW",
					});
				},
				{ timeout: 20000, interval: 100 },
			);
			expect(await app.counts()).toMatchObject({
				receipts: 1,
				paid: 0,
				credits: 0,
			});
		} finally {
			await app.close();
		}
	},
	60000,
);

describe.skipIf(paybillUnavailable !== null)(
	"reconciliation of missing payment notifications",
	() => {
		const fixture = usePaybill();
		const worker = () => {
			const { context } = fixture();
			const source =
				context.paymentRegistry.configured!.observations
					.reconciliationSources[0]!;
			const id = reconciliationId(source);
			const key = {
				provider: source.registration,
				network: source.network,
				account: source.account,
				stream: id,
			};
			return {
				scan: (signal = new AbortController().signal) =>
					reconcileTransfers(context, id, signal),
				position: () => context.internalAdapter.findProviderWatchCursor(key),
			};
		};

		test("recovers two missing notifications, including partials, without another provider lookup per receipt", async () => {
			const { ledger, invoice, counts, pull, kit, post } = fixture();
			const { number } = await invoice();
			const first = paybill("QKTEST0001", number, "40");
			const second = paybill("QKTEST0002", number, "60");
			ledger.set(first.TransID, first);
			ledger.set(second.TransID, second);
			const { scan, position } = worker();
			expect(await scan()).toMatchObject({ credited: 2, scanned: 2 });
			expect(await position()).toMatchObject({ status: "ACTIVE" });
			expect(pull.requests.filter((p) => p.OffSetValue !== "0")).toHaveLength(
				1,
			);
			expect(await counts()).toMatchObject({
				receipts: 2,
				credits: 2,
				paid: 1,
				intents: 2,
			});
			await post(first);
			await post(second);
			await kit.pool.query(
				"update provider_watch_cursors set position_order=position_order-10000",
			);
			expect(await scan()).toMatchObject({ credited: 0, scanned: 2 });
			expect(await counts()).toMatchObject({
				receipts: 2,
				credits: 2,
				paid: 1,
				intents: 2,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("a callback and concurrent sweeps use one credit", async () => {
			const { ledger, invoice, receive, counts } = fixture();
			const { number } = await invoice();
			const body = paybill("QKTEST0003", number);
			ledger.set(body.TransID, body);
			const { verify } = await receive(body);
			const { scan } = worker();
			await Promise.all([scan(), scan(), verify()]);
			expect(await counts()).toMatchObject({
				receipts: 1,
				credits: 1,
				paid: 1,
				intents: 1,
			});
		});

		test.each([
			["DARAJA", "600000", "KES"],
			["DARAJA", "default", ""],
			["previous", "600000", "KES"],
		])(
			"a receipt owned by %s on %s survives a registration change",
			async (provider, account, asset) => {
				const { ledger, invoice, settle, post, kit, counts } = fixture();
				const { reference } = await invoice();
				const body = paybill("QKHISTORY1", reference, "40");
				const original = await settle({ ...body, TransID: "QKOLDID001" });
				ledger.clear();
				ledger.set(body.TransID, body);
				expect(original?.status).toBe("SETTLED");
				await kit.pool.query(
					"update payment_receipts set provider=$1, account=$2, asset_id=$3, provider_transaction_id=$4, raw='{}'",
					[provider, account, asset, body.TransID],
				);

				await post(body);
				expect((await counts()).receipts).toBe(1);
				const newer = paybill("QKHISTORY2", reference, "60");
				ledger.set(newer.TransID, newer);
				expect(await worker().scan()).toMatchObject({
					scanned: 2,
					credited: 1,
				});
				expect(await counts()).toMatchObject({
					receipts: 2,
					credits: 2,
					intents: 2,
				});
				expect(
					await kit.internalAdapter.findPaymentReceiptById(original!.id),
				).toMatchObject({
					provider,
					account,
					amount: 4000,
					currency: "KES",
					payment_intent_id: original!.payment_intent_id,
				});
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			},
		);

		test("a different receiving account may reuse the receipt number", async () => {
			const { ledger, invoice, settle, kit, counts } = fixture();
			const { reference } = await invoice();
			const body = paybill("QKACCOUNT1", reference, "40");
			await settle({ ...body, TransID: "QKOLDID002" });
			ledger.clear();
			await kit.pool.query(
				"update payment_receipts set provider='previous', account='700000', provider_transaction_id=$1, raw='{}'",
				[body.TransID],
			);
			ledger.set(body.TransID, body);
			expect(await worker().scan()).toMatchObject({ scanned: 1, credited: 1 });
			expect(await counts()).toMatchObject({
				receipts: 2,
				credits: 2,
				intents: 2,
			});
		});

		test("an already queued confirmation cannot credit a receipt posted under an earlier name", async () => {
			const { ledger, invoice, settle, receive, kit, counts } = fixture();
			const { reference } = await invoice();
			const body = paybill("QKQUEUED01", reference, "40");
			await settle({ ...body, TransID: "QKOLDID003" });
			const { row, verify } = await receive(body);
			await kit.pool.query(
				"update payment_receipts set provider='previous', provider_transaction_id=$1, raw='{}' where provider_transaction_id='QKOLDID003'",
				[body.TransID],
			);
			ledger.set(body.TransID, body);
			await verify();
			expect(await counts()).toMatchObject({ credits: 1, intents: 1 });
			expect(
				await kit.internalAdapter.findPaymentReceiptById(row.id),
			).toMatchObject({
				status: "NEEDS_REVIEW",
				payment_intent_id: null,
			});
		});

		test("two workers racing across a registration rename post one partial credit", async () => {
			const { ledger, invoice, counts, context, kit } = fixture();
			const { number } = await invoice();
			const body = paybill("QKRENAME01", number, "40");
			ledger.set(body.TransID, body);
			const providers = { previous: daraja() };
			const options = { ...context.options, providers };
			const { input, report, baseURL } = inspectConfigured(options);
			const registry = await createProviderRegistry({ ...input, baseURL });
			try {
				const paymentRegistry = createPaymentRegistry(
					{ registry, report },
					providers,
				);
				const internalAdapter = createInternalAdapter(context.adapter, {
					instanceSecret: context.secret,
					apiVersion: context.version,
					runningPaymentMode: () => input.mode,
					runningNetworkAccount: (key, network) =>
						paymentRegistry.networkAccount(key, network),
					amountRulesForProvider: (key, currency) =>
						paymentRegistry.router().amountRulesForProvider(key, currency),
					paymentRegistry: () => paymentRegistry,
					paymentErrorRegistry: () => paymentRegistry,
				});
				const previous = {
					...context,
					options,
					internalAdapter,
					paymentRegistry,
				};
				const source = registry.observations.reconciliationSources[0]!;
				const results = await Promise.all([
					worker().scan(),
					reconcileTransfers(
						previous,
						reconciliationId(source),
						new AbortController().signal,
					),
				]);
				for (const result of results)
					expect(result).toMatchObject({ status: "advanced", scanned: 1 });
				expect(await counts()).toMatchObject({
					receipts: 1,
					credits: 1,
					intents: 1,
					paid: 0,
				});
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			} finally {
				await registry.shutdown();
			}
		});

		test("a later page failure leaves the last complete window for retry", async () => {
			const { ledger, invoice, counts, pull } = fixture();
			const { number } = await invoice();
			const body = paybill("QKTEST0004", number);
			ledger.set(body.TransID, body);
			pull.respond = (offset) =>
				offset
					? Response.json({
							ResponseCode: "5001",
							ResponseMessage: "Unavailable",
						})
					: undefined;
			const { scan, position } = worker();
			await expect(scan()).rejects.toThrow();
			const failed = await position();
			expect(failed?.status).toBe("FAILING");
			expect((await counts()).receipts).toBe(0);
			pull.respond = undefined;
			await scan();
			const recovered = await position();
			expect(recovered?.status).toBe("ACTIVE");
			expect(recovered!.position.order).toBeGreaterThan(failed!.position.order);
			expect(await counts()).toMatchObject({
				receipts: 1,
				credits: 1,
				paid: 1,
			});
		});

		test("unknown references retain provider proof for manual assignment without another lookup", async () => {
			const { ledger, invoice, counts, pull, receive, credit } = fixture();
			const { customerId } = await invoice();
			const body = paybill("QKTEST0005", "UNKNOWN");
			const { row } = await receive(body);
			ledger.set(body.TransID, body);
			await worker().scan();
			expect((await counts()).credits).toBe(0);
			const calls = pull.requests.length;
			expect((await credit(row.id, customerId)).status).toBe(200);
			expect(pull.requests).toHaveLength(calls);
			expect((await counts()).credits).toBe(1);
		});

		test("a failed credit does not starve another invoice in the same window", async () => {
			const { ledger, invoice, counts, context } = fixture();
			const { number } = await invoice();
			const other = await invoice("INV-000002");
			for (const body of [
				paybill("QKTEST0006", number),
				paybill("QKTEST0007", other.number),
			])
				ledger.set(body.TransID, body);
			const { scan, position } = worker();
			const read = vi
				.spyOn(context.internalAdapter, "findInvoiceByNumber")
				.mockRejectedValueOnce(new Error("temporary invoice failure"));
			try {
				await expect(scan()).rejects.toThrow("temporary invoice failure");
				expect((await position())?.status).toBe("FAILING");
				expect(await counts()).toMatchObject({
					receipts: 2,
					credits: 1,
					paid: 1,
				});
				await scan();
				expect(await counts()).toMatchObject({
					receipts: 2,
					credits: 2,
					paid: 2,
				});
			} finally {
				read.mockRestore();
			}
		});

		test("fractional payments are retained at their exact amount without blocking payable transfers", async () => {
			const { ledger, invoice, counts, context } = fixture();
			const { reference, number } = await invoice();
			for (const body of [
				paybill("QKTEST0008", reference, "12.50"),
				paybill("QKTEST0009", number),
			])
				ledger.set(body.TransID, body);
			await worker().scan();
			expect(await counts()).toMatchObject({
				receipts: 2,
				credits: 1,
				paid: 1,
			});
			expect(
				await context.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"mobile",
					"mpesa",
					"QKTEST0008",
				),
			).toMatchObject({
				status: "NEEDS_REVIEW",
				amount: 1250,
				currency: "KES",
				payment_intent_id: null,
			});
		});

		test("a conflicting callback reference cannot direct the credit to either invoice", async () => {
			const { ledger, invoice, counts, receive, context } = fixture();
			const { number } = await invoice();
			const other = await invoice("INV-000002");
			const body = paybill("QKTEST0010", number);
			const { row } = await receive({ ...body, BillRefNumber: other.number });
			ledger.set(body.TransID, body);
			await worker().scan();
			expect((await counts()).credits).toBe(0);
			expect(
				await context.internalAdapter.findPaymentReceiptById(row.id),
			).toMatchObject({
				status: "NEEDS_REVIEW",
				review_reason: "conflicting_confirmations",
			});
		});
		test("retries the oldest failed window without losing newer payments", async () => {
			const { ledger, invoice, counts, pull } = fixture();
			const { number } = await invoice();
			const body = paybill("QKTEST0011", number);
			ledger.set(body.TransID, body);
			const { scan, position } = worker();
			pull.respond = () =>
				pull.requests.length === 1
					? Response.json({
							ResponseCode: "5001",
							ResponseMessage: "Unavailable",
						})
					: undefined;
			await expect(scan()).rejects.toThrow();
			const failed = await position();
			expect(failed?.status).toBe("FAILING");
			expect(await counts()).toMatchObject({ credits: 1, paid: 1 });
			await scan();
			expect((await position())?.status).toBe("ACTIVE");
			expect(await counts()).toMatchObject({ credits: 1, paid: 1 });
		});
		test("stale accounts, shutdown and paused cursors perform no scans", async () => {
			const { context, kit, pull } = fixture();
			expect(
				await reconcileTransfers(
					context,
					"stale",
					new AbortController().signal,
				),
			).toEqual({ status: "inactive" });
			const { scan } = worker();
			await expect(scan(AbortSignal.abort())).rejects.toThrow();
			expect(pull.requests).toHaveLength(0);
			await scan();
			await kit.pool.query("update provider_watch_cursors set status='PAUSED'");
			const before = pull.requests.length;
			expect(await scan()).toEqual({ status: "paused" });
			expect(pull.requests).toHaveLength(before);
		});
		test("installs one recurring scan per enabled account on restart and removes it on shutdown", async () => {
			const { context } = fixture();
			const queues = context.internalQueues!;
			const registry = context.paymentRegistry;
			const jobs = async () =>
				(await queues.payment.getJobSchedulers()).filter(
					(s) => s.name === "reconcile-transfers",
				);
			try {
				await registerScheduledJobs(queues);
				expect(await jobs()).toHaveLength(0);
				await registerScheduledJobs(queues, registry);
				await registerScheduledJobs(queues, registry);
				expect(await jobs()).toMatchObject([{ every: 600000 }]);
				await registerScheduledJobs(queues);
				expect(await jobs()).toHaveLength(0);
				await registerScheduledJobs(queues, registry);
			} finally {
				await removeScheduledJobs(queues, registry);
			}
			expect(await jobs()).toHaveLength(0);
		});
	},
);
