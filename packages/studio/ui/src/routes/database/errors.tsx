import { Alert, AlertDescription, AlertTitle } from "@senly/ui/react/alert";
import { Button } from "@senly/ui/react/button";
import { TriangleAlert } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type { DatabaseErrorCode } from "../../../../src/lanes/database/contract";
import { ConnectorError } from "../../lib/connector";
import { DatabaseLaneError } from "../../lib/database-client";
import {
	explainDomainError,
	UNEXPLAINED_FAILURE_COPY,
} from "../../lib/domain-errors";
import type { LaneCopy } from "../../lib/domain-errors";

const LANE_COPY: Record<DatabaseErrorCode, LaneCopy> = {
	no_sql_access: {
		title: "No database driver to read",
		body: "This app passed an adapter factory to createSenly({ database }), so Senly holds a factory and not a driver. Nothing the explorer can run a query through survives the boot.",
	},
	unsupported_dialect: {
		title: "Unsupported database",
		body: "The explorer reads Postgres and MySQL. The driver this app booted with is a different engine, so schema and row reads are turned off rather than guessed at.",
	},
	console_unavailable: {
		title: "SQL console unavailable",
		body: "This app's database driver cannot be held to one command per statement, so the console is turned off rather than trusting its statement splitter alone. Pass a pg Pool, or a mysql2 pool created without multipleStatements, to createSenly({ database }) to use it.",
	},
	unknown_table: {
		title: "Table not in the snapshot",
		body: "The connector does not know this table. It may have been dropped, or the snapshot predates a migration — refresh the schema and pick the table again.",
	},
	unknown_column: {
		title: "Column not in the snapshot",
		body: "A sort or filter names a column this table does not have. Clear it, or refresh the schema if the table changed under you.",
	},
	invalid_query: {
		title: "Studio refused this query",
		body: "The connector rejected the request before it reached the database. Clear the filters and sort to get back to a plain page.",
	},
	timeout: {
		title: "The query timed out",
		body: "The statement ran longer than Studio allows. Narrow it with a filter, drop the sort, or use a smaller page size.",
	},
	query_failed: {
		title: "The database rejected the query",
		body: "The statement reached the database and came back as an error. The message below is the database's own.",
	},
	too_many_statements: {
		title: "Too many statements in one run",
		body: "The console runs a bounded number of statements per run, so one pasted file cannot hold a connection for minutes. Split the document and run it in parts.",
	},
	confirmation_required: {
		title: "This write needs a confirmation this page cannot show",
		body: "The document holds a write, so the connector answered with a preview instead of running it. Reload Studio — a page and a connector that agree can show it.",
	},
	confirmation_expired: {
		title: "The confirmation ran out",
		body: "A confirmation lasts five minutes and works once, so this one is spent. Nothing ran — press Run again and the console re-previews the statements for a fresh one.",
	},
	schema_drift: {
		title: "The schema moved since the preview",
		body: "The schema changed since the preview — reload the schema, then run it again.",
	},
	read_only_connector: {
		title: "Studio is read-only",
		body: "The app booted Senly with writes turned off, so the console can read this database and never change it. The statement was refused before anything was sent.",
	},
	write_statement: {
		title: "The console runs reads and confirmed writes",
		body: "This statement is not one of them: DDL, transaction control, locking reads and SELECT … INTO are refused before anything was sent. INSERT, UPDATE and DELETE run after the confirm sheet — a change to the database's shape belongs in a migration, not the console.",
	},
	cancelled: {
		title: "Run cancelled",
		body: "The run stopped because it was cancelled, or because the page closed the socket it was running on. Nothing partial was left behind: the run is one read-only transaction.",
	},
};

const READABLE_DRIVERS = [
	"database: new Pool({ connectionString })",
	"database: createPool({ uri })",
	'database: { db: kyselyInstance, type: "postgres" }',
	'database: { dialect: new PostgresDialect({ pool }), type: "postgres" }',
];

export class ConsoleLaneError extends DatabaseLaneError {}

export const consoleRunError = (error: Error | null): Error | null => {
	if (error === null) return null;
	return error instanceof DatabaseLaneError
		? new ConsoleLaneError(
				error.code,
				error.message,
				error.status,
				error.preview,
				error.statements,
			)
		: error;
};

const CONSOLE_COPY: Partial<Record<DatabaseErrorCode, LaneCopy>> = {
	invalid_query: {
		title: "Studio refused this query",
		body: "The connector rejected the run before it reached the database. Its own reason is below.",
	},
	cancelled: {
		title: "Run cancelled",
		body: "The run stopped where it stood. Reads roll back with the run's own transaction; write statements that had already applied stay applied — the results and the connector's journal say how far it got.",
	},
};

export const explainDatabaseError = (error: Error): LaneCopy => {
	if (error instanceof ConsoleLaneError)
		return CONSOLE_COPY[error.code] ?? LANE_COPY[error.code];
	if (error instanceof DatabaseLaneError) return LANE_COPY[error.code];
	if (error instanceof ConnectorError) return explainDomainError(error);
	return UNEXPLAINED_FAILURE_COPY;
};

export const DatabaseErrorPanel = ({
	error,
	onRetry,
	actions,
	children,
}: {
	error: Error;
	onRetry?: () => void;
	actions?: ReactNode;
	children?: ReactNode;
}): ReactElement => {
	const copy = explainDatabaseError(error);
	const code = error instanceof DatabaseLaneError ? error.code : null;

	return (
		<Alert variant="destructive" className="db-error">
			<TriangleAlert aria-hidden="true" />
			<AlertTitle className="db-error__head">
				<h2 className="db-error__title">{copy.title}</h2>
				{code === null ? null : <code className="db-error__code">{code}</code>}
			</AlertTitle>
			<AlertDescription className="db-error__content">
				<p className="db-error__body">{copy.body}</p>

				{code === "no_sql_access" ? (
					<div className="db-error__fix">
						<p className="db-error__hint">
							Pass the driver itself to <code>createSenly</code> and the
							explorer reads through it — Senly keeps the object verbatim:
						</p>
						<ul className="db-error__drivers">
							{READABLE_DRIVERS.map((driver) => (
								<li key={driver}>
									<code>{driver}</code>
								</li>
							))}
						</ul>
					</div>
				) : null}

				{code === "query_failed" ||
				code === "write_statement" ||
				code === "schema_drift" ||
				code === "too_many_statements" ||
				code === null ||
				(code === "invalid_query" && error instanceof ConsoleLaneError) ? (
					<p className="db-error__detail">{error.message}</p>
				) : null}

				{children}

				{onRetry === undefined && actions === undefined ? null : (
					<div className="db-error__actions">
						{actions}
						{onRetry === undefined ? null : (
							<Button variant="outline" size="sm" onClick={onRetry}>
								Try again
							</Button>
						)}
					</div>
				)}
			</AlertDescription>
		</Alert>
	);
};
