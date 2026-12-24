import { Ingestion, redisStore } from "@senlys/ingestion";
import { Redis } from "ioredis";

import { billing } from "./billing";

const url = process.env.INGESTION_REDIS_URL;
const storeId = process.env.INGESTION_STORE_ID;
if (!url || !storeId) {
	throw new Error("Set INGESTION_REDIS_URL and INGESTION_STORE_ID");
}

const redis = new Redis(url);
export const ingestion = Ingestion({
	billing,
	store: redisStore(redis, { storeId }),
});

export async function closeIngestion() {
	try {
		await ingestion.close();
	} finally {
		redis.disconnect();
		await billing.close();
	}
}
