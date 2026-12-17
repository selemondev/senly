import { Badge } from "@senly/ui/react/badge";
import { Button, buttonVariants } from "@senly/ui/react/button";
import { Checkbox } from "@senly/ui/react/checkbox";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
	ArrowLeft,
	ArrowRight,
	PanelLeft,
	PanelLeftClose,
	Table2,
} from "lucide-react";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { TableMeta } from "../../../../src/lanes/database/contract";
import { useSchemaSnapshot } from "../../lib/queries";
import { useDatabaseClient } from "./client";
import { columnType } from "./column-type";
import { LeftPanelContext } from "./panel";
import { diagramTable, relationships } from "./relationships";
import { initialTableSearch } from "./search";

import "./diagram.css";

const route = getRouteApi("/database/schema/map");

const Diagram = ({
	table,
	tables,
	keysOnly,
}: {
	table: TableMeta;
	tables: TableMeta[];
	keysOnly: boolean;
}): ReactElement => {
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		heading.current?.focus({ preventScroll: true });
	}, []);
	const edges = useMemo(() => relationships(tables, table), [tables, table]);
	const linked = new Set(
		edges.flatMap(({ incoming, key }) =>
			incoming ? key.referencedColumns : key.columns,
		),
	);
	const [highlight, setHighlight] = useState<string[]>([]);
	const foreign = new Set(table.foreignKeys.flatMap((key) => key.columns));
	return (
		<div
			className="schema-scroll"
			tabIndex={0}
			role="region"
			aria-label="Schema diagram"
		>
			<div className="schema-map">
				<section className="schema-node" data-compact={keysOnly}>
					<header>
						<Table2 size={16} aria-hidden="true" />
						<h2 ref={heading} tabIndex={-1} translate="no">
							{table.schema}.{table.name}
						</h2>
					</header>
					<dl>
						{table.columns
							.filter(
								(column) =>
									!keysOnly || column.isPrimaryKey || linked.has(column.name),
							)
							.map((column) => (
								<div
									key={column.name}
									data-highlight={highlight.includes(column.name)}
								>
									<dt>
										<span translate="no">{column.name}</span>
										{column.isPrimaryKey ? (
											<Badge variant="secondary" title="Primary key">
												PK
											</Badge>
										) : null}
										{foreign.has(column.name) ? (
											<Badge variant="outline" title="Foreign key">
												FK
											</Badge>
										) : null}
									</dt>
									<dd translate="no">{columnType(column)}</dd>
								</div>
							))}
					</dl>
				</section>
				{edges.length === 0 ? (
					<p>No foreign keys link this table.</p>
				) : (
					<ul className="schema-edges">
						{edges.map(({ key, incoming, other }) => {
							const local = incoming ? key.referencedColumns : key.columns;
							const remote = incoming ? key.columns : key.referencedColumns;
							const name =
								other === undefined
									? key.referencedTable
									: other.schema === table.schema
										? other.name
										: `${other.schema}.${other.name}`;
							const Arrow = incoming ? ArrowLeft : ArrowRight;
							return (
								<li
									key={JSON.stringify([
										other?.schema,
										other?.name,
										key.name,
										incoming,
									])}
									onMouseEnter={() => setHighlight(local)}
									onMouseLeave={() => setHighlight([])}
									onFocus={() => setHighlight(local)}
									onBlur={() => setHighlight([])}
								>
									<div className="schema-edge">
										<header>
											<span>{incoming ? "Referenced by" : "References"}</span>
											{other === undefined || other === table ? (
												<strong translate="no">{name}</strong>
											) : (
												<Link
													to="/database/schema/map"
													search={{ schema: other.schema, focus: other.name }}
													translate="no"
												>
													{name}
												</Link>
											)}
										</header>
										{local.map((column, index) => (
											<div
												key={column}
												className="schema-pair"
												title={key.name}
											>
												<span translate="no">{column}</span>
												<Arrow size={16} aria-hidden="true" />
												<span translate="no">{remote[index]}</span>
											</div>
										))}
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</div>
		</div>
	);
};

export const DiagramPage = (): ReactElement => {
	const { schema, focus } = route.useSearch();
	const snapshot = useSchemaSnapshot(useDatabaseClient());
	const panel = useContext(LeftPanelContext);
	const tables = snapshot.data?.tables ?? [];
	const table = diagramTable(tables, schema, focus);
	const [keysOnly, setKeysOnly] = useState(false);
	const hasKeys =
		table !== undefined &&
		(table.primaryKey.length > 0 || table.foreignKeys.length > 0);
	const toggle = panel.collapsed ? "Show table list" : "Hide table list";
	return (
		<>
			<div className="db-toolbar schema-toolbar">
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={toggle}
					title={toggle}
					onClick={panel.toggle}
				>
					{panel.collapsed ? (
						<PanelLeft aria-hidden="true" />
					) : (
						<PanelLeftClose aria-hidden="true" />
					)}
				</Button>
				<h1 tabIndex={-1}>Schema diagram</h1>
				{table === undefined ? null : (
					<Link
						className={buttonVariants({ variant: "outline", size: "sm" })}
						to="/database/schema/canvas"
						search={{ schema: table.schema, focus: table.name }}
					>
						Open canvas
					</Link>
				)}
				{hasKeys ? (
					<label className="schema-keys">
						<Checkbox checked={keysOnly} onCheckedChange={setKeysOnly} />
						Keys only
					</label>
				) : null}
				{table === undefined ? null : (
					<Link
						className={buttonVariants({ variant: "outline", size: "sm" })}
						to="/database/$table"
						params={{ table: table.name }}
						search={{ ...initialTableSearch(table.schema), view: "structure" }}
					>
						View structure
					</Link>
				)}
			</div>
			{table === undefined ? (
				<p className="schema-empty" role="status">
					{snapshot.isPending
						? "Reading schema…"
						: focus === undefined
							? "No tables in this schema."
							: "Table unavailable. Select another table."}
				</p>
			) : (
				<Diagram
					key={JSON.stringify([table.schema, table.name])}
					table={table}
					tables={tables}
					keysOnly={keysOnly && hasKeys}
				/>
			)}
		</>
	);
};
