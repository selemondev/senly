import type { ReactElement, ReactNode } from "react";

import { TimeCell } from "./time-cell";

/** A card's label-value grid; `auto-fill` keeps empty tracks, so every card on a page shares column edges. */
export const FieldGrid = ({
	children,
}: {
	children: ReactNode;
}): ReactElement => <div className="domain-fields">{children}</div>;

/** A titled group of fields inside a card (the payment intent's M-Pesa). */
export const FieldGroup = ({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}): ReactElement => (
	<>
		<h3 className="domain-card__subtitle">{title}</h3>
		<FieldGrid>{children}</FieldGrid>
	</>
);

export type FieldProps = {
	label: string;
	/** `null`, `undefined` or `""` read as a muted "—". */
	value: ReactNode;
	/** Ids, keys and URLs: mono, never translated. */
	mono?: boolean;
	/** One line with an ellipsis; pass the whole value as `title`. */
	truncate?: boolean;
	title?: string | undefined;
	span?: "full";
	/** Lifecycle stamps and inapplicable facts leave the grid instead. */
	hideWhenNull?: boolean;
};

export const Field = ({
	label,
	value,
	mono = false,
	truncate = false,
	title,
	span,
	hideWhenNull = false,
}: FieldProps): ReactElement | null => {
	const empty = value === null || value === undefined || value === "";
	if (empty && hideWhenNull) return null;
	const classes = ["domain-field__value"];
	if (empty) classes.push("domain-field__value--empty");
	if (!empty && mono) classes.push("domain-field__value--mono");
	if (!empty && truncate) classes.push("domain-field__value--truncate");
	return (
		<div
			className={
				span === "full" ? "domain-field domain-field--full" : "domain-field"
			}
		>
			<span className="domain-field__label">{label}</span>
			<div
				className={classes.join(" ")}
				title={empty ? undefined : title}
				translate={mono && !empty ? "no" : undefined}
			>
				{empty ? "—" : value}
			</div>
		</div>
	);
};

/** A field's timestamp in the list format, the full instant in its title. */
export const timeValue = (iso: string | null): ReactElement | null =>
	iso === null ? null : <TimeCell iso={iso} />;
