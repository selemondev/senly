import type { ReactElement, ReactNode } from "react";

import type { BenefitType } from "../../../../src/lanes/domain/contract";
import { Field, FieldGrid } from "../../components/detail-fields";
import { jsonText } from "../../lib/detail-copy";
import {
	BENEFIT_FIELDS,
	BENEFIT_TYPE_FIELDS,
	GITHUB_PERMISSION_LABELS,
} from "./benefit-form";
import type { BenefitField } from "./benefit-form";

const COUNT = new Intl.NumberFormat("en-US");

/** Identifiers the reader copies into Discord, GitHub, Slack or the app's code. */
const MONO: Partial<Record<BenefitField, true>> = {
	meterSlug: true,
	prefix: true,
	flag: true,
	guildId: true,
	roleId: true,
	owner: true,
	repository: true,
	channelId: true,
};

/** What an unset optional property means for the customer, where that differs from "not set". */
const valueOf = (field: BenefitField, value: unknown): ReactNode => {
	if (field === "limitActivations" && value === undefined) return "Unlimited";
	if (field === "expiresDays" && value === undefined) return "Never";
	if (value === undefined || value === null || value === "") return null;
	if (typeof value === "number") {
		if (field !== "expiresDays") return COUNT.format(value);
		return value === 1 ? "1 day" : `${COUNT.format(value)} days`;
	}
	if (field === "permission" && typeof value === "string") {
		return GITHUB_PERMISSION_LABELS[value] ?? value;
	}
	return typeof value === "string" ? value : jsonText(value);
};

/** The type's settings as labelled fields; a key this build does not know shows under its own name. */
export const BenefitPropertiesList = ({
	type,
	properties,
}: {
	type: BenefitType;
	properties: unknown;
}): ReactElement => {
	// SAFETY: properties is a JSON object or nothing; a missing key reads as undefined, an unset field.
	const bag = (
		typeof properties === "object" && properties !== null ? properties : {}
	) as Record<string, unknown>;
	const fields = BENEFIT_TYPE_FIELDS[type];
	const known = new Set(fields.map((field) => BENEFIT_FIELDS[field].key));
	const extra = Object.entries(bag).filter(([key]) => !known.has(key));

	if (fields.length === 0 && extra.length === 0) {
		return (
			<p className="domain-related__empty">
				File downloads have no properties.
			</p>
		);
	}

	return (
		<FieldGrid>
			{fields.map((field) => (
				<Field
					key={field}
					label={BENEFIT_FIELDS[field].label}
					value={valueOf(field, bag[BENEFIT_FIELDS[field].key])}
					mono={MONO[field] === true}
					span={field === "note" ? "full" : undefined}
				/>
			))}
			{extra.map(([key, value]) => (
				<Field
					key={key}
					label={key}
					value={typeof value === "string" ? value : jsonText(value)}
					mono
				/>
			))}
		</FieldGrid>
	);
};
