export const STARTER_SOURCE = `import {
	column,
	defineTable,
	foreignKey,
	index,
	positive,
	unique,
} from "@senly/schema";

export const customers = defineTable(
	"customers",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		email: column.string("email", { length: 320 }).notNull(),
		name: column.string("name", { length: 120 }),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [unique("customers_email_key").on(table.email)],
);

export const subscriptions = defineTable(
	"subscriptions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		plan: column.string("plan", { length: 64 }).notNull(),
		status: column
			.enum("status", ["trialing", "active", "past_due", "canceled"] as const, {
				enumName: "subscription_status",
			})
			.notNull()
			.default("trialing"),
		quantity: column.integer("quantity").notNull().default(1),
		currentPeriodEnd: column.timestamptz("current_period_end").notNull(),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [
		foreignKey("subscriptions_customer_fk")
			.columns(table.customerId)
			.references((schema) => schema.customers!.id!)
			.onDelete("cascade"),
		index("subscriptions_customer_idx").on(table.customerId),
	],
);

export const invoices = defineTable(
	"invoices",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		subscriptionId: column.uuid("subscription_id").notNull(),
		number: column.string("number", { length: 32 }).notNull(),
		amountDue: column.integer("amount_due").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		paid: column.boolean("paid").notNull().default(false),
		dueOn: column.date("due_on").notNull(),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [
		foreignKey("invoices_subscription_fk")
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptions!.id!)
			.onDelete("restrict"),
		unique("invoices_number_key").on(table.number),
		positive("invoices_amount_due_positive", table.amountDue),
	],
);
`;

export interface QuickEdit {
	id: "add-column" | "change-type" | "add-index" | "rename-table";
	label: string;
	apply(source: string): string;
}

interface TableBlock {
	name: string;
	/** Offsets of the quoted table name, quotes excluded. */
	nameStart: number;
	nameEnd: number;
	/** The block runs to the next `defineTable(` or the end of the source. */
	end: number;
}

const TABLE_START = /defineTable\(\s*(["'])([^"'\n]+)\1/g;
const COLUMN_KEY =
	/^([ \t]*)(\w+):\s*column\s*\.\s*\w+\(\s*(["'])([^"'\n]+)\3/gm;

const tableBlocks = (source: string): TableBlock[] => {
	const starts = [...source.matchAll(TABLE_START)];
	return starts.map((match, position) => {
		const nameStart = match.index + match[0].length - 1 - match[2]!.length;
		return {
			name: match[2]!,
			nameStart,
			nameEnd: nameStart + match[2]!.length,
			end: starts[position + 1]?.index ?? source.length,
		};
	});
};

const columnsOf = (source: string, block: TableBlock) =>
	[...source.slice(block.nameEnd, block.end).matchAll(COLUMN_KEY)].map(
		(match) => ({
			indent: match[1]!,
			key: match[2]!,
			name: match[4]!,
		}),
	);

/** Offset of the bracket closing the one at `open`, skipping string literals. */
const closingBracket = (source: string, open: number): number => {
	const openers = "{[(";
	const closers = "}])";
	const stack: string[] = [];
	for (let at = open; at < source.length; at += 1) {
		const char = source[at]!;
		if (char === '"' || char === "'" || char === "`") {
			at = source.indexOf(char, at + 1);
			if (at === -1) return -1;
			continue;
		}
		const opener = openers.indexOf(char);
		if (opener !== -1) stack.push(closers[opener]!);
		else if (char === stack.at(-1)) {
			stack.pop();
			if (stack.length === 0) return at;
		}
	}
	return -1;
};

/** Inserts `entry` as the last item of the object or array literal closing at `close`. */
const appendEntry = (
	source: string,
	close: number,
	entry: string,
	indent: string,
): string => {
	let last = close - 1;
	while (last >= 0 && /\s/.test(source[last]!)) last -= 1;
	const opensEmpty = "{[".includes(source[last]!);
	const comma = source[last] === "," || opensEmpty ? "" : ",";
	return `${source.slice(0, last + 1)}${comma}\n${indent}${entry},${source.slice(last + 1)}`;
};

const ensureImported = (source: string, name: string): string => {
	const named = /import\s*\{([^}]*)\}\s*from\s*["']@senly\/schema["']/.exec(
		source,
	);
	if (!named || new RegExp(`\\b${name}\\b`).test(named[1]!)) return source;
	const list = named[1]!;
	const at = named.index + named[0].indexOf("{") + 1 + list.trimEnd().length;
	const separator = list.trimEnd().endsWith(",") ? " " : ", ";
	return `${source.slice(0, at)}${separator}${name}${source.slice(at)}`;
};

const NEW_COLUMNS = [
	{ key: "country", line: 'country: column.string("country", { length: 2 })' },
	{ key: "phone", line: 'phone: column.string("phone", { length: 32 })' },
	{ key: "taxId", line: 'taxId: column.string("tax_id", { length: 32 })' },
	{ key: "notes", line: 'notes: column.text("notes")' },
];

const addColumn = (source: string): string => {
	const blocks = tableBlocks(source);
	const block = blocks.find((entry) => entry.name === "customers") ?? blocks[0];
	if (!block) return source;
	const open = source.indexOf("{", block.nameEnd);
	const close = open === -1 ? -1 : closingBracket(source, open);
	if (close === -1 || close > block.end) return source;
	const columns = columnsOf(source, block);
	const keys = new Set(columns.map((entry) => entry.key));
	const next = NEW_COLUMNS.find((entry) => !keys.has(entry.key));
	if (!next) return source;
	return appendEntry(source, close, next.line, columns[0]?.indent ?? "\t\t");
};

const changeType = (source: string): string => {
	const integers = [
		...source.matchAll(/column\s*\.\s*integer\(\s*(["'])([^"'\n]+)\1\s*\)/g),
	];
	const integer =
		integers.find((match) => match[2]!.includes("amount")) ?? integers[0];
	if (integer) {
		const replacement = `column.decimal("${integer[2]}", { precision: 12, scale: 2 })`;
		return `${source.slice(0, integer.index)}${replacement}${source.slice(integer.index + integer[0].length)}`;
	}
	const string =
		/column\s*\.\s*string\(\s*(["'])([^"'\n]+)\1\s*,\s*\{\s*length:\s*\d+\s*\}\s*\)/.exec(
			source,
		);
	if (!string) return source;
	return `${source.slice(0, string.index)}column.text("${string[2]}")${source.slice(string.index + string[0].length)}`;
};

const addIndex = (source: string): string => {
	const blocks = tableBlocks(source);
	const block =
		blocks.find((entry) => entry.name === "invoices") ?? blocks.at(-1);
	if (!block) return source;
	const text = source.slice(block.nameEnd, block.end);
	const covered = new Set(
		[...text.matchAll(/\.on\(\s*table\.(\w+)/g)].map((match) => match[1]),
	);
	const column = columnsOf(source, block).find(
		(entry) => entry.key !== "id" && !covered.has(entry.key),
	);
	if (!column) return source;
	const entry = `index("${block.name}_${column.name}_idx").on(table.${column.key})`;
	const withImport = ensureImported(source, "index");
	const shift = withImport.length - source.length;
	const start = block.nameEnd + shift;
	const end = block.end + shift;

	const extras = /\(\s*table\s*\)\s*=>\s*\[/.exec(withImport.slice(start, end));
	if (extras) {
		const open = start + extras.index + extras[0].length - 1;
		const close = closingBracket(withImport, open);
		if (close === -1) return source;
		const indent = /\n([ \t]*)\S/.exec(withImport.slice(open, close))?.[1];
		return appendEntry(withImport, close, entry, indent ?? "\t\t");
	}
	const open = withImport.indexOf("{", start);
	const close = open === -1 ? -1 : closingBracket(withImport, open);
	if (close === -1 || close > end) return source;
	return `${withImport.slice(0, close + 1)},\n\t(table) => [${entry}]${withImport.slice(close + 1)}`;
};

// Renames a table no other table references, with the constraint names it prefixes, so the rename refusal is the plan's only one.
const renameTable = (source: string): string => {
	const blocks = tableBlocks(source);
	const referenced = new Set(
		[...source.matchAll(/schema\s*\.\s*(\w+)/g)].map((match) => match[1]),
	);
	const block =
		blocks.findLast((entry) => {
			const key = /(\w+)\s*=\s*defineTable\(\s*$/.exec(
				source.slice(0, entry.nameStart - 1),
			)?.[1];
			return key === undefined || !referenced.has(key);
		}) ?? blocks.at(-1);
	if (!block) return source;
	const renamed =
		block.name === "invoices"
			? "bills"
			: block.name === "bills"
				? "invoices"
				: `${block.name}_v2`;
	const rest = source
		.slice(block.nameEnd, block.end)
		.replaceAll(`"${block.name}_`, `"${renamed}_`)
		.replaceAll(`'${block.name}_`, `'${renamed}_`);
	return `${source.slice(0, block.nameStart)}${renamed}${rest}${source.slice(block.end)}`;
};

export const QUICK_EDITS: readonly QuickEdit[] = [
	{ id: "add-column", label: "Add a column", apply: addColumn },
	{ id: "change-type", label: "Change a type", apply: changeType },
	{ id: "add-index", label: "Add an index", apply: addIndex },
	{ id: "rename-table", label: "Rename a table", apply: renameTable },
];
