import type { FieldMeta, TableMeta } from "./metadata.ts";

export const field: FieldMeta = {
	accessed: "accessed",
	assigned: 1,
	counted: 0,
	destructured: "destructured",
	renamed: "renamed",
	keyed: "keyed",
	literalOnly: "literalOnly",
	throughGeneric: "throughGeneric",
	nested: { inner: "inner", innerUnread: "innerUnread" },
	callback: () => {},
	allowed: "allowed",
};

const readGeneric = <T extends FieldMeta>(meta: T) => meta.throughGeneric;

export const readField = (
	meta: FieldMeta,
	partial: Partial<FieldMeta>,
	table: TableMeta,
) => {
	const { destructured, renamed: alias } = meta;
	meta.assigned = 2;
	meta.counted += 1;
	delete meta.deleted;
	return [
		meta.accessed,
		destructured,
		alias,
		meta["keyed"],
		partial.throughPartial,
		readGeneric(meta),
		meta.nested.inner,
		meta.callback,
		table.kind,
		"checkedWithIn" in table,
	];
};
