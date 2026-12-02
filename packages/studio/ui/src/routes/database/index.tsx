import { Button } from "@senly/ui/react/button";
import { Kbd } from "@senly/ui/react/kbd";
import { Link } from "@tanstack/react-router";
import { PanelLeft, Table2 } from "lucide-react";
import { useContext } from "react";
import type { ReactElement } from "react";

import { useSchemaSnapshot } from "../../lib/queries";
import { useDatabaseClient } from "./client";
import { LeftPanelContext } from "./panel";
import { initialTableSearch } from "./search";

import "../domain.css";
import "./database.css";

const SUGGESTION_LIMIT = 6;

const ROW_COUNT = new Intl.NumberFormat(undefined, {
	notation: "compact",
	maximumFractionDigits: 1,
});

export const DatabaseIndexPage = (): ReactElement => {
	const client = useDatabaseClient();
	const snapshot = useSchemaSnapshot(client);
	const tables = snapshot.data?.tables ?? [];
	const panel = useContext(LeftPanelContext);
	const suggestions = tables
		.filter((table) => (table.approximateRowCount ?? 0) > 0)
		.sort((a, b) => (b.approximateRowCount ?? 0) - (a.approximateRowCount ?? 0))
		.slice(0, SUGGESTION_LIMIT);

	return (
		<div className="db-blank">
			<span className="domain-empty__icon" aria-hidden="true">
				<Table2 />
			</span>
			<h1 className="db-blank__title" tabIndex={-1}>
				Database
			</h1>
			<p className="db-blank__body">
				{snapshot.isPending ? (
					"Reading the schema from the connector…"
				) : (
					<>
						{`${tables.length === 1 ? "1 table" : `${tables.length} tables`} in this database${
							snapshot.data === undefined
								? ""
								: ` (${snapshot.data.dialect}${snapshot.data.readOnly ? ", read-only" : ""})`
						}. Pick one from the table list`}
						<span className="studio-shortcut">
							, or press <Kbd>/</Kbd> to filter them
						</span>
						.
					</>
				)}
			</p>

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
				<section className="db-blank__suggestions" aria-labelledby="db-largest">
					<h2 id="db-largest" className="db-blank__label">
						Largest tables
					</h2>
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
									<span className="db-blank__count">
										{ROW_COUNT.format(table.approximateRowCount ?? 0)}
									</span>
								</Link>
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
};
