import type { SenlyOptions } from "../init";
import type { DBFieldAttribute, SenlyDBSchema } from "./db.interface";
export const initGetIdField = ({
	schema,
	options,
}: {
	schema: SenlyDBSchema;
	options: SenlyOptions;
}) => {
	void schema;
	void options;

	return () =>
		({
			type: "string",
			required: false,
			transform: {
				input: (value) => (value ? value : undefined),
				output: (value) => (value ? String(value) : undefined),
			},
		}) satisfies DBFieldAttribute;
};
