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

export const productFormFrom = (product: ProductFull): ProductFormValues => ({
	name: product.name,
	description: product.description ?? "",
	type: product.type ?? "service",
	url: product.url ?? "",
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
	metadata?: string;
	metadataRows?: Record<string, string>;
};

export type ProductUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: ProductFormErrors }
	| { state: "ready"; input: ProductUpdateInput };

const NAME_REQUIRED = "Enter a product name";

const packageDimensionFrom = (
	part: PropertyKey | undefined,
): PackageDimension | undefined =>
	PACKAGE_DIMENSIONS.find((dimension) => dimension === part);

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
				errors.tax ??=
					"Enter a rate from 0 to 100 with at most two decimals, like 7.5";
				break;
			case "package_dimensions": {
				const dimension = packageDimensionFrom(part);
				if (dimension === undefined) break;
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
			default:
				break;
		}
	}
	return errors;
};

const numberFrom = (text: string): number | undefined => {
	const trimmed = text.trim();
	if (trimmed === "") return undefined;
	return /^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(trimmed)
		? Number(trimmed)
		: Number.NaN;
};

type DimensionsDraft =
	| { state: "empty" }
	| {
			state: "filled";
			value: Record<PackageDimension, number>;
			errors: Partial<Record<PackageDimension, string>>;
	  };

const draftDimensions = (
	boxes: ProductFormValues["packageDimensions"],
): DimensionsDraft => {
	const numbers = PACKAGE_DIMENSIONS.map((dimension) =>
		numberFrom(boxes[dimension]),
	);
	if (numbers.every((value) => value === undefined)) return { state: "empty" };
	const value: Record<PackageDimension, number> = {
		height: Number.NaN,
		length: Number.NaN,
		weight: Number.NaN,
		width: Number.NaN,
	};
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

type MetadataRowsErrors = ReturnType<typeof assembleMetadata>["rows"];
type KeyedDraft =
	| Partial<Record<PackageDimension, string>>
	| MetadataRowsErrors
	| MetadataDraftMap
	| ProductFormErrors
	| ProductUpdateDraftBody;

const hasKeys = (record: KeyedDraft): boolean => Object.keys(record).length > 0;

type MetadataDraftMap = ReturnType<typeof assembleMetadata>["map"];

type DefaultPriceDraftData = Omit<
	PriceDraft,
	"active" | "makeDefault" | "tiers"
>;

type ProductCreateDraftBody = {
	name: string;
	type: ProductFormValues["type"];
	description?: string;
	url?: string;
	tax?: number;
	shippable?: boolean;
	package_dimensions?: Record<PackageDimension, number>;
	marketing_features?: { name: string }[];
	metadata?: MetadataDraftMap;
	default_price_data?: DefaultPriceDraftData;
};

type ProductCreateDraft = {
	body: ProductCreateDraftBody;
	errors: ProductFormErrors;
};

type ProductUpdateDraftBody = {
	name?: string;
	description?: string;
	type?: ProductFormValues["type"];
	url?: string | null;
	shippable?: boolean;
	package_dimensions?: Record<PackageDimension, number> | null;
	marketing_features?: { name: string }[];
	metadata?: MetadataDraftMap;
	default_price?: string | null;
};

const featureNames = (features: readonly string[]): string[] =>
	features.flatMap((feature) => {
		const name = feature.trim();
		return name === "" ? [] : [name];
	});

const featureList = (features: readonly string[]): { name: string }[] =>
	featureNames(features).map((name) => ({ name }));

const productCreateDraft = (values: ProductFormValues): ProductCreateDraft => {
	const errors: ProductFormErrors = {};
	const body: ProductCreateDraftBody = {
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

export const firstPriceFailure = (error: Error): string => {
	if (!(error instanceof DomainLaneError)) {
		return "The connector did not confirm the price. If the Prices card doesn't list it, create it again.";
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

const defaultChanged = (
	defaultPriceId: string | null,
	chosenDefault: string | null,
): boolean => chosenDefault !== null && chosenDefault !== defaultPriceId;

export const productUpdatePatch = (
	shown: ProductFormValues,
	values: ProductFormValues,
	defaultPriceId: string | null,
	chosenDefault: string | null,
): ProductUpdateVerdict => {
	const errors: ProductFormErrors = {};
	const patch: ProductUpdateDraftBody = {};

	const name = values.name.trim();
	if (name !== shown.name.trim()) {
		if (name === "") errors.name = NAME_REQUIRED;
		else patch.name = name;
	}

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

export const deleteConfirmationTarget = (product: ProductSummary): string =>
	product.name;

export const productDeleteBlock = (
	product: { active: boolean },
	prices: readonly { active: boolean }[],
): string | null =>
	product.active && prices.some((price) => price.active)
		? "archive the product first"
		: null;
