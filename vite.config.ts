import { configDefaults, defineConfig, lazyPlugins } from "vite-plus";
import vinext from "vinext";
import { cloudflare } from "@cloudflare/vite-plugin";
import { responseStoreServiceBinding } from "./cloudflare.config";
import { responseStoreAdapter } from "@vinext/cloudflare/cache/response-store-adapter";
import { imagesOptimizer } from "@vinext/cloudflare/images/images-optimizer";

// Vitest sets VITEST. The framework build owns JSX and `@/` resolution, so these are test-only.
const under_test = Boolean(process.env.VITEST);

// vinext can't rewrite imports from lucide's index (it reads the CommonJS build and finds no exports),
// so one icon loads all of them: thousands of modules on every dev server start.
const no_lucide_index = {
  name: "lucide-react",
  message: 'Import the icon itself: import XIcon from "lucide-react/icons/x".',
};

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {},
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
      "no-restricted-imports": ["error", { paths: [no_lucide_index] }],
    },
    options: { typeAware: true, typeCheck: true },
    overrides: [
      {
        // ADR-0001: a session read makes a render dynamic and uncacheable. This is the fast
        // per-file signal; app/public-routes.test.ts checks the whole import graph.
        files: ["app/(site)/**", "components/shell/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              // This list replaces the general one above for these files.
              paths: [
                no_lucide_index,
                {
                  name: "@/server/auth/session",
                  message: "Public routes are session-free (ADR-0001).",
                },
                { name: "next/headers", message: "Public routes are session-free (ADR-0001)." },
              ],
            },
          ],
        },
      },
    ],
  },
  test: {
    exclude: [...configDefaults.exclude, ".references/**", ".cloudflare/**", "docs/private/**"],
    globalSetup: ["server/db/test-snapshot.ts"],
    // Starting pglite takes seconds on Windows when every worker is busy.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // The e2e cases wait on the response store; run them all at once.
    maxConcurrency: 64,
  },
  // Component tests import through the tsconfig `@/*` paths and need JSX compiled
  // (tsconfig keeps it as `preserve` for the framework build).
  resolve: under_test ? { tsconfigPaths: true } : undefined,
  oxc: under_test ? { jsx: { runtime: "automatic" } } : undefined,
  // Vite watches every file under the root, registering them one by one. The reference repos are
  // most of those files, and on Windows that alone blocked startup for most of a minute.
  server: { watch: { ignored: ["**/.references/**"] } },
  // vinext/Cloudflare plugins need workerd; unit tests run in plain Node.
  plugins: lazyPlugins(() =>
    under_test
      ? []
      : [
          vinext({
            cache: responseStoreAdapter(),
            images: { optimizer: imagesOptimizer() },
          }),
          cloudflare({
            auxiliaryWorkers: [{ config: responseStoreServiceBinding }],
            viteEnvironment: {
              name: "rsc",
              childEnvironments: ["ssr"],
            },
          }),
        ],
  ),
});
