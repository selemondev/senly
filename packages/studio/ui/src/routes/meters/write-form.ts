import { meterAggregationSchema } from "../../../../src/lanes/domain/contract";
import type {
	MeterAggregation,
	MeterCreateInput,
	MeterUpdateInput,
} from "../../../../src/lanes/domain/contract";

export type MeterFormValues = {
	name: string;
	slug: string;
	/** Whether the reader typed the slug; until then it follows the name. */
	slugEdited: boolean;
	eventName: string;
	aggregation: MeterAggregation;
	aggregationProperty: string;
};

export type MeterFormErrors = {
	name?: string;
	slug?: string;
	eventName?: string;
	aggregationProperty?: string;
};

export type MeterCreateVerdict =
	| { state: "invalid"; errors: MeterFormErrors }
	| { state: "ready"; input: MeterCreateInput };

export type MeterRenameVerdict =
	| { state: "invalid"; error: string }
	| { state: "unchanged" }
	| { state: "ready"; input: MeterUpdateInput };

const NAME_REQUIRED = "Enter a name";
const NAME_LENGTH = "Shorten the name to 255 characters or fewer";
const SLUG_REQUIRED = "Enter a slug";
const SLUG_LENGTH = "Shorten the slug to 255 characters or fewer";
const SLUG_FORMAT =
	"Use lowercase letters and digits joined by single - or _, like api-calls";
const EVENT_NAME_REQUIRED =
	"Enter the event name your app reports, like api.call";
const EVENT_NAME_LENGTH = "Shorten the event name to 255 characters or fewer";
const PROPERTY_REQUIRED =
	"Enter the event property to aggregate, like quantity";
const PROPERTY_LENGTH = "Shorten the property to 255 characters or fewer";

export const AGGREGATION_LABELS: Record<MeterAggregation, string> = {
	COUNT: "Count",
	SUM: "Sum",
	MAX: "Max",
	LAST_DURING_PERIOD: "Last during period",
	LAST_EVER: "Last ever",
};

/** A stored aggregation this build does not know still shows, verbatim. */
export const aggregationLabel = (aggregation: string): string => {
	const known = meterAggregationSchema.safeParse(aggregation);
	return known.success ? AGGREGATION_LABELS[known.data] : aggregation;
};

const TEXT_MAX = 255;
/** The SDK's rule, `meter.schema.ts:31`. */
const SLUG = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/u;

/** `API calls` → `api-calls`; empty when the name has no letter or digit. */
export const slugFromName = (name: string): string =>
	name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/gu, "-")
		.replace(/^-/u, "")
		.slice(0, TEXT_MAX)
		.replace(/-$/u, "");

export const emptyMeterForm = (): MeterFormValues => ({
	name: "",
	slug: "",
	slugEdited: false,
	eventName: "",
	aggregation: "COUNT",
	aggregationProperty: "",
});

export const withMeterName = (
	values: MeterFormValues,
	name: string,
): MeterFormValues => ({
	...values,
	name,
	slug: values.slugEdited ? values.slug : slugFromName(name),
});

/** A cleared box goes back to following the name. */
export const withMeterSlug = (
	values: MeterFormValues,
	slug: string,
): MeterFormValues => ({ ...values, slug, slugEdited: slug.trim() !== "" });

/** What a create could send, as comparable text. */
const meterTrace = (values: MeterFormValues): string =>
	JSON.stringify([
		values.name.trim(),
		values.slug.trim(),
		values.eventName.trim(),
		values.aggregation,
		values.aggregation === "COUNT" ? "" : values.aggregationProperty.trim(),
	]);

const EMPTY_METER_TRACE = meterTrace(emptyMeterForm());

/** Whether closing the sheet would throw work away. */
export const meterCreateDirty = (values: MeterFormValues): boolean =>
	meterTrace(values) !== EMPTY_METER_TRACE;

const nameError = (name: string): string | undefined => {
	if (name === "") return NAME_REQUIRED;
	if (name.length > TEXT_MAX) return NAME_LENGTH;
	return undefined;
};

const slugError = (slug: string): string | undefined => {
	if (slug === "") return SLUG_REQUIRED;
	if (slug.length > TEXT_MAX) return SLUG_LENGTH;
	if (!SLUG.test(slug)) return SLUG_FORMAT;
	return undefined;
};

/** The SDK refuses a property on COUNT, so one typed before switching is not sent. */
export const validateMeterCreate = (
	values: MeterFormValues,
): MeterCreateVerdict => {
	const errors: MeterFormErrors = {};
	const name = values.name.trim();
	const slug = values.slug.trim();
	const eventName = values.eventName.trim();
	const property = values.aggregationProperty.trim();
	const counts = values.aggregation === "COUNT";
	const nameProblem = nameError(name);
	if (nameProblem !== undefined) errors.name = nameProblem;
	const slugProblem = slugError(slug);
	if (slugProblem !== undefined) errors.slug = slugProblem;
	if (eventName === "") errors.eventName = EVENT_NAME_REQUIRED;
	else if (eventName.length > TEXT_MAX) errors.eventName = EVENT_NAME_LENGTH;
	if (!counts) {
		if (property === "") errors.aggregationProperty = PROPERTY_REQUIRED;
		else if (property.length > TEXT_MAX) {
			errors.aggregationProperty = PROPERTY_LENGTH;
		}
	}
	if (Object.keys(errors).length > 0) return { state: "invalid", errors };
	const input: MeterCreateInput = {
		name,
		slug,
		eventName,
		aggregation: values.aggregation,
	};
	if (!counts) input.aggregationProperty = property;
	return { state: "ready", input };
};

export const validateMeterRename = (
	current: string,
	text: string,
): MeterRenameVerdict => {
	const name = text.trim();
	const error = nameError(name);
	if (error !== undefined) return { state: "invalid", error };
	if (name === current) return { state: "unchanged" };
	return { state: "ready", input: { name } };
};
