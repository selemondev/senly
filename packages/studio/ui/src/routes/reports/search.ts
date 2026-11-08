import * as z from "zod";

import { reportIntervalSchema } from "../../../../src/lanes/domain/contract";

export const reportsSearchSchema = z.object({
	interval: reportIntervalSchema.catch("month"),
});

export type ReportsSearch = z.infer<typeof reportsSearchSchema>;
