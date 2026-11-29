import { loadBullmq } from "@/core/queue/bullmq";

// Trade-off: every test file pays the bullmq import, since without --isolate this preload runs once, for the first file only.
await loadBullmq();
