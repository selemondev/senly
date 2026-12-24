import { initializeRedisStore } from "@senlys/ingestion";
import { Redis } from "ioredis";

const url = process.env.INGESTION_REDIS_URL;
if (!url) throw new Error("Set INGESTION_REDIS_URL");

const redis = new Redis(url);
try {
	const storeId = await initializeRedisStore(redis);
	console.log(`INGESTION_STORE_ID=${storeId}`);
} finally {
	redis.disconnect();
}
