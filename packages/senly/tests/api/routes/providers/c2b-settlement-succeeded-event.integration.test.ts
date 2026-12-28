import { setDefaultTimeout } from "bun:test";

import { EventsEnum } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { queuePluginLifecycleHookForEvent } from "@/core/plugins/lifecycle";
import type { ResolvedSenlyPlugin } from "@/core/plugins/link";
import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";
import { partialFake } from "@/test-support/partial-fake";

describe.skipIf(paybillUnavailable !== null)(
	"payment_intent.succeeded for paybill payments (PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();
		const seedOpenInvoice = (total: number) =>
			fixture().invoice("SUC-000001", total);

		const succeededIntentEvents = async () => {
			const { rows: intents } = await fixture().kit.pool.query<{ id: string }>(
				"select id::text as id from payment_intents where status = 'SUCCEEDED'",
			);
			expect(intents).toHaveLength(1);
			const { rows } = await fixture().kit.pool.query<{
				id: string;
				type: string;
			}>(
				"select id::text as id, type from events where object_type = 'payment_intent' order by created_at",
			);
			const events = await Promise.all(
				rows.map((row) => fixture().kit.internalAdapter.findEventById(row.id)),
			);
			return events.filter(
				(event) =>
					event !== null &&
					stripPrefix(String(event.object_id)) === intents[0]!.id,
			);
		};

		const creditToBalance = async () => {
			const invoice = await seedOpenInvoice(10_000);
			const receipt = await fixture().settle(
				paybill("QKBAL00001", "NO-SUCH-REF"),
			);
			expect(receipt?.payment_intent_id).toBeNull();
			const credit = await fixture().credit(receipt!.id, invoice.customerId);
			expect(credit.status, JSON.stringify(credit.body)).toBe(200);
		};

		const succeededIntentAttempts = async () => {
			const { rows } = await fixture().kit.pool.query<{
				flow: string;
				status: string;
				provider_reference: string | null;
			}>(
				`select flow, status, provider_reference from payment_attempts
				  where payment_intent_id in (select id from payment_intents where status = 'SUCCEEDED')`,
			);
			return rows;
		};

		test("manual resolution cannot spend an unverified Paybill callback", async () => {
			const { customerId } = await seedOpenInvoice(10000);
			const { receive, credit } = fixture();
			const { row } = await receive(paybill("QKCHECK003", "UNKNOWN"));
			const response = await credit(row.id, customerId, "resolve");
			expect(response).toMatchObject({
				status: 409,
				body: { error: { code: "PAYMENT_RECEIPT_UNVERIFIED" } },
			});
			expect(await succeededIntentAttempts()).toEqual([]);
		});
		test("a missing verification marker cannot authorize credit", async () => {
			const { customerId } = await seedOpenInvoice(10000);
			const { receive, credit, kit } = fixture();
			const { row } = await receive(paybill("QKCHECK004", "UNKNOWN"));
			const { verification, ...raw } = row.raw;
			expect(verification).toBeDefined();
			await kit.internalAdapter.updatePaymentReceipt(row.id, { raw });
			expect(await credit(row.id, customerId)).toMatchObject({
				status: 409,
				body: { error: { code: "PAYMENT_RECEIPT_UNVERIFIED" } },
			});
			expect(await succeededIntentAttempts()).toEqual([]);
		});
		test("a deleted customer account still owns its reference", async () => {
			const { customerId } = await seedOpenInvoice(10000);
			const { receive, credit, kit, ledger } = fixture();
			const customer = await kit.internalAdapter.createCustomer({
				email: "retired@example.com",
				first_name: "Retired",
			});
			const body = paybill("QKCHECK005", customer.account_reference!);
			await kit.pool.query("update customers set deleted=true where id=$1", [
				stripPrefix(customer.id),
			]);
			ledger.set(body.TransID, body);
			const { row } = await receive(body);
			expect(await credit(row.id, customerId)).toMatchObject({
				status: 409,
				body: { error: { code: "PAYMENT_RECEIPT_UNVERIFIED" } },
			});
			expect(await succeededIntentAttempts()).toEqual([]);
		});
		test("a missing or conflicting independent transaction never funds a balance", async () => {
			const { customerId } = await seedOpenInvoice(10_000);
			const { receive, credit, ledger } = fixture();
			const body = paybill("QKCHECK001", "UNKNOWN");
			const { row } = await receive(body);
			const response = await credit(row.id, customerId);
			expect(response).toMatchObject({
				status: 409,
				body: { error: { code: "PAYMENT_RECEIPT_UNVERIFIED" } },
			});
			ledger.set(body.TransID, { ...body, TransAmount: "400" });
			expect(await credit(row.id, customerId)).toMatchObject({
				status: 409,
				body: { error: { code: "PAYMENT_RECEIPT_UNVERIFIED" } },
			});
			expect(await succeededIntentAttempts()).toEqual([]);
			expect(
				(await fixture().kit.pool.query("select id from transactions"))
					.rowCount,
			).toBe(0);
		});
		test("an operator cannot redirect a verified invoice payment to someone else", async () => {
			const invoice = await seedOpenInvoice(10000);
			const { kit, ledger, receive, credit } = fixture();
			const other = await kit.internalAdapter.createCustomer({
				first_name: "Other",
				email: "other@example.com",
			});
			const body = paybill("QKCHECK002", invoice.number);
			ledger.set(body.TransID, body);
			const { row, verify } = await receive(body);
			expect((await credit(row.id, other.id)).status).toBe(409);
			expect(
				(await kit.pool.query("select id from transactions")).rowCount,
			).toBe(0);
			await verify();
			expect(
				(await kit.internalAdapter.findInvoiceByNumber(invoice.number))?.status,
			).toBe("PAID");
			expect((await credit(row.id, other.id)).status).toBe(409);
		});
		test("ten simultaneous assignments of an unknown Paybill reference post one credit", async () => {
			const { customerId } = await seedOpenInvoice(10_000);
			const { settle, credit, kit } = fixture();
			const receipt = await settle(paybill("QKLINK0001", "UNKNOWN"));
			const results = await Promise.all(
				Array.from({ length: 10 }, () => credit(receipt!.id, customerId)),
			);
			expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
			expect(new Set(results.map((r) => r.body.payment_intent_id)).size).toBe(
				1,
			);
			expect(
				(
					await kit.pool.query(
						"select balance::int,currency from customer_balances",
					)
				).rows,
			).toEqual([{ balance: 10000, currency: "KES" }]);
			expect(
				(await kit.pool.query("select id from transactions")).rowCount,
			).toBe(1);
			expect(
				(
					await kit.pool.query(
						"select payment_intent_id from provider_event_records where event_type='provider.payment'",
					)
				).rows,
			).toEqual([
				{ payment_intent_id: stripPrefix(results[0]!.body.payment_intent_id) },
			]);
		});
		test("a paybill payment that settles an invoice records one settled unsolicited attempt named by its receipt", async () => {
			const invoice = await seedOpenInvoice(10_000);
			const body = paybill("QKATTEMPT1", invoice.number);

			await fixture().settle(body);

			expect(await succeededIntentAttempts()).toEqual([
				{
					flow: "UNSOLICITED",
					status: "SUCCEEDED",
					provider_reference: "QKATTEMPT1",
				},
			]);
		});

		test("a paybill payment credited to the customer balance records one settled unsolicited attempt named by its receipt", async () => {
			await creditToBalance();

			expect(await succeededIntentAttempts()).toEqual([
				{
					flow: "UNSOLICITED",
					status: "SUCCEEDED",
					provider_reference: "QKBAL00001",
				},
			]);
		});

		test("a paybill payment that settles an invoice writes a payment_intent.succeeded event for its payment intent", async () => {
			const invoice = await seedOpenInvoice(10_000);
			const body = paybill("QKSUCC0001", invoice.number);

			await fixture().settle(body);

			const events = await succeededIntentEvents();
			expect(events.map((event) => event?.type)).toContain(
				EventsEnum.PAYMENT_INTENT_SUCCEEDED,
			);
		});

		test("a paybill payment credited to the customer balance writes a payment_intent.succeeded event for its payment intent", async () => {
			await creditToBalance();

			const events = await succeededIntentEvents();
			expect(events.map((event) => event?.type)).toContain(
				EventsEnum.PAYMENT_INTENT_SUCCEEDED,
			);
		});

		test("a paybill payment credited to the customer balance runs the onPaymentSucceeded plugin hook", async () => {
			await creditToBalance();
			const onPaymentSucceeded = vi.fn();
			const plugins: ResolvedSenlyPlugin[] = [
				partialFake<ResolvedSenlyPlugin>({
					id: "probe",
					namespace: "probe",
					plugin: { hooks: { onPaymentSucceeded } },
					pluginContext: {},
				}),
			];

			for (const event of await succeededIntentEvents()) {
				if (event) {
					await queuePluginLifecycleHookForEvent(
						plugins,
						fixture().kit.internalAdapter,
						event,
					);
				}
			}
			await vi.waitFor(() =>
				expect(onPaymentSucceeded).toHaveBeenCalledTimes(1),
			);
		});
	},
);
