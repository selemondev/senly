import { SenlyError } from "@senly/errors";
import type { SenlyOptions } from "../init";
import type { SenlyDBSchema } from "./db.interface";
import { initGetDefaultFieldName } from "./get-default-field-name";
import { initGetDefaultModelName } from "./get-default-model-name";
import { initGetIdField } from "./get-id-field";

/**
 * Refactor notes:
 * - Collapsed the field-attribute resolver to the minimal equivalent form.
 * - Kept the synthetic `id` field injection behavior unchanged.
 */
export const initGetFieldAttributes = ({
	schema,
	options,
}: {
	schema: SenlyDBSchema;
	options: SenlyOptions;
}) => {
	const getDefaultModelName = initGetDefaultModelName({
		schema,
	});
	const getDefaultFieldName = initGetDefaultFieldName({
		schema,
	});
	const idField = initGetIdField({
		schema,
		options,
	});

	return ({ model, field }: { model: string; field: string }) => {
		const defaultModelName = getDefaultModelName(model);
		const defaultFieldName = getDefaultFieldName({
			field,
			model: defaultModelName,
		});
		const fieldAttributes =
			defaultFieldName === "id"
				? idField()
				: schema[defaultModelName]!.fields[defaultFieldName];

		if (!fieldAttributes) {
			throw new SenlyError(`Field ${field} not found in model ${model}`);
		}

		return fieldAttributes;
	};
};
