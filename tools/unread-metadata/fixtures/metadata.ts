export interface FieldMeta {
	accessed: string;
	assigned: number;
	counted: number;
	deleted?: boolean;
	destructured: string;
	renamed: string;
	keyed: string;
	literalOnly: string;
	throughPartial?: string;
	throughGeneric: string;
	nested: { inner: string; innerUnread: string };
	callback: (input: { argument: string }) => void;
	allowed: string;
}

export type TableMeta =
	| { kind: "one"; checkedWithIn: string }
	| { kind: "many" };
