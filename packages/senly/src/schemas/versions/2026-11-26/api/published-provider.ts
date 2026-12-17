import * as z from "zod";

import { PUBLISHED_PROVIDER_ADAPTER_ID } from "@/core/providers/published-provider";

export const PUBLISHED_PROVIDER: string = PUBLISHED_PROVIDER_ADAPTER_ID;

export const publishedProviderSchema = z.string().min(1);

export const publishedCallbackKindSchema = z.string().min(1);
