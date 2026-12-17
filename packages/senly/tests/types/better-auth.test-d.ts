import type { Session, User } from "better-auth";
import { expectTypeOf } from "vitest";

import type {
	BetterAuthBaseSession,
	BetterAuthSession,
	BetterAuthUser,
} from "@/plugins/better-auth/types";

declare const user: User;
declare const session: Session;

expectTypeOf(user).toExtend<BetterAuthUser>();
expectTypeOf(session).toExtend<BetterAuthBaseSession>();
expectTypeOf({ session, user }).toExtend<BetterAuthSession>();

expectTypeOf<BetterAuthUser>().toExtend<User>();
expectTypeOf<BetterAuthBaseSession>().toExtend<Session>();
