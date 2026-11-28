import { CollectionMethod, Currency } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { formatInvoiceNumber } from "@/core/invoices/invoice-number";
import { invoiceItemCreateSchema } from "@/core/schemas";
import type { ApiResult } from "@/test-support/test-clock-harness";

import {
	billingAppUnavailable,
	DIALECTS,
	startBillingApp,
	type BillingApp,
	type Dialect,
} from "../discounts/billing-app";

type FinalizedInvoice = { id: string; status: string; number: string | null };
type ApiFailure = { error: { code: string; status: number } };

const KES_1_500 = 150_000;
const PREFIX = "INV-";
const FAILURE_MARKER = "inject-failure";

const failingFinalize: Record<Dialect, { install: string[]; remove: string }> =
	{
		pg: {
			install: [
				`create or replace function senly_test_fail_finalize() returns trigger language plpgsql as $$
			 begin
			   if new.status = 'OPEN' and new.description = '${FAILURE_MARKER}' then
			     raise exception 'injected failure after the invoice number was taken';
			   end if;
			   return new;
			 end $$`,
				`create trigger senly_test_fail_finalize before update on invoices
			 for each row execute function senly_test_fail_finalize()`,
			],
			remove: "drop trigger senly_test_fail_finalize on invoices",
		},
		mysql: {
			install: [
				`create trigger senly_test_fail_finalize before update on invoices
			 for each row
			 begin
			   if new.status = 'OPEN' and new.description = '${FAILURE_MARKER}' then
			     signal sqlstate '45000' set message_text = 'injected failure after the invoice number was taken';
			   end if;
			 end`,
			],
			remove: "drop trigger senly_test_fail_finalize",
		},
	};

const describeLive =
	billingAppUnavailable() === null ? describe : describe.skip;

describeLive.each(DIALECTS)("invoice numbers on %s", (dialect) => {
	let app: BillingApp;
	let seq = 0;

	beforeAll(async () => {
		app = await startBillingApp(dialect);
	}, 600_000);

	afterAll(async () => {
		await app?.teardown();
	}, 120_000);

	const seedDraft = async (description?: string) => {
		seq += 1;
		const { internalAdapter } = app.context;
		const customer = await internalAdapter.createCustomer({
			email: `numbering-${seq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
			first_name: "Akinyi",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
		const invoice = await internalAdapter.createInvoice({
			currency: "KES",
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			...(description !== undefined && { description }),
		});
		await internalAdapter.createInvoiceItem(
			invoiceItemCreateSchema.parse({
				invoice_id: invoice.id,
				description: "Consulting",
				quantity: 1,
				unit_amount: KES_1_500,
				currency: Currency.KES,
			}),
		);
		return invoice.id;
	};

	const finalize = (invoiceId: string) =>
		app.request<FinalizedInvoice & ApiFailure>(
			"POST",
			`/invoices/${invoiceId}/finalize`,
			{},
		);

	const allNumbers = async () =>
		(
			await app.rows<{ number: string }>(
				"select number from invoices where number is not null order by number",
			)
		).map((row) => row.number);

	const sequenceValue = async () => {
		const [row] = await app.rows<{ last_value: number | string }>(
			"select s.last_value from sequences s where s.scope = 'invoice_number' and s.key = ?",
			[PREFIX],
		);
		return Number(row?.last_value ?? 0);
	};

	const countFor = async (table: string, column: string, invoiceId: string) => {
		const [row] = await app.rows<{ n: number | string }>(
			`select count(*) as n from ${table} where ${column} in (?, ?)`,
			[invoiceId, stripPrefix(invoiceId)],
		);
		return Number(row?.n);
	};

	it("50 drafts finalized at once get INV-000001 to INV-000050 in order with no repeats", async () => {
		const drafts = [];
		for (let index = 0; index < 50; index += 1) drafts.push(await seedDraft());

		const results = await Promise.all(drafts.map((id) => finalize(id)));

		expect(results.filter((result) => result.status !== 200)).toEqual([]);
		const given = results.map((result) => result.json.number);
		expect(new Set(given).size).toBe(50);
		expect(await allNumbers()).toEqual(
			Array.from({ length: 50 }, (_, index) =>
				formatInvoiceNumber(PREFIX, index + 1),
			),
		);
		expect(await sequenceValue()).toBe(50);
	}, 300_000);

	it("20 finalize calls at once on one draft give one number, one finalized event and one ledger entry", async () => {
		const draft = await seedDraft();
		const numbersBefore = (await allNumbers()).length;
		const sequenceBefore = await sequenceValue();

		const results = await Promise.all(
			Array.from({ length: 20 }, () => finalize(draft)),
		);

		const finalized = results.filter((result) => result.status === 200);
		expect(results.filter((result) => result.status >= 500)).toEqual([]);
		expect(finalized).toHaveLength(1);
		expect({
			numberGiven: finalized[0]?.json.number,
			numbersAdded: (await allNumbers()).length - numbersBefore,
			sequenceMoved: (await sequenceValue()) - sequenceBefore,
			finalizedEvents: await countFor("events", "object_id", draft),
			ledgerGroups: Number(
				(
					await app.rows<{ n: number | string }>(
						"select count(distinct entry_group_id) as n from ledger_entries where source_type = 'invoice' and source_id in (?, ?)",
						[draft, stripPrefix(draft)],
					)
				)[0]?.n,
			),
		}).toEqual({
			numberGiven: formatInvoiceNumber(PREFIX, sequenceBefore + 1),
			numbersAdded: 1,
			sequenceMoved: 1,
			finalizedEvents: 1,
			ledgerGroups: 1,
		});
	}, 180_000);

	it("a finalization that fails after it takes a number leaves no gap for the next invoice", async () => {
		const first = await finalize(await seedDraft());
		expect(first.status, JSON.stringify(first.json)).toBe(200);
		const failing = await seedDraft(FAILURE_MARKER);
		const sequenceBefore = await sequenceValue();

		for (const statement of failingFinalize[dialect].install) {
			await app.rows(statement);
		}
		let failed: ApiResult<FinalizedInvoice & ApiFailure>;
		try {
			failed = await finalize(failing);
		} finally {
			await app.rows(failingFinalize[dialect].remove);
		}
		const sequenceAfterFailure = await sequenceValue();
		const next = await finalize(await seedDraft());
		const retried = await finalize(failing);

		expect({
			failedStatus: failed.status >= 500,
			sequenceAfterFailure,
			next: next.json.number,
			retried: retried.json.number,
		}).toEqual({
			failedStatus: true,
			sequenceAfterFailure: sequenceBefore,
			next: formatInvoiceNumber(PREFIX, sequenceBefore + 1),
			retried: formatInvoiceNumber(PREFIX, sequenceBefore + 2),
		});
	}, 180_000);
});
