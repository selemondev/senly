/**
 * Adversarial tenant-scoped payment fixture for offline and live conformance.
 *
 * The first adversarial billing schema the suite attacks:
 *
 *  - a `payment_intents` parent keyed on a UUID with a **merchant-scoped
 *    unique key** `(merchant_id, id)`;
 *  - a `payment_attempts` child whose composite foreign key is
 *    `(merchant_id, payment_intent_id) → payment_intents (merchant_id, id)` —
 *    the tenant column rides inside the key, so a wrong-merchant reference is
 *    a *missing parent*, not a bookkeeping nicety;
 *  - attempt numbers positive, requested amounts positive;
 *  - **active** attempt numbers unique per payment (partial unique on
 *    `deleted = false`); deleted attempts may reuse a number;
 *  - **active** provider references unique per provider, with NULL accepted
 *    (the partial-unique predicate is `deleted = false AND provider_reference
 *    IS NOT NULL` — NULL never participates);
 *  - a successful attempt must carry a provider reference (`check`).
 *
 * Every one of those rules is asserted twice: offline (IR + both DDLs in
 * `tenant-payments.test.ts`) and live against real servers
 * (`tenant-payments.integration.test.ts`), where the SAME data-driven cases
 * run on both and must agree.
 */
import { column } from "@/builder/column";
import { check, foreignKey, positive, unique } from "@/builder/constraints";
import { and, ne, or } from "@/builder/expressions";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import type { SchemaIR } from "@/engine/ir";
import type { SemanticCase } from "@/harness/conformance/semantic-runner";

export const buildTenantPayments = (): SchemaIR => {
	const paymentIntents = defineTable(
		"payment_intents",
		{
			id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
			merchantId: column.bigint("merchant_id").notNull(),
			deleted: column.boolean("deleted").notNull().default(false),
		},
		(table) => [
			unique("payment_intents_merchant_scope").on(table.merchantId, table.id),
		],
	);

	const paymentAttempts = defineTable(
		"payment_attempts",
		{
			id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
			merchantId: column.bigint("merchant_id").notNull(),
			paymentIntentId: column.uuid("payment_intent_id").notNull(),
			attemptNumber: column.integer("attempt_number").notNull(),
			requestedAmount: column.bigint("requested_amount").notNull(),
			status: column.string("status", { length: 32 }).notNull(),
			provider: column.string("provider", { length: 64 }),
			providerReference: column.string("provider_reference", { length: 255 }),
			deleted: column.boolean("deleted").notNull().default(false),
		},
		(table) => [
			foreignKey("payment_attempts_payment_fk")
				.columns(table.merchantId, table.paymentIntentId)
				.references((schema) => [
					schema.paymentIntents!.merchantId!,
					schema.paymentIntents!.id!,
				])
				.onDelete("restrict"),
			positive("payment_attempts_number_positive", table.attemptNumber),
			positive("payment_attempts_amount_positive", table.requestedAmount),
			unique("payment_attempts_active_number_unique")
				.on(table.merchantId, table.paymentIntentId, table.attemptNumber)
				.when(table.deleted.eq(false)),
			unique("payment_attempts_active_provider_unique")
				.on(table.provider, table.providerReference)
				.when(
					and(table.deleted.eq(false), table.providerReference.isNotNull()),
				),
			check(
				"payment_attempts_success_requires_provider",
				or(ne(table.status, "succeeded"), table.providerReference.isNotNull()),
			),
		],
	);

	return buildSchema({
		tables: { paymentIntents, paymentAttempts },
	});
};

/**
 * The data-driven semantics. One list, run against BOTH servers; a case is
 * only "covered" when the two targets agree with each other and with
 * `expected`.
 */
export const TENANT_PAYMENT_CASES: readonly SemanticCase[] = [
	{
		name: "correct merchant and intent",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000001', 1)",
		],
		operation:
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status) values ('10000000-0000-0000-0000-000000000001', 1, '00000000-0000-0000-0000-000000000001', 1, 1000, 'failed')",
		expected: "accept",
	},
	{
		name: "wrong merchant with existing intent ID is rejected",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000002', 1)",
		],
		operation:
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status) values ('10000000-0000-0000-0000-000000000002', 2, '00000000-0000-0000-0000-000000000002', 1, 1000, 'failed')",
		expected: "reject",
	},
	{
		name: "duplicate active attempt number is rejected",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000003', 1)",
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status) values ('10000000-0000-0000-0000-000000000003', 1, '00000000-0000-0000-0000-000000000003', 1, 1000, 'failed')",
		],
		operation:
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status) values ('10000000-0000-0000-0000-000000000004', 1, '00000000-0000-0000-0000-000000000003', 1, 1000, 'failed')",
		expected: "reject",
	},
	{
		name: "duplicate deleted attempt number is accepted",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000004', 1)",
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status, deleted) values ('10000000-0000-0000-0000-000000000005', 1, '00000000-0000-0000-0000-000000000004', 1, 1000, 'failed', true)",
		],
		operation:
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status, deleted) values ('10000000-0000-0000-0000-000000000006', 1, '00000000-0000-0000-0000-000000000004', 1, 1000, 'failed', true)",
		expected: "accept",
	},
	{
		name: "restoring a conflicting deleted attempt is rejected",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000005', 1)",
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status) values ('10000000-0000-0000-0000-000000000007', 1, '00000000-0000-0000-0000-000000000005', 1, 1000, 'failed')",
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status, deleted) values ('10000000-0000-0000-0000-000000000008', 1, '00000000-0000-0000-0000-000000000005', 1, 1000, 'failed', true)",
		],
		operation:
			"update payment_attempts set deleted = false where id = '10000000-0000-0000-0000-000000000008'",
		expected: "reject",
	},
	{
		name: "multiple active NULL provider references are accepted",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000006', 1)",
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status) values ('10000000-0000-0000-0000-000000000009', 1, '00000000-0000-0000-0000-000000000006', 1, 1000, 'failed')",
		],
		operation:
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status) values ('10000000-0000-0000-0000-000000000010', 1, '00000000-0000-0000-0000-000000000006', 2, 1000, 'failed')",
		expected: "accept",
	},
	{
		name: "duplicate active non-null provider reference is rejected",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000007', 1)",
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status, provider, provider_reference) values ('10000000-0000-0000-0000-000000000011', 1, '00000000-0000-0000-0000-000000000007', 1, 1000, 'failed', 'stripe', 'pi_ref_1')",
		],
		operation:
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status, provider, provider_reference) values ('10000000-0000-0000-0000-000000000012', 1, '00000000-0000-0000-0000-000000000007', 2, 1000, 'failed', 'stripe', 'pi_ref_1')",
		expected: "reject",
	},
	{
		name: "same reference under different providers is accepted",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000008', 1)",
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status, provider, provider_reference) values ('10000000-0000-0000-0000-000000000013', 1, '00000000-0000-0000-0000-000000000008', 1, 1000, 'failed', 'stripe', 'pi_ref_2')",
		],
		operation:
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status, provider, provider_reference) values ('10000000-0000-0000-0000-000000000014', 1, '00000000-0000-0000-0000-000000000008', 2, 1000, 'failed', 'adyen', 'pi_ref_2')",
		expected: "accept",
	},
	{
		name: "a successful attempt without a provider reference is rejected",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000009', 1)",
		],
		operation:
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status) values ('10000000-0000-0000-0000-000000000015', 1, '00000000-0000-0000-0000-000000000009', 1, 1000, 'succeeded')",
		expected: "reject",
	},
	{
		name: "transitioning an unsuccessful attempt to successful after assigning a reference is accepted",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000010', 1)",
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status) values ('10000000-0000-0000-0000-000000000016', 1, '00000000-0000-0000-0000-000000000010', 1, 1000, 'failed')",
		],
		operation:
			"update payment_attempts set status = 'succeeded', provider_reference = 'pi_ref_3' where id = '10000000-0000-0000-0000-000000000016'",
		expected: "accept",
	},
	{
		name: "a successful attempt may not lose its provider reference",
		setup: [
			"insert into payment_intents (id, merchant_id) values ('00000000-0000-0000-0000-000000000011', 1)",
			"insert into payment_attempts (id, merchant_id, payment_intent_id, attempt_number, requested_amount, status, provider_reference) values ('10000000-0000-0000-0000-000000000017', 1, '00000000-0000-0000-0000-000000000011', 1, 1000, 'succeeded', 'pi_ref_4')",
		],
		operation:
			"update payment_attempts set provider_reference = null where id = '10000000-0000-0000-0000-000000000017'",
		expected: "reject",
	},
];
