import type { ReactElement, ReactNode } from "react";
import * as z from "zod";

import type { BenefitType } from "../../../../src/lanes/domain/contract";
import { Field, FieldGrid } from "../../components/detail-fields";
import { jsonText } from "../../lib/detail-copy";
import type { MetadataValue } from "../customers/write-form";
import {
	BENEFIT_FIELDS,
	BENEFIT_TYPE_FIELDS,
	GITHUB_PERMISSION_LABELS,
	githubPermissionSchema,
} from "./benefit-form";
import type { BenefitField } from "./benefit-form";

const COUNT = new Intl.NumberFormat("en-US");
const propertiesBagSchema = z.record(z.string(), z.json().optional());

const MONO: Partial<Record<BenefitField, true>> = {
	meterSlug: true,
	prefix: true,
	flag: true,
	guildId: true,
	roleId: true,
	owner: true,
	repository: true,
	channelId: true,
	limitKey: true,
};

const valueOf = (
	field: BenefitField,
	value: MetadataValue | undefined,
): ReactNode => {
	if (
		(field === "limitActivations" || field === "limitUsage") &&
		value === undefined
	) {
		return "Unlimited";
	}
	if (field === "expiresDays" && value === undefined) return "Never";
	if (value === undefined || value === null || value === "") return null;
	const numeric = z.number().safeParse(value);
	if (numeric.success) {
		if (field !== "expiresDays") return COUNT.format(numeric.data);
		return numeric.data === 1 ? "1 day" : `${COUNT.format(numeric.data)} days`;
	}
	const text = z.string().safeParse(value);
	if (text.success) {
		if (field === "permission") {
			const permission = githubPermissionSchema.safeParse(text.data);
			return permission.success
				? GITHUB_PERMISSION_LABELS[permission.data]
				: text.data;
		}
		return text.data;
	}
	return jsonText(value);
};

const extraValueText = (value: MetadataValue | undefined): string | null => {
	const text = z.string().safeParse(value);
	return text.success ? text.data : jsonText(value);
};

export const BenefitPropertiesList = ({
	type,
	properties,
}: {
	type: BenefitType;
	properties: unknown;
}): ReactElement => {
	const parsed = propertiesBagSchema.safeParse(properties);
	const bag = parsed.success ? parsed.data : {};
	const fields = BENEFIT_TYPE_FIELDS[type];
	const known = new Set(fields.map((field) => BENEFIT_FIELDS[field].key));
	const extra = Object.entries(bag).filter(([key]) => !known.has(key));

	if (fields.length === 0 && extra.length === 0) {
		return <p className="domain-related__empty">No properties.</p>;
	}

	return (
		<FieldGrid>
			{fields.map((field) => (
				<Field
					key={field}
					label={BENEFIT_FIELDS[field].label}
					value={valueOf(field, bag[BENEFIT_FIELDS[field].key])}
					mono={MONO[field] === true}
				/>
			))}
			{extra.map(([key, value]) => (
				<Field key={key} label={key} value={extraValueText(value)} mono />
			))}
		</FieldGrid>
	);
};
