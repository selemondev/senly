import { check, column, defineTable, immutable } from "@senly/schema";

export const paymentInstanceStateSchema = defineTable(
	"payment_instance_state",
	{
		singleton: column.boolean("singleton").default(true).primaryKey(),
		mode: column
			.enum("mode", ["live", "test"] as const, {
				enumName: "payment_instance_mode",
			})
			.notNull(),
		setAt: column.timestamptz("set_at").defaultNow().notNull(),
	},
	(table) => ({
		paymentInstanceStateSingletonCheck: check(
			"payment_instance_state_singleton_check",
			table.singleton.eq(true),
		),
		paymentInstanceStateImmutable: immutable(),
	}),
);
