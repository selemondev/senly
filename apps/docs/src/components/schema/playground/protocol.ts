export interface EngineRequest {
	id: number;
	source: string;
}

export interface MigrationStep {
	sql: string;
	table: string;
	kind: "create" | "add-column" | "add-index" | "alter" | "drop" | "registry";
}

export interface MigrationNotice {
	table: string;
	column?: string;
	reason: string;
}

export type EngineResponse =
	| {
			id: number;
			ok: true;
			postgres: string;
			mysql: string;
			migration: {
				statements: MigrationStep[];
				refusals: MigrationNotice[];
				upToDate: boolean;
			};
			ms: number;
	  }
	| {
			id: number;
			ok: false;
			error: {
				kind: "syntax" | "schema" | "runtime";
				message: string;
				line?: number;
				column?: number;
			};
	  };

/** What the worker posts: one `ready` once its engine has loaded, then one response per request. */
export type WorkerMessage = { ready: true } | EngineResponse;
