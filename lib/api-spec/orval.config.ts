/**
 * Orval codegen config for the API spec.
 * Generates two outputs from openapi.yaml: a react-query client (api-client-react,
 * using the customFetch mutator) and Zod validators + TS types (api-zod).
 * Run via `pnpm --filter @workspace/api-spec run codegen`.
 */
import { defineConfig } from "orval";
import path from "path";

const root = path.resolve(__dirname, "..", "..");
const apiClientReactSrc = path.resolve(root, "lib", "api-client-react", "src");
const apiZodSrc = path.resolve(root, "lib", "api-zod", "src");
const openapiPath = path.resolve(__dirname, "openapi.yaml");

// NOTE: openapi.yaml already declares `info.title: Api`, which is what our
// exports assume (generated output is `api.ts`). Older configs ran an inline
// `transformer` function to force-set the title, but orval 8+ requires
// `transformer` to be a path string to a module — passing a function silently
// breaks input resolution. Since the title is already correct in the spec,
// we just drop the transformer entirely.

export default defineConfig({
  "api-client-react": {
    input: openapiPath,
    hooks: {
      afterAllFilesWrite: "node ./scripts/preserve-query-enablement.mjs",
    },
    output: {
      // Keep the hand-owned package barrel outside Orval's workspace writer.
      target: path.resolve(apiClientReactSrc, "generated"),
      client: "react-query",
      mode: "split",
      baseUrl: "/api",
      clean: true,
      formatter: "prettier",
      override: {
        fetch: {
          includeHttpResponseReturnType: false,
        },
        mutator: {
          path: path.resolve(apiClientReactSrc, "custom-fetch.ts"),
          name: "customFetch",
        },
      },
    },
  },
  zod: {
    input: openapiPath,
    output: {
      client: "zod",
      target: path.resolve(apiZodSrc, "generated"),
      schemas: { path: path.resolve(apiZodSrc, "generated/types"), type: "typescript" },
      mode: "split",
      clean: true,
      formatter: "prettier",
      override: {
        // This operation has both path and query parameters. Orval otherwise
        // emits a path validator and a query TS type with the same exported
        // name. The route already validates requestId with z.uuid(); retain
        // generated query/response schemas without that duplicate path export.
        operations: {
          getQorOperation: { zod: { generate: { param: false } } },
        },
        zod: {
          // Preserve the existing validator API when upgrading the generator.
          // This selects emitted syntax, not the patched Zod 4 runtime version.
          version: 3,
          coerce: {
            // HTTP string parameters already arrive as strings. The patched
            // Zod release no longer exposes UUID methods on coerced strings.
            // Preserve numeric/boolean coercion and validate string formats
            // directly, rather than emitting incompatible .coerce.string().
            query: ['boolean', 'number'],
            param: ['boolean', 'number'],
          },
        },
        useDates: true,
      },
    },
  },
});
