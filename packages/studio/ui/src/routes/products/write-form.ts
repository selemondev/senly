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

/**
 * The whole of the product form. Unlike the customer form the boxes are named
 * for the page rather than the SDK, because several of them are not one SDK
 * field each: four dimension boxes become one `package_dimensions`, a list of
 * lines becomes `marketing_features`, and numbers are typed as text.
 */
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

/** The four boxes of a package, in the order the sheet shows them. */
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

/**
 * A product as the form holds it: every absent value is an empty box. A
 * product stored without a type is shown as a service, the SDK's default.
 */
export const productFormFrom = (product: ProductFull): ProductFormValues => ({
	name: product.name,
	description: product.description ?? "",
	type: product.type ?? "service",
	url: product.url ?? "",
	tax: numberText(product.tax),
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

/**
 * Validity is the SDK schema's; only the wording is the form's, because the
 * schema's own messages ("Too small: expected number to be >0") describe the
 * parser rather than tell the reader what to type.
 */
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
				errors.tax ??= "Enter a tax rate above 0";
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
			// A path the form has no box for cannot come from a body the form
			// built, and a message shown against the wrong box is worse than none.
			default:
				break;
		}
	}
	return errors;
};

/**
 * An empty box is no number at all. `Number("")` is 0, which would send a
 * real and wrong value; a box that is not a number becomes `NaN`, which the
 * schema rejects so its message lands on that box.
 */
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

/**
 * The four boxes as the one field the SDK takes. All empty means no package;
 * some empty is a package the reader has not finished describing, and the
 * error goes on each box still missing rather than on the ones they filled.
 */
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

/**
 * The body is built key by key so an omitted field is absent, not present as
 * `undefined`: what reaches the callable is exactly what the reader filled in.
 *
 * Shipping fields go only with a good. The boxes keep what was typed while
 * the type is Service, so switching back restores it, but a service has
 * nothing to ship and its body must not say otherwise.
 */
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

/**
 * What a product create sends. Without a price, or with a single-call model,
 * it is one atomic `products.create`. A tier table is a second call the SDK
 * cannot fold into `default_price_data`, so Graduated and Volume create the
 * product first and then the price, asked to become the default (spec
 * Ruling 5).
 */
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
 * The product and its optional first price are validated together, so an
 * invalid price never leaves a product behind. The first price is always
 * live and the default, which is why the sheet hides those two switches:
 * `default_price_data` has no `active` of its own (the price follows the
 * product's), and a two-step create asks for both explicitly.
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
		// The draft passed the stricter price schema, so this is not expected;
		// if it happens, the price section still has to say why.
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

/**
 * Why a product create's first price failed, for the alert that already
 * says the product exists. A rejected body carries the API's own sentence,
 * and so does a refused tier table: its closing sentence says what became of
 * the price (archived, or left for the reader to archive), which no generic
 * copy knows. Anything else is said of the price alone, never the generic
 * write copy's "nothing was saved", which the product's own page would
 * contradict.
 */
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

/**
 * The default price can be chosen but not unset: `default_price` is not
 * nullable, so an empty choice is never a change.
 */
const defaultChanged = (
	defaultPriceId: string | null,
	chosenDefault: string | null,
): boolean => chosenDefault !== null && chosenDefault !== defaultPriceId;

/**
 * What the reader actually changed, in the SDK's vocabulary, measured against
 * `shown` — the values on screen when the sheet opened — for the customer
 * sheet's reason: a refetch under an open sheet must not turn every
 * externally changed field into a reversion.
 *
 * Tax is absent on purpose: `productUpdateRequestSchema` has no `tax`, so the
 * rate is fixed at creation and the edit sheet shows it read-only.
 *
 * Metadata is sent whole or not at all, as on the customer sheet: the column
 * is assigned rather than merged, so a partial bag deletes what it omits.
 */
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

	// `description` is a non-nullable string in the update schema, so a
	// cleared box is sent as "" — the one way the API offers to empty it.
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

/**
 * Everything a save could send, as comparable text: trimmed, blank features
 * and untouched metadata rows ignored, and shipping counted only for a good,
 * since a service's hidden shipping boxes are never sent either.
 */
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

/** Whether closing the sheet would throw work away. */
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

/**
 * What the delete dialog makes the reader type: the name is the handle a
 * person recognises, and a product always has one.
 */
export const deleteConfirmationTarget = (product: ProductSummary): string =>
	product.name;
