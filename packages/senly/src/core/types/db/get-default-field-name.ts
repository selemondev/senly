import { SenlyError } from "@senly/errors";
import type { SenlyDBSchema } from "./db.interface";
import { initGetDefaultModelName } from "./get-default-model-name";

/**
 * Refactor notes:
 * - Reduced the field resolution helper to the minimal equivalent lookup flow.
 */
export const initGetDefaultFieldName = ({
	schema,
}: {
	schema: SenlyDBSchema;
}) => {
	const getDefaultModelName = initGetDefaultModelName({
		schema,
	});

	return ({ field, model: unsafeModel }: { model: string; field: string }) => {
		if (field === "id" || field === "_id") {
			return "id";
		}

		const model = getDefaultModelName(unsafeModel);
		const defaultField =
			(schema[model]?.fields[field] && field) ||
			Object.entries(schema[model]!.fields).find(
				([, fieldAttributes]) => fieldAttributes.fieldName === field,
			)?.[0];

		if (!defaultField) {
			throw new SenlyError(`Field ${field} not found in model ${model}`);
		}

		return defaultField;
	};
};
