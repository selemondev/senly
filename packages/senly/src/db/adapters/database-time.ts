import * as z from "zod";

const timeRowSchema = z.object({ ms: z.coerce.number().finite() });
const timeRowsSchema = z.tuple([timeRowSchema], timeRowSchema);

const timeResultSchema = z.union([
	z.object({ rows: timeRowsSchema }),
	z.tuple([timeRowsSchema], z.unknown()),
]);

export const databaseTime = <Result>(result: Result): Date => {
	const parsed = timeResultSchema.parse(result);
	const [row] = Array.isArray(parsed) ? parsed[0] : parsed.rows;
	return new Date(Math.floor(row.ms));
};
