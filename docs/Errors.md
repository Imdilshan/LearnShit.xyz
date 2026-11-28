# Repository audit findings

The audit covered commit `e49d821` on November 28, 2026. It examined the visualizer, shared links, build and test tooling, and the books API.

## Runtime issues

### Deep recursion can exhaust the tracer's memory

The JavaScript tracer copies the full call stack into every recorded step. When the stack grows with each step, the number of stored frames grows quadratically. In bounded runs of the existing recursion fixture, the serialized trace grew from roughly 5 MB at 256 steps to 20 MB at 512 steps. The unrestricted test run exhausted Node's default heap, and the JavaScript recursion fixture also exhausted the heap when run on its own with a lower memory limit. The visualizer uses the same 5,000-step cap as the corpus, so a run can exhaust memory before reaching it. [Tracer snapshots](../src/engine/JSTracer.ts) · [Recursion fixture](../src/engine/__tests__/fixtures/javascript/e_deep_recursion.js) · [Visualizer run settings](../src/components/visualizer/VisualizerHeader.tsx)

### Overlapping JavaScript runs can receive the same trace

The JavaScript adapter reuses a worker and registers a separate message listener for each request. Worker replies carry no request ID, so every pending listener accepts the next result. In a worker-stub check, two requests expected outputs `1` and `2` and both received `1`. The timeout handler also leaves the listener attached and the worker running. The same check confirmed the worker remained alive after the request timed out. [JavaScript adapter](../src/engine/adapters/JavaScriptAdapter.ts) · [Worker response handling](../src/workers/js-tracer.worker.ts)

### Saved editor state overrides shared links

The editor reads a shared payload into its initial state and then merges the saved workspace over it. In a startup check with an existing local-storage entry, the URL decoded to the shared program but the editor loaded the older saved program. The incoming link can therefore show the wrong code to a returning visitor. [Editor store](../src/store/editorStore.ts)

### Shared links omit standard input and execution mode

The share payload stores the language, code, and function input. It omits standard input (`stdin`) and the execution mode override. A full-program example can open with missing or unrelated input, and any manually chosen execution mode falls back to auto-detection. [Share payload](../src/utils/shareLink.ts) · [Share action](../src/components/visualizer/VisualizerHeader.tsx) · [Editor defaults](../src/store/editorStore.ts)

## Build, tests, and CI

### A clean install cannot run the Python tests

The Python regression suites load Pyodide from `node_modules/.cache/pyodide`. The lockfile omits this runtime, so `npm ci` leaves the cache empty. A clean-install check failed during suite setup because `pyodide.mjs` was missing. The language corpus worker stub also leaves Python requests unanswered when that cache is absent, so those cases wait for a timeout. The audit temporarily supplied Pyodide `0.27.3`, matching the browser worker's version, to run the tests. [Python regression setup](../src/engine/__tests__/python_driver_syntax.test.ts) · [Corpus worker stub](../src/engine/__tests__/language_corpus.test.ts) · [Browser worker](../src/workers/pyodide-runner.worker.ts)

### Routine changes have no checked-in CI checks

The only checked-in GitHub Actions workflow syncs the book catalog. It runs on a schedule or dispatch event and installs dependencies, tests, and builds only when the generated catalog changes. Ordinary pull requests and pushes have no checked-in workflow coverage. [Catalog workflow](../.github/workflows/sync-books-catalog.yml)

### Lint includes intentionally invalid fixture code

`npm run lint` exits with a parse error on line 3 of `f_syntax_error_known_line.js`. That fixture is deliberately invalid so the tracer can be tested against a syntax error. Running Oxlint with `src/engine/__tests__/fixtures/**` excluded exited successfully with 70 warnings, including unused declarations and missing React hook dependencies. [Lint script](../package.json) · [Syntax-error fixture](../src/engine/__tests__/fixtures/javascript/f_syntax_error_known_line.js)

### The documented Node baseline is incompatible with locked dependencies

The README lists Node 18 or newer and recommends Node 20 or 22. The locked Babel packages require Node 22.18+ within the 22.x line or Node 24.11+, with additional version constraints from Vitest. `npm ci` warned that the host's Node 25 was outside Vitest's declared range. The build and tests reported here ran on Node `22.23.5`. [README prerequisites](../README.md) · [Dependency engine declarations](../package-lock.json)

### All routes load a large entry bundle

The production build emitted a single JavaScript entry bundle of about 1.72 MB minified and 439 kB gzipped. The app eagerly imports the visualizer, gallery, books, and other page components through that entry. Vite flagged the size and reported that static imports elsewhere made the Babel parser's dynamic imports ineffective for code splitting. The audit measured build output sizes only. [App route imports](../src/App.tsx) · [Tracer imports](../src/engine/JSTracer.ts)

### Prerendering opens a development WebSocket and logs the wrong route count

The build's prerender script starts a Vite server in middleware mode. In the audit sandbox, Vite attempted to bind the HMR WebSocket at `0.0.0.0:24678` and logged `EPERM`. The build still completed and generated nine page files plus `404.html`. The final log line reports nine generated routes even though the script writes ten route files. [Prerender script](../scripts/prerender.mjs)

## Language support and documentation

The README describes C++, Java, Go, and Rust in terms of planned containerized adapters. The current app runs these languages through experimental browser transpilers with limited coverage. With the six deep-recursion cases filtered out, the corpus reported the following fixture behavior. The suite treats failures already listed in `known-failing.json` as expected, so a passing test run can include unsupported programs. [README feature list](../README.md) · [Language support audit](language-support-matrix.md) · [Known failures](known-failing.json) · [Corpus assertions](../src/engine/__tests__/language_corpus.test.ts)

| Language | Fixtures meeting their behavior checks |
| --- | ---: |
| JavaScript | 40 of 40 |
| Python | 39 of 39 |
| C++ | 12 of 39 |
| Java | 11 of 39 |
| Go | 5 of 39 |
| Rust | 5 of 39 |

## Verification summary

| Check | Result |
| --- | --- |
| `npm run build` on Node 22.23.5 | Passed. All ten expected HTML files were inspected. |
| Python regression suite after `npm ci` | Failed during setup because Pyodide was missing. |
| `npm test` with Pyodide supplied | The language corpus worker exhausted Node's default heap. |
| `npm test -- -t '^(?!.* / e_deep_recursion).*'` with Pyodide supplied | 404 passed. Six recursion fixtures were filtered out. |
| `npm run lint` | Failed on the deliberate syntax-error fixture. Excluding the fixture directory yielded 70 warnings and no errors. |
| Books API smoke checks | The PDF proxy preserved a mocked `206 Partial Content` response, and the catalog returned its 108-entry static fallback after a mocked upstream failure. |
