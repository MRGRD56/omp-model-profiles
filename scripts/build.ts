/**
 * Builds the compiled OMP extension entrypoint declared in `package.json` (`src/extension.js`).
 *
 * The binary provides the shared JSX runtime, UI widgets and model services. Only
 * the pinned coding-agent thinking metadata leaf is absent from its import map.
 * Inline that leaf, keeping the host's ThinkingLevel and all other host modules external.
 */
import * as path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "..");
const entrypoint = path.join(repoRoot, "src", "index.ts");
const outfile = path.join(repoRoot, "src", "extension.js");

const THINKING_METADATA = "@oh-my-pi/pi-coding-agent/thinking/levels";
const THINKING_SOURCE = /@oh-my-pi[\\/]pi-coding-agent[\\/]src[\\/]thinking[\\/]levels\.ts$/;
const AGENT_CORE_THINKING = "@oh-my-pi/pi-agent-core/thinking";
const AGENT_CORE_ROOT = "@oh-my-pi/pi-agent-core";

// Runtime imports from the compiled host's import map, not npm's broader exports map.
const hostImports = new Set([
	AGENT_CORE_ROOT,
	"@oh-my-pi/pi-catalog/effort",
	"@oh-my-pi/pi-catalog/model-thinking",
	"@oh-my-pi/pi-catalog/models",
	"@oh-my-pi/pi-coding-agent",
	"@oh-my-pi/pi-coding-agent/config/model-roles",
	"@oh-my-pi/pi-coding-agent/config/model-selector",
	"@oh-my-pi/pi-coding-agent/config/model-settings",
	"@oh-my-pi/pi-coding-agent/config/registry",
	"@oh-my-pi/pi-coding-agent/modes/model-browser-source",
	"@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser",
	"@oh-my-pi/pi-coding-agent/session/settings",
	"@oh-my-pi/pi-coding-agent/utils/atomic-file",
	"@oh-my-pi/pi-tui",
	"@oh-my-pi/pi-tui/jsx-runtime",
	"@oh-my-pi/pi-tui/term/paint",
	"@oh-my-pi/pi-tui/term/widgets",
	"@oh-my-pi/pi-tui/text/width",
	"@oh-my-pi/pi-utils",
]);

const hostModules: Bun.BunPlugin = {
	name: "omp-host-modules",
	setup(build) {
		build.onResolve({ filter: /^@oh-my-pi\// }, args => {
			if (args.path === THINKING_METADATA) return undefined;
			if (!hostImports.has(args.path)) throw new Error(`Unverified OMP runtime import: ${args.path}`);
			return { path: args.path, external: true };
		});

		build.onLoad({ filter: THINKING_SOURCE }, async ({ path: sourcePath }) => {
			const source = await Bun.file(sourcePath).text();
			const upstreamImport = JSON.stringify(AGENT_CORE_THINKING);
			if (!source.includes(upstreamImport)) throw new Error(`Unexpected thinking metadata imports: ${sourcePath}`);
			return { contents: source.replaceAll(upstreamImport, JSON.stringify(AGENT_CORE_ROOT)), loader: "ts" };
		});
	},
};

const result = await Bun.build({
	entrypoints: [entrypoint],
	target: "bun",
	format: "esm",
	define: { "process.env.NODE_ENV": JSON.stringify("production") },
	metafile: true,
	plugins: [hostModules],
});

if (!result.success) {
	for (const log of result.logs) {
		console.error(String(log));
	}
	throw new Error("Build failed.");
}

const [bundle] = result.outputs;
const metadata = result.metafile;
if (result.outputs.length !== 1 || !bundle || !metadata) throw new Error("Expected one compiled entrypoint");
for (const input of Object.values(metadata.inputs)) {
	for (const { path: specifier, external } of input.imports) {
		if (external && specifier.startsWith("@oh-my-pi/") && !hostImports.has(specifier)) {
			throw new Error(`Compiled entrypoint contains an unverified host import: ${specifier}`);
		}
	}
}
await Bun.write(outfile, bundle);

console.log(`Built ${path.relative(repoRoot, outfile)} (${Bun.file(outfile).size} bytes).`);
