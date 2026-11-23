import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../commands/database";

export type StepPosition = "before_diff" | "after_diff";

export interface StepStatement {
	sql: string;
	params?: unknown[];
	done?(query: QueryFn): Promise<boolean>;
}

export interface StepWindow {
	after: string;
	upTo: string;
}

export interface MigrationStep {
	id: string;
	position: StepPosition;
	tables: readonly string[];
	retires?: readonly string[];
	window?: { table: string; size: number };
	statements(dialect: SqlDialect, window: StepWindow | null): StepStatement[];
	isApplied(query: QueryFn, dialect: SqlDialect): Promise<boolean>;
}
