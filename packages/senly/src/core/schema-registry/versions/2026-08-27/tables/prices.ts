/**
 * Version snapshot: 2026-08-27
 * Table: prices
 *
 * Source of truth for `priceSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	and,
	check,
	column,
	defineTable,
	foreignKey,
	index,
	nonNegativeWhenPresent,
	or,
	positiveWhenPresent,
	unique,
} from "@senly/schema";

export const priceSchema = defineTable(
	"prices",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		productId: column.uuid("product_id").notNull(),
		meterId: column.uuid("meter_id"),
		unitAmount: column.integer("unit_amount").default(0).notNull(),
		currency: column
			.enum("currency", ["KES"] as const, { enumName: "currency_type" })
			.default("KES")
			.notNull(),
		type: column
			.enum("type", ["ONE_TIME", "RECURRING", "METERED"] as const, {
				enumName: "price_type",
			})
			.default("ONE_TIME")
			.notNull(),
		model: column
			.enum(
				"model",
				["FLAT", "PER_UNIT", "TIERED", "VOLUME", "PACKAGE"] as const,
				{ enumName: "model_type" },
			)
			.default("FLAT")
			.notNull(),
		billingInterval: column.enum(
			"billing_interval",
			["DAY", "WEEK", "MONTH", "YEAR"] as const,
			{ enumName: "billing_interval_type" },
		),
		billingIntervalCount: column.integer("billing_interval_count"),
		trialPeriodDays: column.integer("trial_period_days"),
		usageAggregation: column.enum(
			"usage_aggregation",
			["COUNT", "SUM", "MAX", "LAST_DURING_PERIOD", "LAST_EVER"] as const,
			{ enumName: "usage_aggregation_type" },
		),
		transformQuantityDivideBy: column.integer("transform_quantity_divide_by"),
		transformQuantityRound: column.string("transform_quantity_round", {
			length: 10,
		}),
		active: column.boolean("active").default(true).notNull(),
		archivedAt: column.timestamptz("archived_at"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		priceProductIdIdxIndex: index("price_product_id_idx").on(table.productId),
		priceMeterIdIdxIndex: index("price_meter_id_idx").on(table.meterId),
		pricesIdProductIdIdxUnique: unique("prices_id_product_id_idx").on(
			table.id,
			table.productId,
		),
		// Plain index: a partial predicate on a NON-unique index is not portable
		// (MySQL has no partial indexes). The status bit in the key keeps active
		// lookups tight without the predicate.
		priceProductActiveIdxIndex: index("price_product_active_idx").on(
			table.productId,
			table.active,
		),
		// METERED bills per billing period with metered aggregation, so it
		// requires an interval exactly like RECURRING. The original definition
		// branched only for RECURRING and ONE_TIME, which made this CHECK
		// unsatisfiable for METERED prices even though the public API advertises
		// them (proven against PostgreSQL 18 on 2026-08-27).
		priceRecurringFieldsCheck: check(
			"price_recurring_fields_check",
			or(
				and(
					table.type.in(["RECURRING", "METERED"]),
					table.billingInterval.isNotNull(),
					table.billingIntervalCount.isNotNull(),
					table.billingIntervalCount.gt(0),
				),
				and(
					table.type.eq("ONE_TIME"),
					table.billingInterval.isNull(),
					table.billingIntervalCount.isNull(),
					table.trialPeriodDays.isNull(),
				),
			),
		),
		priceMeterCheck: check(
			"price_meter_check",
			or(
				and(table.type.eq("METERED"), table.meterId.isNotNull()),
				and(table.type.ne("METERED"), table.meterId.isNull()),
			),
		),
		priceUsageAggregationCheck: check(
			"price_usage_aggregation_check",
			or(
				and(
					table.model.in(["PER_UNIT", "TIERED", "VOLUME"]),
					table.usageAggregation.isNotNull(),
				),
				and(
					table.model.notIn(["PER_UNIT", "TIERED", "VOLUME"]),
					table.usageAggregation.isNull(),
				),
			),
		),
		priceUnitAmountCheck: check(
			"price_unit_amount_check",
			or(
				and(
					table.model.in(["FLAT", "PER_UNIT", "PACKAGE"]),
					table.unitAmount.isNotNull(),
					table.unitAmount.gte(0),
				),
				table.model.in(["TIERED", "VOLUME"]),
			),
		),
		priceTrialPeriodCheck: nonNegativeWhenPresent(
			"price_trial_period_check",
			table.trialPeriodDays,
		),
		priceTransformQuantityCheck: positiveWhenPresent(
			"price_transform_quantity_check",
			table.transformQuantityDivideBy,
		),
		pricesProductIdProductsIdFk0ForeignKey: foreignKey(
			"prices_product_id_products_id_fk_0",
		)
			.columns(table.productId)
			.references((schema) => schema.productSchema!.id!)
			.onDelete("restrict"),
		pricesMeterIdMetersIdFk1ForeignKey: foreignKey(
			"prices_meter_id_meters_id_fk_1",
		)
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("restrict"),
	}),
);
