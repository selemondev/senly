import type { CSSProperties } from "react";

import { cn } from "../kit/cn";
import { raised } from "./shared";

import "./database.css";

interface RowStyle extends CSSProperties {
	"--pf-database-row": number;
}

const columns = [
	{ name: "id", postgres: "uuid", mysql: "varchar(36)", key: true },
	{ name: "email", postgres: "varchar(255)", mysql: "varchar(255)" },
	{ name: "name", postgres: "varchar(255)", mysql: "varchar(255)" },
	{ name: "phone", postgres: "varchar(32)", mysql: "varchar(32)" },
	{ name: "currency", postgres: "char(3)", mysql: "char(3)" },
	{ name: "balance", postgres: "bigint", mysql: "bigint" },
	{ name: "tax_exempt", postgres: "boolean", mysql: "tinyint(1)" },
	{ name: "payment_method_id", postgres: "uuid", mysql: "varchar(36)" },
	{ name: "metadata", postgres: "jsonb", mysql: "json" },
	{ name: "created_at", postgres: "timestamptz", mysql: "datetime(6)" },
	{ name: "updated_at", postgres: "timestamptz", mysql: "datetime(6)" },
	{ name: "deleted_at", postgres: "timestamptz", mysql: "datetime(6)" },
];

export function SchemaArt() {
	return (
		<div className="flex w-full flex-1 items-start justify-center px-7 pt-2 lg:px-8">
			<div
				className={cn(
					raised,
					"h-fit w-full max-w-xs rounded-xl [mask-image:linear-gradient(to_bottom,black_70%,transparent)]",
				)}
			>
				<div className="flex items-center justify-between gap-3 border-b border-fd-border py-2 pr-2 pl-4">
					<span className="font-mono text-xs font-medium text-fd-foreground">
						customers
					</span>
					<span className="flex rounded-lg border border-fd-border p-0.5 text-[10px]">
						<span className="grid grid-flow-col overflow-hidden rounded-md">
							<span
								data-pf-anim=""
								className="pf-database__indicator col-start-1 row-start-1 rounded-md bg-fd-foreground/[0.06]"
							/>
							<span
								data-pf-anim=""
								className="pf-database__segment-postgres relative col-start-1 row-start-1 px-2 py-0.5 text-fd-foreground"
							>
								Postgres
							</span>
							<span
								data-pf-anim=""
								className="pf-database__segment-mysql relative col-start-2 row-start-1 px-2 py-0.5 text-fd-muted-foreground"
							>
								MySQL
							</span>
						</span>
					</span>
				</div>
				<ul className="flex flex-col gap-2.5 px-4 py-3.5">
					{columns.map((column, row) => {
						const style: RowStyle = { "--pf-database-row": row };
						return (
							<li
								key={column.name}
								className="flex items-center justify-between gap-3 font-mono text-[11px]"
								style={style}
							>
								<span className="flex items-center gap-2 text-fd-foreground">
									<span
										className={cn(
											"size-1.5 rounded-full",
											column.key ? "bg-brand" : "bg-fd-foreground/15",
										)}
									/>
									{column.name}
								</span>
								{column.postgres === column.mysql ? (
									<span className="text-fd-muted-foreground">
										{column.postgres}
									</span>
								) : (
									<span className="grid justify-items-end text-fd-muted-foreground">
										<span
											data-pf-anim=""
											className="pf-database__type-postgres col-start-1 row-start-1"
										>
											{column.postgres}
										</span>
										<span
											data-pf-anim=""
											className="pf-database__type-mysql col-start-1 row-start-1"
										>
											{column.mysql}
										</span>
									</span>
								)}
							</li>
						);
					})}
				</ul>
			</div>
		</div>
	);
}
