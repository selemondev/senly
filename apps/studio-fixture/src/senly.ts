import { daraja } from "@senly/provider/daraja";
import { simulator } from "@senly/provider/testing";

import { createFixtureSenly } from "./create-senly";

export const senly = createFixtureSenly({ daraja: simulator(daraja()) });

if (process.env.SENLY_INTROSPECT !== "1") await senly.$context;
