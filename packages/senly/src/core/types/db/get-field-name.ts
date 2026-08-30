import type { SenlyDBSchema } from "./db.interface";
import { initGetDefaultFieldName } from "./get-default-field-name";
import { initGetDefaultModelName } from "./get-default-model-name";

/**
 * Refactor notes:
 * - Collapsed the field-name wrapper to the minimal equivalent form.
 */
export const initGetFieldName = ({ schema }: { schema: SenlyDBSchema }) => {
	const getDefaultModelName = initGetDefaultModelName({
		schema,
	});

	const getDefaultFieldName = initGetDefaultFieldName({
		schema,
	});

	return ({
		model: modelName,
		field: fieldName,
	}: {
		model: string;
		field: string;
	}) => {
		const model = getDefaultModelName(modelName);
		const field = getDefaultFieldName({ model, field: fieldName });
		return schema[model]?.fields[field]?.fieldName || field;
	};
};
