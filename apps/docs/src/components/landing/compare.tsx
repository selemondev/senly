import {
	COMPARE,
	type CompareColumn,
	type CompareColumnId,
} from "./compare-data";
import { ChapterHeader } from "./kit";
import { cn } from "./kit/cn";

const HIGHLIGHT: CompareColumnId = "senly";

/* The Senly column is one block of the brand colour, built from its cells. */
const SURFACE =
	"border-x border-brand-deep bg-brand-deep font-medium text-white";

function CompareTable({ columns }: { columns: CompareColumn[] }) {
	const last = COMPARE.rows.length - 1;
	return (
		<table className="hidden w-full table-fixed border-separate border-spacing-0 text-sm whitespace-nowrap lg:table">
			<caption className="sr-only">{COMPARE.title}</caption>
			<colgroup>
				<col className="w-[28%]" />
				{columns.map((column) => (
					<col key={column.id} />
				))}
			</colgroup>
			<thead>
				<tr>
					<td className="border-b border-fd-border" />
					{columns.map((column) => {
						const highlight = column.id === HIGHLIGHT;
						return (
							<th
								key={column.id}
								scope="col"
								className={cn(
									"px-4 pt-6 pb-5 text-left align-bottom font-medium",
									highlight
										? cn(SURFACE, "rounded-t-2xl border-y border-b-white/20")
										: "border-b border-fd-border text-fd-muted-foreground",
								)}
							>
								{column.label}
							</th>
						);
					})}
				</tr>
			</thead>
			<tbody>
				{COMPARE.rows.map((row, index) => (
					<tr key={row.label}>
						<th
							scope="row"
							className={cn(
								"py-4 pr-6 text-left align-top leading-5 font-normal text-fd-foreground",
								index !== last && "border-b border-fd-border",
							)}
						>
							{row.label}
						</th>
						{columns.map((column) => {
							const highlight = column.id === HIGHLIGHT;
							return (
								<td
									key={column.id}
									className={cn(
										"px-4 py-4 text-left align-top leading-5",
										highlight
											? cn(
													SURFACE,
													"border-b",
													index === last
														? "rounded-b-2xl"
														: "border-b-white/20",
												)
											: cn(
													"text-fd-muted-foreground",
													index !== last && "border-b border-fd-border",
												),
									)}
								>
									{row.values[column.id]}
								</td>
							);
						})}
					</tr>
				))}
			</tbody>
		</table>
	);
}

function CompareCards({ columns }: { columns: CompareColumn[] }) {
	return (
		<ul className="flex flex-col gap-3 whitespace-nowrap lg:hidden">
			{columns.map((column) => {
				const highlight = column.id === HIGHLIGHT;
				return (
					<li
						key={column.id}
						className={cn(
							"min-w-0 rounded-2xl border px-5 pt-5 pb-2",
							highlight
								? "border-brand-deep bg-brand-deep text-white"
								: "border-fd-border text-fd-foreground",
						)}
					>
						<h3 className="flex h-6 items-center font-sans text-base font-medium">
							{column.label}
						</h3>
						<dl className="mt-2">
							{COMPARE.rows.map((row, index) => (
								<div
									key={row.label}
									className={cn(
										"flex flex-col gap-1 py-3",
										index > 0 && "border-t",
										highlight ? "border-white/20" : "border-fd-border",
									)}
								>
									<dt className="text-sm leading-5">{row.label}</dt>
									<dd
										className={cn(
											"text-sm leading-5",
											highlight ? "font-medium" : "text-fd-muted-foreground",
										)}
									>
										{row.values[column.id]}
									</dd>
								</div>
							))}
						</dl>
					</li>
				);
			})}
		</ul>
	);
}

export function Compare() {
	return (
		<section
			id="compare"
			aria-labelledby="compare-title"
			className="scroll-mt-16 py-12 md:py-24"
		>
			<div className="mx-auto flex w-full max-w-7xl flex-col gap-8 md:gap-12">
				<ChapterHeader
					id="compare"
					label={COMPARE.eyebrow}
					title={COMPARE.title}
					lede={COMPARE.lede}
					action={COMPARE.action}
				/>
				<CompareTable columns={COMPARE.columns} />
				<CompareCards columns={COMPARE.columns} />
			</div>
		</section>
	);
}
