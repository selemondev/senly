import "@senly/ui/tokens.css";
import "./styles/studio.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { StudioApp } from "./app";

const container = document.querySelector("#root");
if (container === null) {
	throw new Error("studio: #root is missing from index.html");
}

createRoot(container).render(
	<StrictMode>
		<StudioApp />
	</StrictMode>,
);
