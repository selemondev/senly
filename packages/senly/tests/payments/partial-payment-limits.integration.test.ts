import type { ErrorContext } from "@senly/errors";
import { CollectionMethod, Currency, InvoiceStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { requireInvoicePaymentAmount } from "@/core/invoices/partial-payments";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const PHONE = "+254708000021";
const AMOUNT_DUE = 10_000;
const MINIMUM = 1_000;

type ErrorBody = {
	error: { code: string; message: string; context?: ErrorContext };
};
type Invoice = { id: string; status: string; amount_due: number };
type Setting = "allowed" | "disallowed";
type Channel = "pay call" | "payment link";

describe.skipIf(skip !== null)(
	"limits on part payments (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let customerId: string;
		let methodId: string;

		const useInstance = (partialPayments: Setting, minimum = MINIMUM) => {
			Object.assign(app.context.options, {
				invoices: {
					partialPayments,
					minimumPartialPayment: [{ amount: minimum, currency: Currency.KES }],
				},
			});
		};

		beforeAll(async () => {
			app = await createTestClockApp();
			const clock = await app.clock("part payments");
			const customer = await app.customer(clock.id, PHONE);
			customerId = customer.id;
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: customer.phone_number,
					provider: "mobile",
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBe(201);
			methodId = method.json.id;
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		beforeEach(() => {
			useInstance("allowed");
		});

		const openInvoice = async (partialPayments?: Setting) => {
			const draft = await app.request<{ id: string }>("POST", "/invoices", {
				currency: Currency.KES,
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				...(partialPayments && { partial_payments: partialPayments }),
			});
			expect([200, 201], JSON.stringify(draft.json)).toContain(draft.status);
			const line = await app.request("POST", "/invoice_line_items", {
				currency: Currency.KES,
				invoice_id: draft.json.id,
				description: "Consulting",
				unit_amount: AMOUNT_DUE,
			});
			expect(line.status, JSON.stringify(line.json)).toBe(201);
			const open = await app.request<Invoice>(
				"POST",
				`/invoices/${draft.json.id}/finalize`,
				{ auto_advance: false },
			);
			expect(open.status, JSON.stringify(open.json)).toBe(200);
			expect(open.json).toMatchObject({
				status: InvoiceStatus.OPEN,
				amount_due: AMOUNT_DUE,
			});
			return open.json;
		};

		const readInvoice = async (id: string) =>
			(await app.request<Invoice>("GET", `/invoices/${id}`)).json;

		const pay = async (channel: Channel, invoiceId: string, amount: number) => {
			if (channel === "pay call") {
				return app.request<ErrorBody>("POST", `/invoices/${invoiceId}/pay`, {
					payment_method_id: methodId,
					amount,
				});
			}
			const token =
				await app.context.internalAdapter.findInvoicePaymentToken(invoiceId);
			expect(token).not.toBeNull();
			return app.request<ErrorBody>("POST", `/pay/${token}`, {
				phone_number: PHONE,
				amount,
			});
		};

		const intentAmounts = async (invoiceId: string) =>
			(
				await app.database.pool.query<{ amount: number }>(
					"select amount::int from payment_intents where invoice_id = $1 order by created_at",
					[stripPrefix(invoiceId)],
				)
			).rows.map((row) => row.amount);

		const channels: Channel[] = ["pay call", "payment link"];

		describe.each(channels)("through the %s", (channel) => {
			const refusals: {
				reason: string;
				amount: number;
				status: number;
				setting: Setting;
				minimum: number;
			}[] = [
				{
					reason: "exceeds_amount_due",
					amount: AMOUNT_DUE + 100,
					status: 422,
					setting: "allowed",
					minimum: MINIMUM,
				},
				{
					reason: "invalid_payment_step",
					amount: 5_050,
					status: 422,
					setting: "allowed",
					minimum: MINIMUM,
				},
				{
					reason: "below_minimum",
					amount: 500,
					status: 422,
					setting: "allowed",
					minimum: MINIMUM,
				},
				{
					reason: "partial_payments_disallowed",
					amount: 5_000,
					status: 422,
					setting: "disallowed",
					minimum: AMOUNT_DUE,
				},
			];

			test.each(refusals)(
				"$reason answers $status with amount_due and minimum, and starts no payment",
				async ({ reason, amount, status, setting, minimum }) => {
					useInstance(setting);
					const invoice = await openInvoice();

					const refused = await pay(channel, invoice.id, amount);

					expect(refused.status, JSON.stringify(refused.json)).toBe(status);
					expect(refused.json.error.code).toBe(
						"INVOICE_PAYMENT_AMOUNT_INVALID",
					);
					expect(refused.json.error.context).toEqual({
						reason,
						amount,
						amount_due: AMOUNT_DUE,
						minimum,
						partial_payments: setting,
					});
					expect(await intentAmounts(invoice.id)).toEqual([]);
					expect((await readInvoice(invoice.id)).amount_due).toBe(AMOUNT_DUE);
				},
				120_000,
			);

			test.each([0, -100, 100.5])(
				"not_positive_integer answers 400 for an amount of %s and starts no payment",
				async (amount) => {
					const invoice = await openInvoice();

					const refused = await pay(channel, invoice.id, amount);

					expect(refused.status, JSON.stringify(refused.json)).toBe(400);
					expect(refused.json.error.code).toBe(
						"INVOICE_PAYMENT_AMOUNT_INVALID",
					);
					expect(refused.json.error.context).toMatchObject({
						reason: "not_positive_integer",
						amount,
						amount_due: AMOUNT_DUE,
						minimum: MINIMUM,
					});
					expect(await intentAmounts(invoice.id)).toEqual([]);
				},
				120_000,
			);

			test("a remainder below minimumPartialPayment is accepted as the last payment", async () => {
				const invoice = await openInvoice();
				const first = await pay(channel, invoice.id, 5_000);
				expect(first.status, JSON.stringify(first.json)).toBeLessThan(300);
				await app.waitFor(
					() => readInvoice(invoice.id),
					(current) => current.amount_due === 5_000,
				);
				useInstance("allowed", 8_000);

				const tooSmall = await pay(channel, invoice.id, 3_000);
				expect(tooSmall.status, JSON.stringify(tooSmall.json)).toBe(422);
				expect(tooSmall.json.error.context).toMatchObject({
					reason: "below_minimum",
					amount_due: 5_000,
					minimum: 5_000,
				});

				const last = await pay(channel, invoice.id, 5_000);

				expect(last.status, JSON.stringify(last.json)).toBeLessThan(300);
				const settled = await app.waitFor(
					() => readInvoice(invoice.id),
					(current) => current.status === InvoiceStatus.PAID,
				);
				expect(settled.amount_due).toBe(0);
				expect(await intentAmounts(invoice.id)).toEqual([5_000, 5_000]);
			}, 120_000);

			test("an invoice partial_payments of allowed wins over an instance setting of disallowed", async () => {
				useInstance("disallowed");
				const invoice = await openInvoice("allowed");

				const accepted = await pay(channel, invoice.id, 5_000);

				expect(accepted.status, JSON.stringify(accepted.json)).toBeLessThan(
					300,
				);
				expect(await intentAmounts(invoice.id)).toEqual([5_000]);
			}, 120_000);

			test("an invoice partial_payments of disallowed wins over an instance setting of allowed", async () => {
				const invoice = await openInvoice("disallowed");

				const refused = await pay(channel, invoice.id, 5_000);

				expect(refused.status, JSON.stringify(refused.json)).toBe(422);
				expect(refused.json.error.context).toEqual({
					reason: "partial_payments_disallowed",
					amount: 5_000,
					amount_due: AMOUNT_DUE,
					minimum: AMOUNT_DUE,
					partial_payments: "disallowed",
				});
				expect(await intentAmounts(invoice.id)).toEqual([]);

				const full = await pay(channel, invoice.id, AMOUNT_DUE);

				expect(full.status, JSON.stringify(full.json)).toBeLessThan(300);
				expect(await intentAmounts(invoice.id)).toEqual([AMOUNT_DUE]);
			}, 120_000);

			test("an invoice without its own setting follows the instance setting", async () => {
				useInstance("disallowed");
				const invoice = await openInvoice();

				const refused = await pay(channel, invoice.id, 5_000);

				expect(refused.status, JSON.stringify(refused.json)).toBe(422);
				expect(refused.json.error.context).toMatchObject({
					reason: "partial_payments_disallowed",
					partial_payments: "disallowed",
				});
			}, 120_000);
		});
	},
);

test.each([
	["2026-11-26", "not_whole_shillings"],
	["2026-12-27", "invalid_payment_step"],
] as const)(
	"preserves the published payment step reason for %s",
	(version, reason) => {
		expect(() =>
			requireInvoicePaymentAmount(
				{ version, invoices: { partialPayments: "allowed" } },
				{
					id: "invoice",
					amount_due: 10000,
					currency: Currency.UGX,
					partial_payments: "allowed",
				},
				5050,
				{ step: 100 },
			),
		).toThrow(
			expect.objectContaining({ context: expect.objectContaining({ reason }) }),
		);
	},
);
