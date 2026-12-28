import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../commands/database";

export type StepPosition = "before_diff" | "after_diff";

export interface StepStatement {
	sql: string;
	params?: unknown[];
	done?(query: QueryFn): Promise<boolean>;
}

export interface StepWrite {
	done(query: QueryFn): Promise<boolean>;
	run(query: QueryFn): Promise<void>;
}

export interface StepWindow {
	after: string;
	upTo: string;
}

export interface StepColumn {
	table: string;
	column: string;
}

export interface MigrationStep {
	id: string;
	position: StepPosition;
	tables: readonly string[];
	retires?: readonly string[];
	retiresColumns?: readonly StepColumn[];
	window?: { table: string; size: number };
	preflight?(input: {
		dialect: SqlDialect;
		schemaTables: ReadonlySet<string>;
		currencyColumns?: ReadonlySet<string>;
		recorded: boolean;
	}): StepWrite;
	statements(dialect: SqlDialect, window: StepWindow | null): StepStatement[];
	writes?(dialect: SqlDialect, window: StepWindow | null): StepWrite[];
	keyedWrites?(
		dialect: SqlDialect,
		window: StepWindow | null,
		instanceSecret: string,
	): StepWrite[];
	isApplied(query: QueryFn, dialect: SqlDialect): Promise<boolean>;
}
