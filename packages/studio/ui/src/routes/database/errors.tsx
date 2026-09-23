import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Button } from "@senly/ui/button";
import { TriangleAlert } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type { DatabaseErrorCode } from "../../../../src/lanes/database/contract";
import { ConnectorError } from "../../lib/connector";
import { DatabaseLaneError } from "../../lib/database-client";

type LaneCopy = { title: string; body: string };

/**
 * Every code the lane can name gets a sentence about what to do next. The
 * point of the typed envelope is that the explorer explains the cause; a raw
 * driver message would leave the reader guessing.
 */
const LANE_COPY: Record<DatabaseErrorCode, LaneCopy> = {
	no_sql_access: {
		title: "No database driver to read",
		body: "This app passed an adapter factory to createSenly({ database }), so Senly holds a factory and not a driver. Nothing the explorer can run a query through survives the boot.",
	},
	unsupported_dialect: {
		title: "Unsupported database",
		body: "The explorer reads Postgres today. The driver this app booted with is a different engine, so schema and row reads are turned off rather than guessed at.",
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
		title: "The lane refused this query",
		body: "The connector rejected the request before it reached the database. Clear the filters and sort to get back to a plain page.",
	},
	timeout: {
		title: "The query timed out",
		body: "The statement ran longer than the lane allows. Narrow it with a filter, drop the sort, or use a smaller page size.",
	},
	query_failed: {
		title: "The database rejected the query",
		body: "The statement reached the database and came back as an error. The message below is the database's own.",
	},
	too_many_statements: {
		title: "Too many statements in one run",
		body: "The console runs a bounded number of statements per run, so one pasted file cannot hold a connection for minutes. Split the document and run it in parts.",
	},
	// The confirm sheet owns this code's normal reply — a preview-carrying
	// rejection opens the sheet, not the panel (confirm.tsx). This entry is
	// the fallback for a reply with no preview to show, which is a
	// connector from another build talking to this page.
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
		title: "This connector is read-only",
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

/** The `database` values that keep raw reads possible, as passed to createSenly. */
const READABLE_DRIVERS = [
	"database: new Pool({ connectionString })",
	'database: { db: kyselyInstance, type: "postgres" }',
	'database: { dialect: new PostgresDialect({ pool }), type: "postgres" }',
];

const CONNECTOR_COPY: Record<string, LaneCopy> = {
	unreachable: {
		title: "The connector stopped answering",
		body: "Nothing is listening where the pairing points. Restart the app with SENLY_STUDIO=1 and open the pairing link it prints.",
	},
	unauthorized: {
		title: "The pairing token is stale",
		body: "The connector rotates its token every run. Open the pairing link the current run printed.",
	},
	forbidden: {
		title: "This origin is not allowed",
		body: "The connector refused this page's origin. Open Studio from the URL the connector printed.",
	},
	protocol: {
		title: "Unexpected connector response",
		body: "The connector answered with something the database lane does not understand. It is likely a version mismatch between the app's Senly and this Studio build.",
	},
};

/**
 * A lane error the console produced rather than the explorer.
 *
 * The two surfaces read `invalid_query` differently. In the explorer it is
 * a filter or sort the reader can clear, and the lane's sentence describes
 * a query string the reader never saw; in the console the reader typed the
 * statement, so the lane's sentence — that the draft is longer than the
 * console accepts, or which run is already in flight — is the answer. The
 * console's results panel passes this error and nothing else, so the
 * surface travels on the error's type.
 */
export class ConsoleLaneError extends DatabaseLaneError {}

/**
 * The error a console run hands its results panel.
 *
 * A lane error is retyped so the panel reads it as the console's rather than
 * the explorer's; every other rejection travels as itself. Nothing is
 * dropped here: a run that failed at the connector — nothing listening, a
 * stale token, a refused origin, an answer this build cannot read — has no
 * other surface, because the app-wide mutation toast is off for a run
 * (`meta.surface` in lib/queries.ts). Answering `null` for those left the
 * reader looking at the idle sentence after a run that never happened.
 */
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

/** Only where the console's reading of a code differs from the explorer's. */
const CONSOLE_COPY: Partial<Record<DatabaseErrorCode, LaneCopy>> = {
	invalid_query: {
		title: "The lane refused this query",
		body: "The connector rejected the run before it reached the database. Its own reason is below.",
	},
	// The lane's sentence below is true for the explorer, which only ever
	// reads. A cancelled console document may hold confirmed writes, and a
	// write stopped mid-document leaves the statements before it applied —
	// saying "nothing partial was left behind" there would be a lie.
	cancelled: {
		title: "Run cancelled",
		body: "The run stopped where it stood. Reads roll back with the run's own transaction; write statements that had already applied stay applied — the results and the connector's journal say how far it got.",
	},
};

const explain = (error: Error): LaneCopy => {
	if (error instanceof ConsoleLaneError)
		return CONSOLE_COPY[error.code] ?? LANE_COPY[error.code];
	if (error instanceof DatabaseLaneError) return LANE_COPY[error.code];
	if (error instanceof ConnectorError) {
		return (
			CONNECTOR_COPY[error.kind] ?? {
				title: "The connector failed",
				body: error.message,
			}
		);
	}
	return { title: "Something went wrong", body: error.message };
};

export const DatabaseErrorPanel = ({
	error,
	onRetry,
	actions,
	children,
}: {
	error: Error;
	onRetry?: () => void;
	/** Buttons that fix the cause; they share one row with "Try again". */
	actions?: ReactNode;
	children?: ReactNode;
}): ReactElement => {
	const copy = explain(error);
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

				{/* `write_statement`'s message is the part that names which
			    statement, and `too_many_statements` names how many were
			    found, so both show the lane's own sentence too. The console
			    adds `invalid_query`: there the message is about the
			    statement the reader just typed, and the copy above has no
			    filters to send them back to. `schema_drift` joins for the
			    opposite reason: the title can name only one of its two
			    cases, and the lane's sentence is what says which — a cold
			    lane never previewed a schema for anything to have moved. */}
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
