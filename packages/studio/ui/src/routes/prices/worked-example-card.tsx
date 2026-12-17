import { Input } from "@senly/ui/react/input";
import { useId, useState } from "react";
import type { ReactElement } from "react";

import type {
	PriceFull,
	PriceTier,
} from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedCard } from "../../components/related-cards";
import { formatMoney } from "../../lib/domain-format";
import { keepNumberText } from "../../lib/number-text";
import { defaultExampleQuantity, workedExample } from "./worked-example";
import type { ExampleStep } from "./worked-example";

import "./prices.css";

const COUNT = new Intl.NumberFormat("en-US");

const stepColumns = (
	currency: string,
	graduated: boolean,
): ReadonlyArray<DomainColumn<ExampleStep>> => [
	{
		id: "range",
		header: graduated ? "Tier" : "Applies to",
		kind: "text",
		priority: 1,
		cell: (step) => step.range,
	},
	{
		id: "units",
		header: "Units",
		kind: "count",
		priority: 1,
		cell: (step) => COUNT.format(step.units),
	},
	{
		id: "rate",
		header: "Per unit",
		kind: "money",
		priority: 2,
		cell: (step) => formatMoney(step.unitAmount, currency),
	},
	{
		id: "flat",
		header: "Flat fee",
		kind: "money",
		priority: 3,
		cell: (step) =>
			step.flatAmount === 0 ? (
				<span className="domain-cell--muted">—</span>
			) : (
				formatMoney(step.flatAmount, currency)
			),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (step) => formatMoney(step.amount, currency),
	},
];

export const PriceWorkedExample = ({
	price,
	tiers,
}: {
	price: PriceFull;
	tiers: ReadonlyArray<PriceTier>;
}): ReactElement => {
	const inputId = useId();
	const [text, setText] = useState(() =>
		String(defaultExampleQuantity(price, tiers)),
	);
	const quantity = /^\d+$/u.test(text) ? Number(text) : Number.NaN;
	const example = workedExample(price, tiers, quantity);
	const graduated = price.model === "TIERED";
	const summary =
		example === null
			? "Units must be a whole number, 1 or more."
			: example.kind === "uncovered"
				? `${COUNT.format(example.quantity)} units: past the last tier`
				: `${COUNT.format(example.quantity)} ${example.quantity === 1 ? "unit" : "units"}: ${formatMoney(example.total, price.currency)}`;

	return (
		<RelatedCard
			title="Worked example"
			columns={stepColumns(price.currency, graduated)}
			rows={example?.kind === "priced" ? example.steps : []}
			empty="No quantity."
			summary={<span id={`${inputId}-summary`}>{summary}</span>}
			actions={
				<label className="price-example__field" htmlFor={inputId}>
					<span className="price-example__label">Units</span>
					<Input
						id={inputId}
						className="price-example__input"
						inputMode="numeric"
						autoComplete="off"
						spellCheck={false}
						value={text}
						aria-invalid={example === null}
						aria-describedby={`${inputId}-summary`}
						onChange={(event) => setText(keepNumberText(event.target))}
					/>
				</label>
			}
		/>
	);
};
