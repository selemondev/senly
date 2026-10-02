import {
	productCreateInputSchema,
	productUpdateInputSchema,
	TIERS_REFUSED_ARCHIVED,
	TIERS_REFUSED_UNARCHIVED,
} from "../../../../src/lanes/domain/contract";
import type {
	ProductCreateInput,
	ProductFull,
	ProductSummary,
	ProductUpdateInput,
} from "../../../../src/lanes/domain/contract";
import { DomainLaneError } from "../../lib/domain-client";
import {
	assembleMetadata,
	blankToUndefined,
	metadataPatch,
	metadataRows,
	metadataTrace,
	NO_SEEDED_KEYS,
} from "../customers/write-form";
import type { MetadataRow } from "../customers/write-form";
import { priceCreateFailure, validatePriceDraft } from "../prices/price-form";
import type {
	PriceDraft,
	PriceFormErrors,
	PriceFormValues,
} from "../prices/price-form";

/** Named for the page, not the SDK: four dimension boxes become one `package_dimensions` and feature lines become `marketing_features`. */
export type ProductFormValues = {
	name: string;
	description: string;
	type: "service" | "good";
	url: string;
	tax: string;
	shippable: boolean;
	packageDimensions: {
		height: string;
		length: string;
		weight: string;
		width: string;
	};
	marketingFeatures: string[];
	metadata: MetadataRow[];
};

export const PACKAGE_DIMENSIONS = [
	"height",
	"length",
	"weight",
	"width",
] as const;
export type PackageDimension = (typeof PACKAGE_DIMENSIONS)[number];

/** A function rather than a constant, so no caller can share its arrays. */
export const emptyProductForm = (): ProductFormValues => ({
	name: "",
	description: "",
	type: "service",
	url: "",
	tax: "",
	shippable: false,
	packageDimensions: { height: "", length: "", weight: "", width: "" },
	marketingFeatures: [],
	metadata: [],
});

const numberText = (value: number | null): string =>
	value === null ? "" : String(value);

/** A product stored without a type shows as a service, the SDK's default. */
export const productFormFrom = (product: ProductFull): ProductFormValues => ({
	name: product.name,
	description: product.description ?? "",
	type: product.type ?? "service",
	url: product.url ?? "",
	// A stored 0 means no VAT; the box shows it as empty, like the detail page.
	tax: product.tax === 0 ? "" : numberText(product.tax),
	shippable: product.shippable ?? false,
	packageDimensions: {
		height: numberText(product.packageDimensions?.height ?? null),
		length: numberText(product.packageDimensions?.length ?? null),
		weight: numberText(product.packageDimensions?.weight ?? null),
		width: numberText(product.packageDimensions?.width ?? null),
	},
	marketingFeatures: product.marketingFeatures.map((feature) => feature.name),
	metadata: metadataRows(product.metadata),
});

export type ProductFormErrors = {
	name?: string;
	description?: string;
	type?: string;
	url?: string;
	tax?: string;
	packageDimensions?: Partial<Record<PackageDimension, string>>;
	marketingFeatures?: string;
	defaultPrice?: string;
	/** The metadata bag as a whole, when the schema rejects the assembled map. */
	metadata?: string;
	/** Row id to message: a key the row is missing, or one it shares. */
	metadataRows?: Record<string, string>;
};

export type ProductUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: ProductFormErrors }
	| { state: "ready"; input: ProductUpdateInput };

const NAME_REQUIRED = "Enter a product name";

/** Rewords schema issues, since messages like "Too small: expected number to be >0" describe the parser. */
const issueErrors = (
	issues: readonly { path: PropertyKey[]; message: string }[],
	values: ProductFormValues,
	errors: ProductFormErrors,
): ProductFormErrors => {
	for (const issue of issues) {
		const [field, part] = issue.path;
		switch (field) {
			case "name":
				errors.name ??=
					values.name.trim() === ""
						? NAME_REQUIRED
						: "Shorten the name to 255 characters or fewer";
				break;
			case "url":
				errors.url ??= "Enter a full URL, starting with https://";
				break;
			case "tax":
				errors.tax ??= "Enter a whole-number rate above 0, like 16";
				break;
			case "package_dimensions": {
				if (!PACKAGE_DIMENSIONS.includes(part as PackageDimension)) break;
				const dimension = part as PackageDimension;
				errors.packageDimensions ??= {};
				errors.packageDimensions[dimension] ??= `Enter a ${dimension} above 0`;
				break;
			}
			case "description":
				errors.description ??= issue.message;
				break;
			case "type":
				errors.type ??= issue.message;
				break;
			case "marketing_features":
				errors.marketingFeatures ??= issue.message;
				break;
			case "default_price":
				errors.defaultPrice ??= issue.message;
				break;
			case "metadata":
				errors.metadata ??= issue.message;
				break;
			// The form builds every path it sends, and a message on the wrong box is worse than none.
			default:
				break;
		}
	}
	return errors;
};

/** `Number("")` is 0, so an empty box is no number; other text becomes NaN for the schema to reject. */
const numberFrom = (text: string): number | undefined => {
	const trimmed = text.trim();
	return trimmed === "" ? undefined : Number(trimmed);
};

type DimensionsDraft =
	| { state: "empty" }
	| {
			state: "filled";
			value: Record<PackageDimension, number>;
			errors: Partial<Record<PackageDimension, string>>;
	  };

/** All empty means no package; otherwise each missing box gets the error, not the filled ones. */
const draftDimensions = (
	boxes: ProductFormValues["packageDimensions"],
): DimensionsDraft => {
	const numbers = PACKAGE_DIMENSIONS.map((dimension) =>
		numberFrom(boxes[dimension]),
	);
	if (numbers.every((value) => value === undefined)) return { state: "empty" };
	const value = {} as Record<PackageDimension, number>;
	const errors: Partial<Record<PackageDimension, string>> = {};
	PACKAGE_DIMENSIONS.forEach((dimension, index) => {
		const number = numbers[index];
		if (number === undefined) {
			errors[dimension] = `Enter a ${dimension}, or clear the other dimensions`;
		}
		value[dimension] = number ?? Number.NaN;
	});
	return { state: "filled", value, errors };
};

const hasKeys = (record: Record<string, unknown>): boolean =>
	Object.keys(record).length > 0;

/** Features as the SDK takes them: an empty line is a box, not a feature. */
const featureNames = (features: readonly string[]): string[] =>
	features.flatMap((feature) => {
		const name = feature.trim();
		return name === "" ? [] : [name];
	});

const featureList = (features: readonly string[]): { name: string }[] =>
	featureNames(features).map((name) => ({ name }));

/** Builds the body key by key so omitted fields are absent; shipping goes only with a good. */
const productCreateDraft = (
	values: ProductFormValues,
): { body: Record<string, unknown>; errors: ProductFormErrors } => {
	const errors: ProductFormErrors = {};
	const body: Record<string, unknown> = {
		name: values.name.trim(),
		type: values.type,
	};

	const description = blankToUndefined(values.description);
	if (description !== undefined) body.description = description;
	const url = blankToUndefined(values.url);
	if (url !== undefined) body.url = url;
	const tax = numberFrom(values.tax);
	if (tax !== undefined) body.tax = tax;

	if (values.type === "good") {
		body.shippable = values.shippable;
		const dimensions = draftDimensions(values.packageDimensions);
		if (dimensions.state === "filled") {
			body.package_dimensions = dimensions.value;
			if (hasKeys(dimensions.errors)) {
				errors.packageDimensions = dimensions.errors;
			}
		}
	}

	const features = featureList(values.marketingFeatures);
	if (features.length > 0) body.marketing_features = features;

	const metadata = assembleMetadata(values.metadata, NO_SEEDED_KEYS);
	if (hasKeys(metadata.rows)) {
		errors.metadataRows = metadata.rows;
	} else if (hasKeys(metadata.map)) {
		body.metadata = metadata.map;
	}
	return { body, errors };
};

/** A tier table cannot fold into `default_price_data`, so Graduated and Volume create the product, then the price. */
export type ProductCreatePlan =
	| {
			kind: "invalid";
			errors: ProductFormErrors;
			priceErrors: PriceFormErrors;
	  }
	| { kind: "single"; input: ProductCreateInput }
	| {
			kind: "two-step";
			product: ProductCreateInput;
			price: PriceDraft & { active: true; makeDefault: true };
	  };

/**
 * Validated together so an invalid price never leaves a product behind.
 * The first price is always active and the default, so the sheet hides those switches.
 */
export const productCreatePlan = (
	values: ProductFormValues,
	price?: PriceFormValues,
): ProductCreatePlan => {
	const { body, errors } = productCreateDraft(values);
	const draft = price === undefined ? undefined : validatePriceDraft(price);
	const priceErrors = draft?.state === "invalid" ? draft.errors : {};
	if (draft?.state === "ready" && draft.price.tiers === undefined) {
		const {
			active: _followsProduct,
			makeDefault: _alwaysDefault,
			tiers: _none,
			...defaultPrice
		} = draft.price;
		body.default_price_data = defaultPrice;
	}

	const parsed = productCreateInputSchema.safeParse(body);
	if (!parsed.success) {
		issueErrors(parsed.error.issues, values, errors);
		// Unexpected, since the draft passed the stricter price schema, but the price section must still say why.
		const rejected = parsed.error.issues.find(
			(issue) => issue.path[0] === "default_price_data",
		);
		if (rejected !== undefined) priceErrors.form ??= rejected.message;
	}
	if (!parsed.success || hasKeys(errors) || draft?.state === "invalid") {
		return { kind: "invalid", errors, priceErrors };
	}
	if (draft?.state === "ready" && draft.price.tiers !== undefined) {
		return {
			kind: "two-step",
			product: parsed.data,
			price: { ...draft.price, active: true, makeDefault: true },
		};
	}
	return { kind: "single", input: parsed.data };
};

/** Speaks of the price alone, since the product exists and "nothing was saved" would contradict its page. */
export const firstPriceFailure = (error: Error): string => {
	if (!(error instanceof DomainLaneError)) {
		return "The connector did not confirm the price. If it isn't in the prices list below, add it again.";
	}
	if (
		error.message.endsWith(TIERS_REFUSED_ARCHIVED) ||
		error.message.endsWith(TIERS_REFUSED_UNARCHIVED)
	) {
		return priceCreateFailure(error) ?? error.message;
	}
	return error.code === "invalid_input"
		? error.message
		: "The instance refused the price. The connector's output has the reason.";
};

const dimensionTrace = (
	boxes: ProductFormValues["packageDimensions"],
): string =>
	JSON.stringify(
		PACKAGE_DIMENSIONS.map((dimension) => boxes[dimension].trim()),
	);

/** `default_price` is not nullable, so an empty choice is never a change. */
const defaultChanged = (
	defaultPriceId: string | null,
	chosenDefault: string | null,
): boolean => chosenDefault !== null && chosenDefault !== defaultPriceId;

/** Diffs against `shown`; the update schema has no `tax`, and metadata is sent whole because the column is replaced. */
export const productUpdatePatch = (
	shown: ProductFormValues,
	values: ProductFormValues,
	defaultPriceId: string | null,
	chosenDefault: string | null,
): ProductUpdateVerdict => {
	const errors: ProductFormErrors = {};
	const patch: Record<string, unknown> = {};

	const name = values.name.trim();
	if (name !== shown.name.trim()) {
		if (name === "") errors.name = NAME_REQUIRED;
		else patch.name = name;
	}

	// The update schema makes `description` non-nullable, so "" is how it is cleared.
	const description = values.description.trim();
	if (description !== shown.description.trim()) patch.description = description;

	if (values.type !== shown.type) patch.type = values.type;

	const url = values.url.trim();
	if (url !== shown.url.trim()) patch.url = url === "" ? null : url;

	if (values.type === "good") {
		if (values.shippable !== shown.shippable) {
			patch.shippable = values.shippable;
		}
		if (
			dimensionTrace(values.packageDimensions) !==
			dimensionTrace(shown.packageDimensions)
		) {
			const dimensions = draftDimensions(values.packageDimensions);
			if (dimensions.state === "empty") {
				patch.package_dimensions = null;
			} else {
				// Sent even with a box missing, so the schema's verdict on the
				// boxes that are filled arrives in the same round as that one.
				patch.package_dimensions = dimensions.value;
				if (hasKeys(dimensions.errors)) {
					errors.packageDimensions = dimensions.errors;
				}
			}
		}
	}

	const features = featureNames(values.marketingFeatures);
	if (
		JSON.stringify(features) !==
		JSON.stringify(featureNames(shown.marketingFeatures))
	) {
		patch.marketing_features = features.map((feature) => ({ name: feature }));
	}

	const metadata = metadataPatch(shown.metadata, values.metadata);
	if (metadata.state === "invalid") errors.metadataRows = metadata.rows;
	else if (metadata.state === "changed") patch.metadata = metadata.map;

	if (defaultChanged(defaultPriceId, chosenDefault)) {
		patch.default_price = chosenDefault;
	}

	if (!hasKeys(patch)) {
		return hasKeys(errors)
			? { state: "invalid", errors }
			: { state: "unchanged" };
	}
	const parsed = productUpdateInputSchema.safeParse(patch);
	if (parsed.success && !hasKeys(errors)) {
		return { state: "ready", input: parsed.data };
	}
	return {
		state: "invalid",
		errors: parsed.success
			? errors
			: issueErrors(parsed.error.issues, values, errors),
	};
};

/** Leaves out blank features, untouched metadata rows and a service's hidden shipping boxes, since none are sent. */
const formTrace = (values: ProductFormValues): string =>
	JSON.stringify([
		values.name.trim(),
		values.description.trim(),
		values.type,
		values.url.trim(),
		values.tax.trim(),
		values.type === "good"
			? [values.shippable, dimensionTrace(values.packageDimensions)]
			: null,
		featureNames(values.marketingFeatures),
		metadataTrace(values.metadata),
	]);

const EMPTY_TRACE = formTrace(emptyProductForm());

export const createFormDirty = (values: ProductFormValues): boolean =>
	formTrace(values) !== EMPTY_TRACE;

export const editFormDirty = (
	shown: ProductFormValues,
	values: ProductFormValues,
	defaultPriceId: string | null,
	chosenDefault: string | null,
): boolean =>
	formTrace(values) !== formTrace(shown) ||
	defaultChanged(defaultPriceId, chosenDefault);

/** The name is what a person recognises, and a product always has one. */
export const deleteConfirmationTarget = (product: ProductSummary): string =>
	product.name;
