import { Button } from "@senly/ui/button";
import { Kbd } from "@senly/ui/kbd";
import { Link } from "@tanstack/react-router";
import { PanelLeft, Table2 } from "lucide-react";
import { useContext } from "react";
import type { ReactElement } from "react";

import { useSchemaSnapshot } from "../../lib/queries";
import { useDatabaseClient } from "./client";

import "./database.css";
import { LeftPanelContext } from "./panel";
import { initialTableSearch } from "./search";

const SUGGESTION_LIMIT = 6;

export const DatabaseIndexPage = (): ReactElement => {
	const client = useDatabaseClient();
	const snapshot = useSchemaSnapshot(client);
	const tables = snapshot.data?.tables ?? [];
	const panel = useContext(LeftPanelContext);
	// The Senly-owned tables are what a Senly developer opens first; the host
	// app's own tables are one click away in the sidebar either way.
	const suggestions = tables
		.filter((table) => table.senlyOwned)
		.slice(0, SUGGESTION_LIMIT);

	return (
		<div className="db-blank">
			<Table2 size={22} aria-hidden="true" className="db-blank__icon" />
			<h1 className="db-blank__title" tabIndex={-1}>
				Pick a table
			</h1>
			<p className="db-blank__body">
				{snapshot.isPending
					? "Reading the schema from the connector…"
					: `${tables.length === 1 ? "1 table" : `${tables.length} tables`} in this database${
							snapshot.data === undefined
								? ""
								: ` (${snapshot.data.dialect}${snapshot.data.readOnly ? ", read-only" : ""})`
						}. Choose one from the table list, or press `}
				{snapshot.isPending ? null : <Kbd>/</Kbd>}
				{snapshot.isPending ? null : " to filter them."}
			</p>

			{/* A folded list — a narrow shell always starts that way — has no
			    other way back on this page: the toolbar that owns the toggle
			    only exists once a table is open. */}
			{panel.collapsed ? (
				<Button
					variant="outline"
					size="sm"
					className="db-blank__action"
					onClick={panel.toggle}
				>
					<PanelLeft aria-hidden="true" data-icon="inline-start" />
					Show table list
				</Button>
			) : null}

			{suggestions.length === 0 ? null : (
				<ul className="db-blank__links">
					{suggestions.map((table) => (
						<li key={`${table.schema}.${table.name}`}>
							<Link
								to="/database/$table"
								params={{ table: table.name }}
								search={initialTableSearch(table.schema)}
								className="db-blank__link"
							>
								<span translate="no">{table.name}</span>
							</Link>
						</li>
					))}
				</ul>
			)}
		</div>
	);
};
