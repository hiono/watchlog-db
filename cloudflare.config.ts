import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "watchlog-db",
		compatibilityDate: "2026-12-07",
		entrypoint,
		env: {
			DB: bindings.d1({ name: "watchlog-db" }),
			INGEST_TOKEN: bindings.secret(),
			OPERATOR_TOKEN: bindings.secret(),
			INGEST_ACTOR: bindings.secret(),
			INGEST_CLIENT_ID: bindings.secret(),
			VIEWER_TOKEN: bindings.secret(),
			VIEWER_DATA_SOURCE_ID: bindings.secret(),
		},
		triggers: [{ type: "scheduled", schedule: "*/5 * * * *" }],
	},
});
