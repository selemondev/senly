import { buttonVariants } from "@senly/ui/react/button";
import { Link, useNavigate } from "@tanstack/react-router";
import { Database } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import { physicalId } from "../lib/detail-copy";
import { DETAIL_LABELS } from "../lib/detail-vocabulary";
import { encodeFilter, initialTableSearch } from "../routes/database/search";
import type { TableSearch } from "../routes/database/search";
import { useRegisterActions } from "../shell/action-registry";
import type { StudioAction } from "../shell/action-registry";
import type { DetailMenuItem } from "./detail-actions";

export const databaseRowSearch = (id: string, column = "id"): TableSearch => ({
	...initialTableSearch("public"),
	filter: [encodeFilter({ column, operator: "eq", value: physicalId(id) })],
});

export const OpenInDatabaseLink = ({
	table,
	id,
	column,
}: {
	table: string;
	id: string;
	column?: string;
}): ReactElement => (
	<Link
		to="/database/$table"
		params={{ table }}
		search={databaseRowSearch(id, column)}
		className={buttonVariants({ variant: "ghost", size: "xs" })}
	>
		<Database aria-hidden="true" />
		{DETAIL_LABELS.openInDatabase}
	</Link>
);

export const openInDatabaseMenuItem = ({
	table,
	id,
	column,
}: {
	table: string;
	id: string;
	column?: string;
}): DetailMenuItem => ({
	id: "database",
	label: DETAIL_LABELS.openInDatabase,
	render: (
		<Link
			to="/database/$table"
			params={{ table }}
			search={databaseRowSearch(id, column)}
		/>
	),
});

export const useOpenInDatabaseAction = ({
	table,
	id,
	enabled,
}: {
	table: string;
	id: string;
	enabled: boolean;
}): void => {
	const navigate = useNavigate();
	const actions = useMemo<StudioAction[]>(
		() =>
			enabled
				? [
						{
							id: `${table}.database`,
							label: DETAIL_LABELS.openInDatabase,
							group: "This page",
							keywords: ["table", "row", table],
							run: () => {
								void navigate({
									to: "/database/$table",
									params: { table },
									search: databaseRowSearch(id),
								});
							},
						},
					]
				: [],
		[enabled, navigate, table, id],
	);
	useRegisterActions(actions);
};
