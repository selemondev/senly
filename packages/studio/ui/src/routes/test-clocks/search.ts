import * as z from "zod";

import { columnsSearchField } from "../../lib/cursor-pager";

export const testClocksSearchSchema = z.object({
	columns: columnsSearchField,
});

export type TestClocksSearch = z.infer<typeof testClocksSearchSchema>;
