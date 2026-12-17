import type { ColumnMeta } from "../../../../src/lanes/database/contract";

const lengthTypes = new Set([
	"character",
	"character varying",
	"bit",
	"bit varying",
]);

export const columnType = ({
	dataType,
	maxLength,
}: Pick<ColumnMeta, "dataType" | "maxLength">): string =>
	maxLength !== null && lengthTypes.has(dataType)
		? `${dataType}(${maxLength})`
		: dataType;
