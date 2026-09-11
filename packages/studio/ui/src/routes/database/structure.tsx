/**
 * The table's shape, read straight off the schema snapshot the lane already
 * sent for the sidebar — so switching to this view costs no request. Every
 * cell here is a field of `TableMeta`; nothing is inferred or invented, and a
 * column the contract does not carry simply has no column on screen.
 */
import { ArrowRight, KeyRound } from "lucide-react";
import type { ReactElement } from "react";

import type { TableMeta } from "../../../../src/lanes/database/contract";

const Flags = ({
	column,
}: {
	column: TableMeta["columns"][number];
}): ReactElement => (
	<span className="db-structure__flags">
		{column.isPrimaryKey ? (
			<span className="db-structure__flag" data-kind="pk">
				<KeyRound size={10} aria-hidden="true" />
				pk
			</span>
		) : null}
		{column.isUnique && !column.isPrimaryKey ? (
			<span className="db-structure__flag">unique</span>
		) : null}
		{column.isGenerated ? (
			<span className="db-structure__flag">generated</span>
		) : null}
		{column.enumValues === null ? null : (
			<span className="db-structure__flag" title={column.enumValues.join(", ")}>
				enum
			</span>
		)}
	</span>
);

export const StructureView = ({ meta }: { meta: TableMeta }): ReactElement => (
	<div className="db-structure">
		<section className="db-structure__section">
			<header className="db-structure__section-head">
				<h2 className="db-structure__section-title">Columns</h2>
				<span className="db-structure__section-count">
					{meta.columns.length}
				</span>
			</header>

			<div className="db-structure__table" data-section="columns">
				<div className="db-structure__row db-structure__row--head">
					<span>Name</span>
					<span>Type</span>
					<span>Nullable</span>
					<span>Default</span>
					<span>Attributes</span>
				</div>
				{meta.columns.map((column) => (
					<div className="db-structure__row" key={column.name}>
						<span className="db-structure__name">{column.name}</span>
						<span className="db-structure__type">
							{column.dataType}
							{column.maxLength === null ? "" : `(${column.maxLength})`}
						</span>
						<span className="db-structure__muted">
							{column.nullable ? "nullable" : "not null"}
						</span>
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
						<Flags column={column} />
					</div>
				))}
			</div>
		</section>

		<section className="db-structure__section">
			<header className="db-structure__section-head">
				<h2 className="db-structure__section-title">Indexes</h2>
				<span className="db-structure__section-count">
					{meta.indexes.length}
				</span>
			</header>

			{meta.indexes.length === 0 ? (
				<p className="db-structure__empty">This table has no indexes.</p>
			) : (
				<div className="db-structure__table" data-section="indexes">
					<div className="db-structure__row db-structure__row--head">
						<span>Name</span>
						<span>Columns</span>
						<span>Unique</span>
					</div>
					{meta.indexes.map((index) => (
						<div className="db-structure__row" key={index.name}>
							<span className="db-structure__name">{index.name}</span>
							<span className="db-structure__type">
								{index.columns.join(", ")}
							</span>
							<span className="db-structure__muted">
								{index.unique ? "unique" : "—"}
							</span>
						</div>
					))}
				</div>
			)}
		</section>

		<section className="db-structure__section">
			<header className="db-structure__section-head">
				<h2 className="db-structure__section-title">Foreign keys</h2>
				<span className="db-structure__section-count">
					{meta.foreignKeys.length}
				</span>
			</header>

			{meta.foreignKeys.length === 0 ? (
				<p className="db-structure__empty">
					This table references no other table.
				</p>
			) : (
				<div className="db-structure__table" data-section="keys">
					<div className="db-structure__row db-structure__row--head">
						<span>Name</span>
						<span>References</span>
						<span>On delete</span>
						<span>On update</span>
					</div>
					{meta.foreignKeys.map((key) => (
						<div className="db-structure__row" key={key.name}>
							<span className="db-structure__name">{key.name}</span>
							<span className="db-structure__reference">
								<span className="db-structure__type">
									{key.columns.join(", ")}
								</span>
								<ArrowRight
									size={11}
									aria-hidden="true"
									className="db-structure__arrow"
								/>
								<span className="db-structure__type">
									{key.referencedTable}.{key.referencedColumns.join(", ")}
								</span>
							</span>
							<span className="db-structure__muted">{key.onDelete ?? "—"}</span>
							<span className="db-structure__muted">{key.onUpdate ?? "—"}</span>
						</div>
					))}
				</div>
			)}
		</section>
	</div>
);
