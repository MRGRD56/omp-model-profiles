/**
 * Builds the compiled OMP extension entrypoint declared in `package.json` (`src/extension.js`).
 *
 * OMP executes extensions inside its own compiled runtime, which only exposes part of its
 * `@oh-my-pi/*` package graph: package roots, the `pi-coding-agent` config/modes/utils
 * wildcards, and the `pi-catalog` subpaths. `@oh-my-pi/pi-tui/thinking` and
 * `@oh-my-pi/pi-tui/overlays/model-selector` are not exposed, so their upstream sources are
 * inlined from the installed package. Those sources import `@oh-my-pi/pi-agent-core/thinking`,
 * which is not exposed either, so the inlined copies are rewritten to the exposed
 * `@oh-my-pi/pi-agent-core` root that re-exports `ThinkingLevel`.
 *
 * All other host imports stay external and are resolved by OMP at runtime; the extension never
 * bundles a second copy of the host runtime. An unavailable host API fails the build explicitly.
 */
import * as path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "..");
const entrypoint = path.join(repoRoot, "src", "index.ts");
const outfile = path.join(repoRoot, "src", "extension.js");

/** pi-tui modules the OMP runtime does not expose; inlined from the installed upstream package. */
const INLINED_MODULES: readonly string[] = [
	"@oh-my-pi/pi-tui/thinking",
	"@oh-my-pi/pi-tui/overlays/model-selector",
];

/** Deep host module the inlined sources import but the OMP runtime does not expose. */
const AGENT_CORE_THINKING = "@oh-my-pi/pi-agent-core/thinking";
/** Exposed host root that re-exports everything the inlined sources need from the module above. */
const AGENT_CORE_ROOT = "@oh-my-pi/pi-agent-core";

/** Resolved files backing {@link INLINED_MODULES}. */
const INLINED_SOURCE_FILE = /@oh-my-pi[\\/]pi-tui[\\/]src[\\/](?:thinking|overlays[\\/]model-selector)\.ts$/;

const hostModules: Bun.BunPlugin = {
	name: "omp-host-modules",
	setup(build) {
		build.onResolve({ filter: /^@oh-my-pi\// }, args => {
			if (INLINED_MODULES.includes(args.path)) {
				// Resolved from the installed upstream package and inlined by the default loader.
				return undefined;
			}
			if (args.path === AGENT_CORE_THINKING) {
				// Never bundle or import this deep path: the host runtime does not expose it.
				throw new Error(
					`Unexpected import of ${AGENT_CORE_THINKING}; the inlined pi-tui sources must be rewritten to ${AGENT_CORE_ROOT}.`,
				);
			}
			// Every other host module is provided by the OMP runtime.
			return { path: args.path, external: true };
		});

		// Bun preserves the original specifier of an external import, so rewrite the inlined sources.
		build.onLoad({ filter: INLINED_SOURCE_FILE }, async args => ({
			contents: (await Bun.file(args.path).text()).replaceAll(
				`"${AGENT_CORE_THINKING}"`,
				`"${AGENT_CORE_ROOT}"`,
			),
			loader: "ts" as const,
		}));
	},
};

const result = await Bun.build({
	entrypoints: [entrypoint],
	outdir: path.dirname(outfile),
	naming: path.basename(outfile),
	target: "bun",
	format: "esm",
	plugins: [hostModules],
});

if (!result.success) {
	for (const log of result.logs) {
		console.error(String(log));
	}
	throw new Error("Build failed.");
}

const bundle = await Bun.file(outfile).text();
const unresolved = [...INLINED_MODULES, AGENT_CORE_THINKING].filter(specifier =>
	bundle.includes(`"${specifier}"`),
);
if (unresolved.length > 0) {
	throw new Error(`Compiled entrypoint still imports host modules OMP does not expose: ${unresolved.join(", ")}`);
}

console.log(`Built ${path.relative(repoRoot, outfile)} (${Bun.file(outfile).size} bytes).`);
