import "@senly/ui/tokens.css";
import "./styles/studio.css";
import "./styles/actions.css";
import "./styles/dialogs.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { StudioApp } from "./app";
import { applyTheme, preferredTheme } from "./lib/theme";

const container = document.querySelector("#root");
if (container === null) {
	throw new Error("studio: #root is missing from index.html");
}

applyTheme(preferredTheme());

createRoot(container).render(
	<StrictMode>
		<StudioApp />
	</StrictMode>,
);
