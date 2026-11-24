import { randomUUID } from "node:crypto";

import type { PublicLogger } from "@senly/logger";
import { Currency, LedgerAccount, PaymentProviders } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { postPaymentCapture } from "@/core/payments/capture";
import type { SenlyOptions } from "@/core/types/init";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const silentLogger: PublicLogger = {
	set: () => {},
	info: () => {},
	warn: () => {},
	logWarning: () => {},
	error: () => {},
	flush: async () => {},
};

const captureContext = {
	// SAFETY: payment capture reads only options.tax.
	options: { tax: { vatBasis: "accrual" } } as SenlyOptions,
	logger: silentLogger,
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"payment capture source ids on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("posts the money once when a paybill payment and a prompt payment both capture one intent", async () => {
			const customer = await db.internal.createCustomer({
				email: `capture-${randomUUID().slice(0, 8)}@example.com`,
				first_name: "Achieng",
				phone_number: "+254700000001",
			});
			const intent = await db.internal.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				phone_number: "+254700000001",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			expect(intent.id.startsWith("pi_")).toBe(true);

			await postPaymentCapture(db.adapter, db.internal, captureContext, {
				...intent,
				id: stripPrefix(intent.id),
			});
			const second = await postPaymentCapture(
				db.adapter,
				db.internal,
				captureContext,
				intent,
			).then(
				() => null,
				(cause: unknown) => cause,
			);
			expect(isUniqueConstraintViolation(second)).toBe(true);

			const rows = await db.select("ledger_entries", {
				source_type: "payment_intent",
				source_id: stripPrefix(intent.id),
			});
			const prefixedRows = await db.select("ledger_entries", {
				source_type: "payment_intent",
				source_id: intent.id,
			});
			expect(prefixedRows).toEqual([]);
			expect(
				rows
					.map((row) => ({
						account: String(row.account),
						amount: Number(row.amount),
					}))
					.toSorted((a, b) => a.account.localeCompare(b.account)),
			).toEqual([
				{ account: LedgerAccount.PROVIDER_CLEARING, amount: 10_000 },
				{ account: LedgerAccount.REVENUE, amount: 10_000 },
			]);
		});
	},
);
