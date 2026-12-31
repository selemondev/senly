import type { MigrationStep } from "../step";

const postgres = `select e.enumlabel
from pg_attribute a
join pg_enum e on e.enumtypid = a.atttypid
where a.attrelid = 'payment_attempts'::regclass
and a.attname = 'flow' and e.enumlabel in ('HOSTED', 'POPUP')`;

const mysql = `select c.column_type as labels, k.check_clause as domain_check
from information_schema.columns c
join information_schema.check_constraints k on k.constraint_schema = c.table_schema
where c.table_schema = database() and c.table_name = 'payment_attempts'
and c.column_name = 'flow' and k.constraint_name = 'senly_enum_payment_attempts_flow'`;

export const paymentAttemptFlows: MigrationStep = {
	id: "2026-12-27-01-payment-attempt-flows",
	position: "after_diff",
	tables: ["payment_attempts"],
	statements: () => [],
	async isApplied(query, dialect) {
		if (dialect === "postgres")
			return (await query(postgres)).rows.length === 2;
		const row = (await query(mysql)).rows[0];
		return [row?.labels, row?.domain_check].every((value) => {
			const labels = String(value).replaceAll("\\'", "'");
			return labels.includes("'HOSTED'") && labels.includes("'POPUP'");
		});
	},
	writes: () => [
		{
			done: async () => false,
			async run() {
				throw new Error(
					"The payment_attempts.flow column must accept HOSTED and POPUP.",
				);
			},
		},
	],
};
