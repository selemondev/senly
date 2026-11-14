import {
	and,
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	unique,
} from "@senly/schema";

export const customerSchema = defineTable(
	"customers",
	{
		id: column.uuid("id").primaryKey(),
		paymentMethodId: column.text("payment_method_id"),
		phoneNumber: column.string("phone_number", { length: 20 }),
		firstName: column.string("first_name", { length: 255 }).notNull(),
		lastName: column.text("last_name"),
		email: column.string("email", { length: 255 }).notNull(),
		metadata: column.json("metadata"),
		externalId: column.string("external_id", { length: 255 }),
		deleted: column.boolean("deleted").default(false).notNull(),
		deletedAt: column.timestamptz("deleted_at"),
		testClockId: column.uuid("test_clock_id"),
		stateVersion: column.integer("state_version").default(0).notNull(),
		balance: column.bigint("balance").default(0n).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
		timeZone: column.string("time_zone", { length: 64 }),
		accountReference: column.string("account_reference", { length: 20 }),
	},
	(table) => ({
		customerFirstNameIdxIndex: index("customer_first_name_idx").on(
			table.firstName,
		),
		customerPhoneNumberIdxUnique: unique("customer_phone_number_idx")
			.on(table.phoneNumber)
			.when(and(table.phoneNumber.isNotNull(), table.deleted.eq(false))),
		customerAccountReferenceIdxUnique: unique("customer_account_reference_idx")
			.on(table.accountReference)
			.when(table.accountReference.isNotNull()),
		customerEmailIdxIndex: index("customer_email_idx").on(table.email),
		customerExternalIdIdxUnique: unique("customer_external_id_idx")
			.on(table.externalId)
			.when(and(table.externalId.isNotNull(), table.deleted.eq(false))),
		customersBalanceCheck: nonNegative(
			"customers_balance_check",
			table.balance,
		),
		customersTestClockIdxIndex: index("customers_test_clock_idx").on(
			table.testClockId,
		),
		customersTestClockIdTestClocksIdFk0ForeignKey: foreignKey(
			"customers_test_clock_id_test_clocks_id_fk_0",
		)
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
	}),
);
