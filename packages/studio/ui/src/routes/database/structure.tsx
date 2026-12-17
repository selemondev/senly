import { Badge } from "@senly/ui/react/badge";
import { buttonVariants } from "@senly/ui/react/button";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/react/table";
import { Link } from "@tanstack/react-router";
import { ArrowRight, KeyRound } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type { TableMeta } from "../../../../src/lanes/database/contract";
import { columnType } from "./column-type";

const Flags = ({
	column,
}: {
	column: TableMeta["columns"][number];
}): ReactElement => (
	<span className="db-structure__flags">
		{column.isPrimaryKey ? (
			<Badge variant="secondary">
				<KeyRound data-icon="inline-start" aria-hidden="true" />
				pk
			</Badge>
		) : null}
		{column.isUnique && !column.isPrimaryKey ? (
			<Badge variant="outline">unique</Badge>
		) : null}
		{column.isGenerated ? <Badge variant="outline">generated</Badge> : null}
		{column.enumValues === null ? null : (
			<Badge variant="outline" title={column.enumValues.join(", ")}>
				enum
			</Badge>
		)}
	</span>
);

const Section = ({
	title,
	count,
	children,
}: {
	title: string;
	count: number;
	children: ReactNode;
}): ReactElement => (
	<section className="db-structure__section">
		<header className="db-structure__section-head">
			<h2 className="db-structure__section-title">{title}</h2>
			<span className="db-structure__section-count">{count}</span>
		</header>
		{children}
	</section>
);

export const StructureView = ({ meta }: { meta: TableMeta }): ReactElement => (
	<div className="db-structure">
		<div>
			<Link
				className={buttonVariants({ variant: "outline", size: "sm" })}
				to="/database/schema/map"
				search={{ schema: meta.schema, focus: meta.name }}
			>
				View schema diagram
			</Link>
		</div>
		<Section title="Columns" count={meta.columns.length}>
			<Table className="db-structure__table" data-section="columns">
				<TableHeader>
					<TableRow>
						<TableHead>Name</TableHead>
						<TableHead>Type</TableHead>
						<TableHead>Nullable</TableHead>
						<TableHead>Default</TableHead>
						<TableHead>Attributes</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{meta.columns.map((column) => (
						<TableRow key={column.name}>
							<TableCell>
								<span
									className="db-structure__name"
									title={column.name}
									translate="no"
								>
									{column.name}
								</span>
							</TableCell>
							<TableCell>
								<span className="db-structure__type">{columnType(column)}</span>
							</TableCell>
							<TableCell>
								<span className="db-structure__muted">
									{column.nullable ? "nullable" : "not null"}
								</span>
							</TableCell>
							<TableCell>
								<span
									className="db-structure__default"
									title={column.defaultExpression ?? undefined}
								>
									{column.defaultExpression === null
										? column.hasDefault
											? "yes"
											: "—"
										: column.defaultExpression}
								</span>
							</TableCell>
							<TableCell>
								<Flags column={column} />
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</Section>

		<Section title="Indexes" count={meta.indexes.length}>
			{meta.indexes.length === 0 ? (
				<p className="db-structure__empty">This table has no indexes.</p>
			) : (
				<Table className="db-structure__table" data-section="indexes">
					<TableHeader>
						<TableRow>
							<TableHead>Name</TableHead>
							<TableHead>Columns</TableHead>
							<TableHead>Unique</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{meta.indexes.map((index) => (
							<TableRow key={index.name}>
								<TableCell>
									<span
										className="db-structure__name"
										title={index.name}
										translate="no"
									>
										{index.name}
									</span>
								</TableCell>
								<TableCell>
									<span className="db-structure__type">
										{index.columns.join(", ")}
									</span>
								</TableCell>
								<TableCell>
									<span className="db-structure__muted">
										{index.unique ? "unique" : "—"}
									</span>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
		</Section>

		<Section title="Foreign keys" count={meta.foreignKeys.length}>
			{meta.foreignKeys.length === 0 ? (
				<p className="db-structure__empty">
					This table references no other table.
				</p>
			) : (
				<Table className="db-structure__table" data-section="keys">
					<TableHeader>
						<TableRow>
							<TableHead>Name</TableHead>
							<TableHead>References</TableHead>
							<TableHead>On delete</TableHead>
							<TableHead>On update</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{meta.foreignKeys.map((key) => (
							<TableRow key={key.name}>
								<TableCell>
									<span
										className="db-structure__name"
										title={key.name}
										translate="no"
									>
										{key.name}
									</span>
								</TableCell>
								<TableCell>
									<span className="db-structure__reference">
										<span className="db-structure__type">
											{key.columns.join(", ")}
										</span>
										<ArrowRight
											aria-hidden="true"
											className="db-structure__arrow"
										/>
										<span className="db-structure__type">
											{key.referencedTable}.{key.referencedColumns.join(", ")}
										</span>
									</span>
								</TableCell>
								<TableCell>
									<span className="db-structure__muted">
										{key.onDelete ?? "—"}
									</span>
								</TableCell>
								<TableCell>
									<span className="db-structure__muted">
										{key.onUpdate ?? "—"}
									</span>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
		</Section>
	</div>
);
