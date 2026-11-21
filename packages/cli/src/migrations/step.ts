import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../commands/database";

export type StepPosition = "before_diff" | "after_diff";

export interface StepSettings {
	mpesaAccount: string | null;
}

export interface StepStatement {
	sql: string;
	params?: unknown[];
}

export interface StepWindow {
	after: string;
	upTo: string;
}

export interface MigrationStep {
	id: string;
	position: StepPosition;
	tables: readonly string[];
	window?: { table: string; size: number };
	statements(
		dialect: SqlDialect,
		settings: StepSettings,
		window: StepWindow | null,
	): StepStatement[];
	isApplied(query: QueryFn, dialect: SqlDialect): Promise<boolean>;
	refusal?(
		query: QueryFn,
		dialect: SqlDialect,
		settings: StepSettings,
	): Promise<StepRefusal | null>;
}

export interface StepRefusal {
	reason: "mpesa_account_missing";
	message: string;
	rows: [string, string][];
	fix: string;
}
