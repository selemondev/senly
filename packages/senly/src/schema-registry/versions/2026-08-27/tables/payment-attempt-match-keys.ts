import {
	and,
	check,
	column,
	defineTable,
	foreignKey,
	index,
	or,
	unique,
} from "@senly/schema";

export const paymentAttemptMatchKeySchema = defineTable(
	"payment_attempt_match_keys",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		attemptId: column.uuid("attempt_id").notNull(),
		provider: column.string("provider", { length: 64 }).notNull(),
		network: column.string("network", { length: 64 }).notNull(),
		matchKey: column.string("match_key", { length: 255 }).notNull(),
		groupId: column.uuid("group_id"),
		offset: column.decimal("offset", { precision: 38, scale: 0 }),
		active: column.boolean("active").default(true).notNull(),
		reserved: column.boolean("reserved").default(true).notNull(),
		releasedAt: column.timestamptz("released_at"),
		quarantineUntil: column.timestamptz("quarantine_until"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		paymentAttemptMatchKeyAttemptIdx: index(
			"payment_attempt_match_key_attempt_idx",
		).on(table.attemptId),
		paymentAttemptMatchKeyGroupIdx: index(
			"payment_attempt_match_key_group_idx",
		).on(table.groupId, table.reserved),
		paymentAttemptMatchKeyReservedIdx: unique(
			"payment_attempt_match_key_reserved_idx",
		)
			.on(table.provider, table.network, table.matchKey)
			.when(table.reserved.eq(true)),
		paymentAttemptMatchKeyActiveCheck: check(
			"payment_attempt_match_key_active_check",
			or(table.active.eq(false), table.reserved.eq(true)),
		),
		paymentAttemptMatchKeyGroupOffsetCheck: check(
			"payment_attempt_match_key_group_offset_check",
			or(
				and(table.groupId.isNull(), table.offset.isNull()),
				and(table.groupId.isNotNull(), table.offset.isNotNull()),
			),
		),
		paymentAttemptMatchKeysAttemptFk: foreignKey(
			"payment_attempt_match_keys_attempt_fk",
		)
			.columns(table.attemptId)
			.references((schema) => schema.paymentAttemptSchema!.id!)
			.onDelete("restrict"),
		paymentAttemptMatchKeysGroupFk: foreignKey(
			"payment_attempt_match_keys_group_fk",
		)
			.columns(table.groupId)
			.references((schema) => schema.paymentReservationGroupSchema!.id!)
			.onDelete("restrict"),
	}),
);
