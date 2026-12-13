import * as z from "zod";

import {
	benefitCreateInputSchema,
	benefitUpdateInputSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	BenefitCreateInput,
	BenefitType,
	BenefitUpdateInput,
} from "../../../../src/lanes/domain/contract";
import { DomainLaneError } from "../../lib/domain-client";
import {
	assembleMetadata,
	metadataPatch,
	metadataRows,
	metadataTrace,
	NO_SEEDED_KEYS,
} from "../customers/write-form";
import type {
	MetadataMap,
	MetadataRow,
	MetadataValue,
} from "../customers/write-form";
import { slugFromName } from "../meters/write-form";

export type BenefitField =
	| "note"
	| "meterSlug"
	| "units"
	| "prefix"
	| "limitActivations"
	| "limitUsage"
	| "expiresDays"
	| "flag"
	| "guildId"
	| "roleId"
	| "owner"
	| "repository"
	| "permission"
	| "channelId"
	| "limitKey"
	| "limitValue";

export const BENEFIT_FIELDS: Readonly<
	Record<BenefitField, { key: string; label: string }>
> = {
	note: { key: "note", label: "Note" },
	meterSlug: { key: "meter_slug", label: "Meter" },
	units: { key: "units", label: "Units" },
	prefix: { key: "prefix", label: "Key prefix" },
	limitActivations: { key: "limit_activations", label: "Activation limit" },
	limitUsage: { key: "limit_usage", label: "Usage limit" },
	expiresDays: { key: "expires_days", label: "Expires after" },
	flag: { key: "flag", label: "Flag" },
	guildId: { key: "guild_id", label: "Server ID" },
	roleId: { key: "role_id", label: "Role ID" },
	owner: { key: "owner", label: "Owner" },
	repository: { key: "repository", label: "Repository" },
	permission: { key: "permission", label: "Permission" },
	channelId: { key: "channel_id", label: "Channel ID" },
	limitKey: { key: "key", label: "Key" },
	limitValue: { key: "limit", label: "Limit" },
};

export const BENEFIT_TYPE_FIELDS: Readonly<
	Record<BenefitType, readonly BenefitField[]>
> = {
	CUSTOM: ["note"],
	CREDITS: ["meterSlug", "units", "expiresDays"],
	LICENSE_KEYS: ["prefix", "limitActivations", "limitUsage", "expiresDays"],
	FEATURE_FLAG: ["flag"],
	FILE_DOWNLOADS: [],
	DISCORD: ["guildId", "roleId"],
	GITHUB_REPOSITORY: ["owner", "repository", "permission"],
	SLACK_CONNECT: ["channelId"],
	LIMIT: ["limitKey", "limitValue"],
};

export const BENEFIT_TYPE_HINTS: Readonly<Record<BenefitType, string>> = {
	CUSTOM: "A perk the app delivers itself, with an optional note.",
	CREDITS: "Adds units to the customer's balance on a meter.",
	LICENSE_KEYS: "Issues each customer a license key.",
	FEATURE_FLAG: "Turns on a flag the app checks.",
	FILE_DOWNLOADS: "Lets customers download the benefit's files.",
	DISCORD: "Adds customers to a Discord server, with an optional role.",
	GITHUB_REPOSITORY: "Invites customers to a GitHub repository.",
	SLACK_CONNECT: "Invites customers to a Slack channel.",
	LIMIT: "Sets a number the app enforces, like 5 seats or 10 projects.",
};

export const githubPermissionSchema = z.enum([
	"pull",
	"triage",
	"push",
	"maintain",
	"admin",
]);

export type GithubPermission = z.infer<typeof githubPermissionSchema>;

export const GITHUB_PERMISSION_LABELS: Readonly<
	Record<GithubPermission, string>
> = {
	pull: "Read",
	triage: "Triage",
	push: "Write",
	maintain: "Maintain",
	admin: "Admin",
};

export type BenefitFormValues = { [Field in BenefitField]: string } & {
	type: BenefitType;
	name: string;
	slug: string;
	slugEdited: boolean;
	description: string;
	metadata: MetadataRow[];
};

export type BenefitFormErrors = { [Field in BenefitField]?: string } & {
	name?: string;
	slug?: string;
	description?: string;
	metadata?: string;
	metadataRows?: Record<string, string>;
	form?: string;
};

export type BenefitCreateVerdict =
	| { state: "invalid"; errors: BenefitFormErrors }
	| { state: "ready"; input: BenefitCreateInput };

export type BenefitUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: BenefitFormErrors }
	| { state: "ready"; input: BenefitUpdateInput };

export type BenefitEditForm = {
	shown: BenefitFormValues;
	values: BenefitFormValues;
};

const EMPTY_FIELDS: Record<BenefitField, string> = {
	note: "",
	meterSlug: "",
	units: "",
	prefix: "",
	limitActivations: "",
	limitUsage: "",
	expiresDays: "",
	flag: "",
	guildId: "",
	roleId: "",
	owner: "",
	repository: "",
	permission: "",
	channelId: "",
	limitKey: "",
	limitValue: "",
};

// SAFETY: EMPTY_FIELDS is typed as Record<BenefitField, string> with no extra properties, so its keys are exactly BenefitField.
const ALL_FIELDS = Object.keys(EMPTY_FIELDS) as BenefitField[];

export const emptyBenefitForm = (): BenefitFormValues => ({
	...EMPTY_FIELDS,
	type: "CUSTOM",
	name: "",
	slug: "",
	slugEdited: false,
	description: "",
	metadata: [],
});

export const visibleFields = (type: BenefitType): ReadonlySet<BenefitField> =>
	new Set(BENEFIT_TYPE_FIELDS[type]);

export const withBenefitName = (
	values: BenefitFormValues,
	name: string,
): BenefitFormValues => ({
	...values,
	name,
	slug: values.slugEdited ? values.slug : slugFromName(name),
});

export const withBenefitSlug = (
	values: BenefitFormValues,
	slug: string,
): BenefitFormValues => ({ ...values, slug, slugEdited: slug.trim() !== "" });

const propertyValueSchema = z.union([z.string(), z.number()]);
const propertiesBagSchema = z.record(z.string(), z.json().optional());

const propertyText = (value: MetadataValue | undefined): string => {
	const parsed = propertyValueSchema.safeParse(value);
	if (!parsed.success) return "";
	return String(parsed.data);
};

export const benefitFormFrom = (benefit: {
	type: BenefitType;
	name: string;
	slug: string;
	description: string | null;
	properties: unknown;
	metadata: unknown;
}): BenefitFormValues => {
	const parsedProperties = propertiesBagSchema.safeParse(benefit.properties);
	const properties = parsedProperties.success ? parsedProperties.data : {};
	const fields = { ...EMPTY_FIELDS };
	for (const field of BENEFIT_TYPE_FIELDS[benefit.type]) {
		fields[field] = propertyText(properties[BENEFIT_FIELDS[field].key]);
	}
	return {
		...fields,
		type: benefit.type,
		name: benefit.name,
		slug: benefit.slug,
		slugEdited: true,
		description: benefit.description ?? "",
		metadata: metadataRows(benefit.metadata),
	};
};

export const benefitEditForm = (
	benefit: Parameters<typeof benefitFormFrom>[0],
): BenefitEditForm => {
	const shown = benefitFormFrom(benefit);
	return { shown, values: shown };
};

type BenefitPropertyMap = Record<string, string | number>;

const propertiesFrom = (values: BenefitFormValues): BenefitPropertyMap => {
	const entries: [string, string | number][] = [];
	for (const field of BENEFIT_TYPE_FIELDS[values.type]) {
		const text = values[field].trim();
		if (text === "") continue;
		entries.push([
			BENEFIT_FIELDS[field].key,
			NUMBERS[field] === undefined
				? text
				: /^\d+$/u.test(text)
					? Number(text)
					: Number.NaN,
		]);
	}
	return Object.fromEntries(entries);
};

type TextField = BenefitField | "name" | "slug" | "description";

const FIELD_BY_KEY: Readonly<Record<string, BenefitField>> = Object.fromEntries(
	ALL_FIELDS.map((field): [string, BenefitField] => [
		BENEFIT_FIELDS[field].key,
		field,
	]),
);

export const REQUIRED: Partial<Record<TextField, string>> = {
	name: "Enter a name",
	slug: "Enter a slug",
	meterSlug: "Choose a meter",
	units: "Enter how many units each customer gets",
	flag: "Enter the flag the app checks",
	guildId: "Enter the Discord server ID",
	owner: "Choose a repository",
	repository: "Choose a repository",
	channelId: "Enter the Slack channel ID",
	limitKey: "Enter the key the app checks, like seats",
	limitValue: "Enter the limit, like 5",
};

const NOUNS: Record<TextField, string> = {
	name: "name",
	slug: "slug",
	description: "description",
	note: "note",
	meterSlug: "meter slug",
	units: "units",
	prefix: "prefix",
	limitActivations: "activation limit",
	limitUsage: "usage limit",
	expiresDays: "expiry",
	flag: "flag",
	guildId: "server ID",
	roleId: "role ID",
	owner: "owner",
	repository: "repository name",
	permission: "permission",
	channelId: "channel ID",
	limitKey: "key",
	limitValue: "limit",
};

const NUMBERS: Partial<Record<TextField, string>> = {
	units: "Enter a whole number of units, 1 or more",
	limitActivations:
		"Enter a whole number of activations, 1 or more, or leave it empty",
	limitUsage: "Enter a whole number of units, 1 or more, or leave it empty",
	expiresDays: "Enter a whole number of days, 1 or more, or leave it empty",
	limitValue: "Enter a whole number from 0 to 2,147,483,647",
};

const NUMBER_UNITS: Partial<Record<TextField, string>> = {
	units: "units",
	limitActivations: "activations",
	limitUsage: "units",
	expiresDays: "days",
};

const FORMATS: Partial<Record<TextField, string>> = {
	slug: "Use lowercase letters and digits joined by single hyphens, like priority-support",
	prefix: "Use up to 20 uppercase letters and digits, like PRO",
	permission: "Choose a permission from the list",
	limitKey:
		"Use lowercase letters and digits joined by single hyphens or underscores, like api_keys",
};

const COUNT = new Intl.NumberFormat("en-US");

type Issue = { code: string; path: PropertyKey[]; message: string };

const asSentence = (message: string): string => {
	const capital = `${message.charAt(0).toUpperCase()}${message.slice(1)}`;
	return capital.endsWith(".") ? capital.slice(0, -1) : capital;
};

const fieldOf = (issue: Issue): TextField | "metadata" | null => {
	const [top, key] = issue.path;
	if (top === "name" || top === "slug" || top === "description") return top;
	if (top === "metadata") return "metadata";
	if (top === "properties") {
		const propertyKey = z.string().safeParse(key);
		if (propertyKey.success) return FIELD_BY_KEY[propertyKey.data] ?? null;
	}
	return null;
};

const messageFor = (field: TextField, issue: Issue, text: string): string => {
	const required = REQUIRED[field];
	if (text === "" && required !== undefined) return required;
	const number = NUMBERS[field];
	const unit = NUMBER_UNITS[field];
	if (issue.code === "too_big" && "maximum" in issue && unit !== undefined) {
		return `Enter ${COUNT.format(Number(issue.maximum))} ${unit} or fewer`;
	}
	if (number !== undefined) return number;
	if (issue.code === "too_big" && "maximum" in issue) {
		return `Shorten the ${NOUNS[field]} to ${COUNT.format(Number(issue.maximum))} characters or fewer`;
	}
	return FORMATS[field] ?? asSentence(issue.message);
};

const issueErrors = (
	issues: readonly Issue[],
	values: BenefitFormValues,
	errors: BenefitFormErrors,
	ignored: ReadonlySet<PropertyKey>,
): BenefitFormErrors => {
	let unplaced: string | undefined;
	for (const issue of issues) {
		if (ignored.has(issue.path[0] ?? "")) continue;
		const field = fieldOf(issue);
		if (field === "metadata") {
			errors.metadata ??= asSentence(issue.message);
		} else if (field === null) {
			unplaced ??= asSentence(issue.message);
		} else {
			errors[field] ??= messageFor(field, issue, values[field].trim());
		}
	}
	if (unplaced !== undefined && Object.keys(errors).length === 0) {
		errors.form = unplaced;
	}
	return errors;
};

type BenefitCreateDraft = {
	type: BenefitType;
	name: string;
	slug: string;
	properties: BenefitPropertyMap;
	description?: string;
	metadata?: MetadataMap;
};

const parseBenefit = (
	values: BenefitFormValues,
	metadata: MetadataMap | undefined,
	errors: BenefitFormErrors,
	ignored: ReadonlySet<PropertyKey>,
): BenefitCreateVerdict => {
	const body: BenefitCreateDraft = {
		type: values.type,
		name: values.name.trim(),
		slug: values.slug.trim(),
		properties: propertiesFrom(values),
	};
	const description = values.description.trim();
	if (description !== "") body.description = description;
	if (metadata !== undefined) body.metadata = metadata;

	const parsed = benefitCreateInputSchema.safeParse(body);
	if (parsed.success && Object.keys(errors).length === 0) {
		return { state: "ready", input: parsed.data };
	}
	return {
		state: "invalid",
		errors: parsed.success
			? errors
			: issueErrors(parsed.error.issues, values, errors, ignored),
	};
};

export const validateBenefitCreate = (
	values: BenefitFormValues,
): BenefitCreateVerdict => {
	const errors: BenefitFormErrors = {};
	const metadata = assembleMetadata(values.metadata, NO_SEEDED_KEYS);
	if (Object.keys(metadata.rows).length > 0) {
		errors.metadataRows = metadata.rows;
	}
	return parseBenefit(
		values,
		Object.keys(metadata.map).length === 0 ? undefined : metadata.map,
		errors,
		new Set(),
	);
};

type BenefitUpdateDraft = {
	name?: string;
	description?: string | null;
	properties?: BenefitPropertyMap;
	metadata?: MetadataMap;
};

export const benefitUpdatePatch = (
	form: BenefitEditForm,
): BenefitUpdateVerdict => {
	const { shown, values } = form;
	const errors: BenefitFormErrors = {};
	const metadata = metadataPatch(shown.metadata, values.metadata);
	if (metadata.state === "invalid") errors.metadataRows = metadata.rows;
	const properties = propertiesFrom(values);
	const propertiesChanged =
		JSON.stringify(properties) !== JSON.stringify(propertiesFrom(shown));

	const verdict = parseBenefit(
		values,
		metadata.state === "changed" ? metadata.map : undefined,
		errors,
		new Set(propertiesChanged ? ["slug"] : ["slug", "properties"]),
	);
	if (verdict.state === "invalid" && Object.keys(verdict.errors).length > 0) {
		return verdict;
	}

	const patch: BenefitUpdateDraft = {};
	const name = values.name.trim();
	if (name !== shown.name.trim()) patch.name = name;
	const description = values.description.trim();
	if (description !== shown.description.trim()) {
		patch.description = description === "" ? null : description;
	}
	if (propertiesChanged) patch.properties = properties;
	if (metadata.state === "changed") patch.metadata = metadata.map;
	if (Object.keys(patch).length === 0) return { state: "unchanged" };

	const parsed = benefitUpdateInputSchema.safeParse(patch);
	return parsed.success
		? { state: "ready", input: parsed.data }
		: {
				state: "invalid",
				errors: issueErrors(parsed.error.issues, values, {}, new Set()),
			};
};

const formTrace = (values: BenefitFormValues): string =>
	JSON.stringify([
		values.name.trim(),
		values.description.trim(),
		...BENEFIT_TYPE_FIELDS[values.type].map((field) => values[field].trim()),
		metadataTrace(values.metadata),
	]);

export const createFormDirty = (values: BenefitFormValues): boolean =>
	values.name.trim() !== "" ||
	(values.slugEdited && values.slug.trim() !== "") ||
	values.description.trim() !== "" ||
	ALL_FIELDS.some((field) => values[field].trim() !== "") ||
	values.metadata.some(
		(row) => row.key.trim() !== "" || row.value.trim() !== "",
	);

export const editFormDirty = (form: BenefitEditForm): boolean =>
	formTrace(form.values) !== formTrace(form.shown);

export const benefitSlugRefusal = (error: Error | null): string | undefined =>
	error instanceof DomainLaneError &&
	error.code === "invalid_input" &&
	/already uses this slug/iu.test(error.message)
		? error.message
		: undefined;
