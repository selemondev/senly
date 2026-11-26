import * as z from "zod";

import { PROVIDER_CATALOG } from "@/core/providers/catalog";

export const PUBLISHED_PROVIDER: string = PROVIDER_CATALOG[0]!.adapterId;

export const publishedProviderSchema = z.string().min(1);

export const publishedCallbackKindSchema = z.string().min(1);
