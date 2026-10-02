// Generated schemas are never installed live; the live suites cover the fixtures that need execution.
import { column } from "@/builder/column";
import { check, foreignKey, positive, unique } from "@/builder/constraints";
import { and, ne, or } from "@/builder/expressions";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import type { SchemaIR, TableExtraInput } from "@/engine/ir";

export interface CompoundOptions {
	/** 2 puts the tenant column inside the key. */
	fkArity: 1 | 2;
	partialUnique: boolean;
	positiveAmount: boolean;
	successCheck: boolean;
	/** Makes provider_reference nullable, which changes the partial-unique predicate. */
	nullableProvider: boolean;
}

export const COMPOUND_OPTIONS: readonly CompoundOptions[] = [
	{
		fkArity: 1,
		partialUnique: true,
		positiveAmount: true,
		successCheck: true,
		nullableProvider: true,
	},
	{
		fkArity: 2,
		partialUnique: true,
		positiveAmount: true,
		successCheck: true,
		nullableProvider: true,
	},
	{
		fkArity: 2,
		partialUnique: false,
		positiveAmount: true,
		successCheck: false,
		nullableProvider: true,
	},
	{
		fkArity: 1,
		partialUnique: true,
		positiveAmount: false,
		successCheck: true,
		nullableProvider: false,
	},
	{
		fkArity: 2,
		partialUnique: true,
		positiveAmount: true,
		successCheck: true,
		nullableProvider: false,
	},
	{
		fkArity: 2,
		partialUnique: true,
		positiveAmount: true,
		successCheck: false,
		nullableProvider: true,
	},
	{
		fkArity: 1,
		partialUnique: false,
		positiveAmount: true,
		successCheck: true,
		nullableProvider: false,
	},
];

/** Returns `undefined` when the materialiser refuses the schema, which the fuzz test reports as a finding. */
export const generateCompoundSchema = (
	seed: number,
	options: CompoundOptions = COMPOUND_OPTIONS[seed % COMPOUND_OPTIONS.length]!,
): SchemaIR | undefined => {
	const paymentIntents = defineTable(
		"payment_intents",
		{
			id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
			merchantId: column.bigint("merchant_id").notNull(),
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
			providerReference: options.nullableProvider
				? column.string("provider_reference", { length: 255 })
				: column.string("provider_reference", { length: 255 }).notNull(),
			deleted: column.boolean("deleted").notNull().default(false),
		},
		(table) => {
			const fk =
				options.fkArity === 2
					? foreignKey("payment_attempts_payment_fk")
							.columns(table.merchantId, table.paymentIntentId)
							.references((s) => [
								s.paymentIntents!.merchantId!,
								s.paymentIntents!.id!,
							])
							.onDelete("restrict")
					: foreignKey("payment_attempts_payment_fk")
							.columns(table.paymentIntentId)
							.references((s) => [s.paymentIntents!.id!])
							.onDelete("restrict");
			const extras: TableExtraInput[] = [fk];
			if (options.partialUnique) {
				extras.push(
					unique("payment_attempts_active_number_unique")
						.on(table.merchantId, table.paymentIntentId, table.attemptNumber)
						.when(table.deleted.eq(false)),
				);
				if (options.nullableProvider) {
					extras.push(
						unique("payment_attempts_active_provider_unique")
							.on(table.provider, table.providerReference)
							.when(
								and(
									table.deleted.eq(false),
									table.providerReference.isNotNull(),
								),
							),
					);
				}
			}
			if (options.positiveAmount) {
				extras.push(
					positive("payment_attempts_amount_positive", table.requestedAmount),
				);
			}
			if (options.successCheck) {
				extras.push(
					check(
						"payment_attempts_success_requires_provider",
						or(
							ne(table.status, "succeeded"),
							table.providerReference.isNotNull(),
						),
					),
				);
			}
			return extras;
		},
	);

	return buildSchema({
		tables: { paymentIntents, paymentAttempts },
	});
};
