import { buttonVariants } from "@senly/ui/button";
import { Link, useLocation } from "@tanstack/react-router";
import type { ReactElement } from "react";

import { initialCustomersSearch } from "../routes/customers/search";

/** A route nothing matches: say where the reader is and give one way out. */
export const NotFoundPage = (): ReactElement => {
	const { pathname } = useLocation();
	return (
		<div className="studio-state">
			<h1 className="studio-state__title" tabIndex={-1}>
				Page not found
			</h1>
			<p className="studio-state__body">
				Nothing lives at <code translate="no">{pathname}</code>.
			</p>
			<div className="studio-state__actions">
				<Link
					to="/customers"
					search={initialCustomersSearch}
					className={buttonVariants({ variant: "outline" })}
				>
					Go to customers
				</Link>
			</div>
		</div>
	);
};
