import {
	COMPARE,
	type CompareColumn,
	type CompareColumnId,
	type CompareMark,
} from "./compare-data";
import { ChapterHeader } from "./kit";
import { cn } from "./kit/cn";

const MARK_TEXT: Record<CompareMark, string> = {
	yes: "Yes",
	no: "No",
	partial: "Partly",
};

const HIGHLIGHT: CompareColumnId = "senly";

function MarkIcon({
	mark,
	highlight,
}: {
	mark: CompareMark;
	highlight: boolean;
}) {
	return (
		<>
			<svg
				aria-hidden="true"
				viewBox="0 0 16 16"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.75"
				strokeLinecap="round"
				strokeLinejoin="round"
				className={cn(
					"size-4 shrink-0",
					mark === "no"
						? "text-fd-muted-foreground"
						: highlight
							? "text-brand-text"
							: "text-fd-foreground",
				)}
			>
				{mark === "yes" ? <path d="M3.5 8.5l3 3 6-7" /> : null}
				{mark === "no" ? <path d="M4.5 8h7" /> : null}
				{mark === "partial" ? (
					<>
						<circle cx="8" cy="8" r="5.25" />
						<path
							d="M8 2.75a5.25 5.25 0 0 1 0 10.5z"
							fill="currentColor"
							stroke="none"
						/>
					</>
				) : null}
			</svg>
			<span className="sr-only">{MARK_TEXT[mark]}</span>
		</>
	);
}

function CompareTable({ columns }: { columns: CompareColumn[] }) {
	const last = COMPARE.rows.length - 1;
	return (
		<table className="hidden w-full table-fixed border-separate border-spacing-0 text-sm md:table">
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
									"border-b border-fd-border px-4 pt-5 pb-4 text-center align-bottom font-medium text-balance text-fd-foreground",
									highlight &&
										"rounded-t-xl border-t-2 border-t-brand bg-brand/[0.07]",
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
								"py-4 pr-4 text-left align-top font-normal text-pretty text-fd-muted-foreground",
								index !== last && "border-b border-fd-border",
							)}
						>
							{row.label}
						</th>
						{columns.map((column) => {
							const highlight = column.id === HIGHLIGHT;
							const value = row.values[column.id];
							return (
								<td
									key={column.id}
									className={cn(
										"px-4 py-4 text-center align-top",
										index !== last && "border-b border-fd-border",
										highlight && "bg-brand/[0.07]",
										highlight && index === last && "rounded-b-xl",
									)}
								>
									<div className="flex flex-col items-center gap-1.5">
										<MarkIcon mark={value.mark} highlight={highlight} />
										{value.note ? (
											<span className="text-xs leading-snug text-pretty text-fd-muted-foreground">
												{value.note}
											</span>
										) : null}
									</div>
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
		<ul className="flex flex-col gap-3 md:hidden">
			{columns.map((column) => {
				const highlight = column.id === HIGHLIGHT;
				return (
					<li
						key={column.id}
						className={cn(
							"min-w-0 rounded-2xl border border-fd-border px-5 pt-5 pb-2",
							highlight
								? "border-t-2 border-t-brand bg-brand/[0.07]"
								: "bg-fd-card",
						)}
					>
						<h3 className="font-sans text-base font-medium text-fd-foreground">
							{column.label}
						</h3>
						<dl className="mt-2">
							{COMPARE.rows.map((row, index) => {
								const value = row.values[column.id];
								return (
									<div
										key={row.label}
										className={cn(
											"grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3 gap-y-1 py-3",
											index > 0 && "border-t border-fd-border",
										)}
									>
										<dt className="col-start-2 row-start-1 text-sm text-pretty text-fd-muted-foreground">
											{row.label}
										</dt>
										<dd className="col-start-1 row-start-1 flex h-5 items-center">
											<MarkIcon mark={value.mark} highlight={highlight} />
										</dd>
										{value.note ? (
											<dd className="col-start-2 row-start-2 text-xs leading-snug text-pretty text-fd-muted-foreground">
												{value.note}
											</dd>
										) : null}
									</div>
								);
							})}
						</dl>
					</li>
				);
			})}
		</ul>
	);
}

export function Compare() {
	const columns = [
		...COMPARE.columns.filter((column) => column.id === HIGHLIGHT),
		...COMPARE.columns.filter((column) => column.id !== HIGHLIGHT),
	];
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
				<CompareTable columns={columns} />
				<CompareCards columns={columns} />
			</div>
		</section>
	);
}
