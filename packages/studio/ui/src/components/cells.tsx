import { Button } from "@senly/ui/react/button";
import { useCopy } from "@senly/ui/react/copy-button";
import { Link } from "@tanstack/react-router";
import type { LinkProps } from "@tanstack/react-router";
import type { ReactElement } from "react";

import { formatMoneyCompact, moneyTitle, shortId } from "../lib/domain-format";

const COUNT = new Intl.NumberFormat("en-US");

export const EmptyCell = (): ReactElement => (
	<span className="domain-cell__empty">—</span>
);

export const TextCell = ({
	value,
	clip = false,
	identifier = false,
}: {
	value: string | null | undefined;
	clip?: boolean;
	identifier?: boolean;
}): ReactElement => {
	if (value === null || value === undefined || value === "") {
		return <EmptyCell />;
	}
	const translate = identifier ? "no" : undefined;
	return clip ? (
		<span className="domain-cell__clip" title={value} translate={translate}>
			{value}
		</span>
	) : (
		<span translate={translate}>{value}</span>
	);
};

export const IdCell = ({
	value,
	subject = "ID",
	shorten = shortId,
}: {
	value: string | null | undefined;
	subject?: string;
	shorten?: (id: string) => string;
}): ReactElement => {
	const copy = useCopy();
	if (value === null || value === undefined || value === "") {
		return <EmptyCell />;
	}
	return (
		<Button
			variant="ghost"
			size="xs"
			className="domain-id"
			title={value}
			aria-label={`Copy ${subject} ${value}`}
			translate="no"
			onClick={() => copy({ text: value, subject })}
		>
			<span className="domain-id__text">{shorten(value)}</span>
		</Button>
	);
};

export const MoneyCell = ({
	amount,
	currency,
	outgoing = false,
}: {
	amount: number | null | undefined;
	currency: string | null | undefined;
	outgoing?: boolean;
}): ReactElement => {
	if (
		amount === null ||
		amount === undefined ||
		currency === null ||
		currency === undefined
	) {
		return <EmptyCell />;
	}
	const shown = outgoing && amount !== 0 ? -Math.abs(amount) : amount;
	return (
		<span className="domain-money" title={moneyTitle(amount, currency)}>
			{formatMoneyCompact(shown, currency).replace("\u00a0", " ")}
		</span>
	);
};

export const CountCell = ({
	value,
}: {
	value: number | null | undefined;
}): ReactElement =>
	value === null || value === undefined ? (
		<EmptyCell />
	) : (
		<span>{COUNT.format(value)}</span>
	);

export const LinkedRecordCell = ({
	link,
	id,
	label,
	deleted = false,
}: {
	link: LinkProps;
	id: string | null | undefined;
	label?: string | null | undefined;
	deleted?: boolean;
}): ReactElement => {
	if (id === null || id === undefined || id === "") return <EmptyCell />;
	const named = label !== null && label !== undefined && label !== "";
	if (deleted) {
		return (
			<span className="domain-row-link domain-row-link--deleted" title={id}>
				<span className="domain-row-link__id" translate="no">
					{shortId(id)}
				</span>
			</span>
		);
	}
	return (
		<Link {...link} className="domain-row-link" title={id}>
			{named ? (
				<span className="domain-cell__clip">{label}</span>
			) : (
				<span className="domain-row-link__id" translate="no">
					{shortId(id)}
				</span>
			)}
		</Link>
	);
};
