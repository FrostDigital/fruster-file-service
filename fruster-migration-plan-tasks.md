# Fruster File Service — Migration Plan

Generated: 2026-07-06
Service: fruster-file-service

## Current State Analysis

### File Inventory

- Total source files (excluding node_modules): ~35
- JavaScript files: 1 (`spec/support/spec-utils.js`)
- TypeScript files: ~34
- Test spec files: 8 (`spec/*.spec.ts`)
- `node_modules` not currently installed (`nodeModulesInstalled: false` in pre-flight state)

This service is **already TypeScript**. This plan does NOT contain generic ".js → .ts" conversion tasks except for the one remaining legacy JS file (`spec/support/spec-utils.js`), handled in the Testing phase.

### Architecture (important — read before implementing any handler task)

This service is a **hybrid HTTP + NATS bus service**. It runs its own Express HTTP server (for large file upload/download that shouldn't go over NATS) *and* subscribes to bus subjects for service-to-service calls. Two families of "handlers" exist and must NOT be treated the same:

1. **Express HTTP-native handlers** — take `(Request, Response)` from Express directly, stream binary data, use `express-fileupload`. These are registered in `file-service.ts` via `app.get(...)` / `app.post(...)`, NOT via `bus.subscribe`.
   - `lib/handlers/UploadFileHandler.ts`
   - `lib/handlers/GetImageHandler.ts`
   - `lib/handlers/GetFileByKeyHandler.ts`
   - **These must stay Express handlers.** Do not convert them to `@subscribe` bus decorators — they are not registered on the bus today and converting them would break streaming binary responses and multipart upload handling.

2. **Bus (NATS) handlers** — subscribe to NATS subjects via `fruster-bus`. Some already use the decorator pattern, some are registered manually in `file-service.ts`:
   - Already decorator-based (`@injectable()` + `@subscribe()`): `GetFilesHandler.ts`, `GetSignedUrlHandler.ts`, `IsProcessingCompletedHandler.ts`
   - Manually registered via `bus.subscribe(...)` in `file-service.ts`: `DeleteFilesHandler.ts` (bus-only), `UpdateImageHandler.ts` (bus subject that forwards an HTTP-shaped request — see `constants.endpoints.http.bus.UPDATE_IMAGE`)

**Critical constraint found during analysis**: There is **no dependency-injection container / `injections()` call anywhere in this codebase**. `fruster-decorators`' `@injectable`/`@inject` are NOT used for constructor injection anywhere in this repo today — the three already-decorated handlers only use `@injectable()` + `@subscribe()` and have zero constructor dependencies. `UpdateImageHandler` has constructor dependencies (`InMemoryImageCacheRepo`, `FileManager`) that are manually instantiated once in `file-service.ts` and passed in via `new UpdateImageHandler(inMemoryImageCacheRepo, fileManager)`, specifically to share a single repo instance across the HTTP and bus registration paths (see the comment in `file-service.ts` about references being lost for `InMemoryImageCacheRepo` during tests). **Do NOT introduce `@inject()`/DI-container tasks for `UpdateImageHandler`** — there is no container to inject from, and doing so would break the shared-instance behavior. Its modernization task keeps manual instantiation and constructor injection (plain, no decorator), and only adds `@injectable()` if/when it stops needing constructor args — which it does not. This is called out explicitly in its task below.

### Dependencies

Current legacy (non-scoped) Fruster packages (from pre-flight state, verified in `package.json`):

- `fruster-bus@0.7.13` → `@fruster/bus`
- `fruster-decorators@^0.1.6` → `@fruster/decorators`
- `fruster-errors@0.1.4` → `@fruster/errors`
- `fruster-health@0.2.1` → `@fruster/health`
- `fruster-log@ 0.1.2` → `@fruster/log`
- `fruster-test-utils@0.7.1` (devDependency) → `@fruster/test-utils`

Target: same six packages, scoped, latest available versions.

`typescript`, `ts-node`, `ts-node-dev` remain — this service intentionally runs via `ts-node` (start scripts), not `@fruster/runner`. This service does not use `@fruster/runner` at all; do not add it.

### Architecture summary

- Handlers: 8 files (`lib/handlers/*.ts`)
- Repositories: 2 files (`lib/repos/*.ts`, both in-memory, no DB)
- Managers: 1 file (`lib/managers/FileManager.ts`)
- Clients: 1 file (`lib/clients/S3Client.ts`)
- Models: 2 files (`lib/models/*.ts`)
- Schemas: 8 files (`schemas/*.ts` + `schemas/*.json`)
- Other: `lib/constants.ts`, `lib/docs.ts`, `lib/errors.ts`, `lib/util/utils.ts`, `conf.ts`, `app.ts`, `file-service.ts`

### Legacy Patterns Found

- [ ] CommonJS `require()` statements: 2 (`lib/errors.ts` — `require("fruster-errors")`; `app.ts` — `require("fruster-health")`), plus `require("./support/spec-utils")` / `require("request")` / `require("fs")` / `require("fruster-log")` inside `spec/support/spec-utils.js` and some spec files
- [ ] Legacy `fruster-*` (non-scoped) packages: 6 (see above)
- [ ] JSON schemas as raw `.json` files (not even wrapped as `.ts` object-literal modules): 4 — `schemas/UpdateImageRequest.json`, `schemas/UpdateImageResponse.json`, `schemas/UploadFileResponse.json`, `schemas/GetSignedUrlResponse.json`
- [ ] Schemas referenced only by bare string id in `lib/constants.ts` (relying on `.json` auto-load), rather than imported as an object: `"UpdateImageRequest"`, `"UploadFileResponse"`, `"GetSignedUrlResponse"`, `"UpdateImageResponse"` (implicitly via `$ref`)
- [ ] No build script / `noEmit: true` in tsconfig.json — there is no compiled output pipeline today; the service runs directly via `ts-node`
- [ ] `node_modules` not installed
- [ ] One remaining legacy `.js` test support file: `spec/support/spec-utils.js`
- [ ] Old test request fields used throughout specs: `skipOptionsRequest: true` present in every bus request in every spec

### Important note on the schema "modern" reference examples

The four schemas already in `.ts` form (`schemas/DeleteFilesRequest.ts`, `schemas/GetFilesResponse.ts`, `schemas/IsProcessingCompletedRequest.ts`, `schemas/IsProcessingCompletedResponse.ts`) are **NOT TypeScript `interface`/`type` declarations**. They are plain JSON-Schema object literals (`{ id, description, additionalProperties, properties, required }`) written in a `.ts` file and exported via `export default { ... }`, consumed at runtime by `fruster-bus`/`fruster-decorators` for request/response validation (ajv-based). This repository does **not** use the "TypeScript interfaces auto-generate JSON schema" pattern described in generic Fruster modernization guidance, and there is no `modernization/interface-migration.md` present in this repo to say otherwise.

**All 4 legacy `.json` schema conversions in this plan preserve the exact same object-literal-with-`id` shape** — only the file extension and export syntax change (JSON → `export default {...}` TS module). Do NOT convert these to `interface`/`type` declarations; doing so would silently break runtime request/response validation, since `fruster-bus` needs a live JS object (with `.id`) to register into its ajv schema registry, not a compile-time-only type.

---

## Migration Tasks

### Phase 0: Foundation

#### Task 0.1: Install npm dependencies

- [x] Run `npm install` to materialize `node_modules` before any later task attempts a build or type-check

**Context**: Pre-flight found `nodeModulesInstalled: false`. Every later verification step in this plan (`npx tsc --noEmit`, `npm run build`, `npm test`) requires a populated `node_modules`. This must run first and once, before package.json is edited, so we have a known-good baseline to diff against.

**File**: N/A (operates on the whole repo)

**Current State**: `node_modules` directory does not exist.

**Changes**:

1. Run:
   ```bash
   npm install
   ```
2. Confirm no fatal install errors (warnings about deprecated packages are expected and fine).

**Verification**:

- [x] `node_modules/` directory exists at repo root
- [x] `node_modules/.bin/tsc` exists
- [x] `npm ls --depth=0` runs without "missing" errors for top-level deps

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.nodeModulesInstalled`

---

#### Task 0.2: Configure tsconfig.json for a real build (flip `noEmit`, add `outDir`, scope `include`)

- [x] Update `tsconfig.json` so `tsc` can produce compiled output in `dist`, scoped to only the runtime source (not test specs)

**Context**: Pre-flight found `noEmitInTsconfig: true` and `noBuildScript: true` — there is currently no way to compile this service to JS; it only runs via `ts-node`. We need an actual `tsc` build for CI/build-verification purposes (Task 0.3 adds the npm script). Because `allowJs`/`checkJs` are both `true` and `spec/support/spec-utils.js` still exists as legacy JS at this point in the migration (it is only converted in the Testing phase, Task on `spec-utils.js`), and because spec files use patterns (`require`, loose typing) not meant to be shipped as build output, the build must be scoped via `include`/`exclude` to just the runtime code. This avoids the build checkpoint failing on test-only files before the Testing phase has run.

**File**: `tsconfig.json`

**Current State**:
```json
{
	"compilerOptions": {
		"target": "es5",
		"lib": ["esnext", "es2016"],
		"allowJs": true,
		"skipLibCheck": true,
		"esModuleInterop": true,
		"allowSyntheticDefaultImports": true,
		"strict": true,
		"forceConsistentCasingInFileNames": true,
		"module": "commonjs",
		"moduleResolution": "node",
		"resolveJsonModule": true,
		"isolatedModules": true,
		"noEmit": true,
		"experimentalDecorators": true,
		"checkJs": true
	},
	"exclude": ["./node_modules/*"]
}
```

**Changes**:

1. Remove `"noEmit": true` (or set to `false` — removing the line is preferred for clarity).
2. Add `"outDir": "dist"`.
3. Keep `"target": "es5"` as-is — do NOT bump to ES2015+ (this is a hard Fruster requirement independent of this task).
4. Add an explicit `"include"` so the build only compiles runtime source, not specs:
   ```json
   "include": [
     "app.ts",
     "conf.ts",
     "file-service.ts",
     "lib/**/*.ts",
     "schemas/**/*.ts"
   ]
   ```
5. Update `"exclude"` to also exclude `dist` and `spec`:
   ```json
   "exclude": ["./node_modules/*", "dist", "spec"]
   ```
6. Final file should look like:
   ```json
   {
   	"compilerOptions": {
   		"target": "es5",
   		"lib": ["esnext", "es2016"],
   		"allowJs": true,
   		"skipLibCheck": true,
   		"esModuleInterop": true,
   		"allowSyntheticDefaultImports": true,
   		"strict": true,
   		"forceConsistentCasingInFileNames": true,
   		"module": "commonjs",
   		"moduleResolution": "node",
   		"resolveJsonModule": true,
   		"isolatedModules": true,
   		"outDir": "dist",
   		"experimentalDecorators": true,
   		"checkJs": true
   	},
   	"include": [
   		"app.ts",
   		"conf.ts",
   		"file-service.ts",
   		"lib/**/*.ts",
   		"schemas/**/*.ts"
   	],
   	"exclude": ["./node_modules/*", "dist", "spec"]
   }
   ```

**Verification**:

- [x] `tsconfig.json` has no `noEmit` key (or it is `false`)
- [x] `tsconfig.json` has `"outDir": "dist"`
- [x] `"target"` is still `"es5"` (not ES2015+)
- [x] Running `npx tsc -p .` (after Task 0.1) produces a `dist/` folder containing compiled `.js` files for `app.ts`, `conf.ts`, `file-service.ts`, `lib/**`, `schemas/**`
- [x] `dist/spec` does NOT get created (spec is excluded)
- [x] `dist` is already covered by `.gitignore` (confirmed already present — no action needed, `gitignoreUpdated: true` per pre-flight state)

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.noBuildScript`, `noEmitInTsconfig`

---

#### Task 0.3: Add `build` script and align start scripts with compiled output

- [x] Add a `"build"` script using `tsc` and verify start scripts are consistent with the new build output

**Context**: There is currently no `build` script (`noBuildScript: true`). This service intentionally continues to run via `ts-node` for `start`/`start:watch` (do not introduce `@fruster/runner` — it is not used anywhere in this codebase and is out of scope). The `build` script is added so CI / Docker images can type-check and optionally run compiled output, and so a build-verification checkpoint is possible for this migration.

**File**: `package.json`

**Current State**:
```json
"scripts": {
	"start": "ts-node ./app.ts",
	"start:watch": "ts-node-dev ./app.ts",
	"test": "nyc --reporter=html --check-coverage --lines 80 ts-node ./spec/support/jasmine-runner.ts",
	"test:watch": "ts-node-dev --respawn --no-notify ./spec/support/jasmine-runner.ts"
}
```

**Changes**:

1. Add a `build` script:
   ```json
   "build": "tsc -p ."
   ```
2. Add a `start:dist` script so compiled output is runnable (useful for Docker / production, optional but recommended alongside the existing `ts-node`-based `start`):
   ```json
   "start:dist": "node ./dist/app.js"
   ```
3. Leave `start`, `start:watch`, `test`, `test:watch` unchanged — they continue to use `ts-node`/`ts-node-dev` directly. Do NOT replace these with `@fruster/runner` — this project does not use that tool.
4. Resulting `scripts` block:
   ```json
   "scripts": {
   	"start": "ts-node ./app.ts",
   	"start:watch": "ts-node-dev ./app.ts",
   	"start:dist": "node ./dist/app.js",
   	"build": "tsc -p .",
   	"test": "nyc --reporter=html --check-coverage --lines 80 ts-node ./spec/support/jasmine-runner.ts",
   	"test:watch": "ts-node-dev --respawn --no-notify ./spec/support/jasmine-runner.ts"
   }
   ```

**Verification**:

- [x] `npm run build` completes with exit code 0 and produces `dist/app.js`
- [x] `package.json` still has `start`, `start:watch`, `test`, `test:watch` scripts using `ts-node`/`ts-node-dev` (unchanged)
- [x] No script references `fruster-runner` (not used in this project)

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.noBuildScript`

---

#### Task 0.3.1: Verify `@fruster/*` package API surfaces before mass import-rename

- [x] Install each `@fruster/*` scoped package temporarily and inspect its actual exports/type declarations to confirm compatibility with the assumed drop-in replacement of the corresponding non-scoped `fruster-*` package, before Tasks 0.4–0.9 rename imports across the codebase

**RESULT (recorded during execution)**:

**⚠️ All six packages' `latest` dist-tag currently resolves to a prerelease/alpha version** — `@fruster/bus`, `@fruster/decorators`, `@fruster/health`, `@fruster/log`, `@fruster/test-utils` all resolve to `1.2.0-alpha.0`; `@fruster/errors` resolves to `1.0.0-alpha.8` and is additionally flagged by npm as **deprecated** ("Package no longer supported. Contact Support..."). This is a go/no-go consideration for the user independent of API-shape compatibility — pinning `"^X.Y.Z"` against an alpha in Tasks 0.4–0.9 means riding a prerelease line, and `@fruster/errors` carries an explicit deprecation notice from the registry.

| Package | Verdict | Reason |
|---|---|---|
| `@fruster/bus` (1.2.0-alpha.0) | **Diverged** | Three call-shape breaks, not just a specifier rename: (1) `bus.publish()` changed from `(subject, message)` to a single `{ subject, message }` options object (1 call site: `lib/managers/FileManager.ts:172`); (2) `SubscribeOptions` no longer has a `forwardToHttp` field at all (confirmed removed from both `.d.ts` and compiled `.js`) — breaks 2 subscriptions in `file-service.ts` (`HEALTH`, `UPLOAD_FILE`); (3) `RequestOptions`/`TestRequestOptions` no longer has `skipOptionsRequest`, which every `bus.request`/`testBus.request` call site passes — breaks 6 spec files under TS excess-property checking. Task 0.4 updated for all three. |
| `@fruster/decorators` (1.2.0-alpha.0) | **Compatible** | `injectable()` and `subscribe(options)` named exports match current usage exactly; no handler in this repo uses the removed `forwardToHttp` field via decorators. Task 0.5 unchanged. |
| `@fruster/errors` (1.0.0-alpha.8, deprecated) | **Compatible** (API shape) | Default export (`export =`) is still a callable factory taking `ErrorModel[]` and returning `.get()`/`.notFound()`/`.internalServerError()`/`.badRequest()` — exact match to current usage and to Task 0.6's proposed code. Task 0.6 unchanged. Deprecation warning flagged above for user awareness. |
| `@fruster/health` (1.2.0-alpha.0) | **Diverged** | No default export — only named exports `start`, `getHealth`, `fail`. Task 0.7 previously hedged between default-import and namespace-import forms; corrected to mandate `import * as health from "@fruster/health"` (default import would silently resolve to `undefined` at runtime). Task 0.7 updated. |
| `@fruster/log` (1.2.0-alpha.0) | **Compatible** | Uses `export =` (namespace, CJS-style); with `esModuleInterop: true` (confirmed in `tsconfig.json`), both `import * as log from` and `import log from` styles resolve correctly, and all methods this repo calls (`info`, `error`, `warn`, `debug`, `silly`) exist. Task 0.8 unchanged. |
| `@fruster/test-utils` (1.2.0-alpha.0) | **Compatible** | Default export exposes `startBeforeAll`/`startBeforeEach` with an options shape (`mockNats`, `service`, `bus`, etc.) matching every spec file's actual usage. Task 0.9 unchanged. |

Disposable install fully removed after inspection; `package.json`/`package-lock.json` verified byte-identical to their pre-task state (only the pre-existing, unrelated `build`/`start:dist` script lines remain, from before this task ran).

**Context**: Tasks 0.4–0.9 assume each `@fruster/*` scoped package is a drop-in replacement for its legacy non-scoped counterpart — same exported names, same call shapes, only the import specifier changes. This assumption is unverified: `node_modules` did not contain these scoped packages during planning (Task 0.1 only installs the *current*, legacy `package.json`, which still lists the non-scoped `fruster-*` packages — the `@fruster/*` packages are not present in `node_modules` yet at this point either). This task must actively obtain each scoped package's real published code/type declarations (not just `npm view` metadata, which does not show named-export shape) and diff it against the specific import/usage shape each legacy package's call sites rely on. If any package's API has diverged, this task must flag it and adjust the corresponding Task(s) 0.4–0.9 accordingly rather than proceeding with a blind rename.

**File**: N/A (research/verification task; may produce edits to Tasks 0.4–0.9 below if divergence is found)

**Current State**: `package.json` still lists only the legacy non-scoped packages (see Task 0.1's baseline). None of the six `@fruster/*` scoped packages are installed anywhere yet.

**Changes**:

1. For each of the six packages, install the scoped package on the side (without committing it to `package.json` yet) so its real code and `.d.ts` files can be inspected, e.g.:
   ```bash
   npm view @fruster/bus versions --json          # confirm it exists & latest version
   npm install --no-save @fruster/bus@latest @fruster/decorators@latest @fruster/errors@latest @fruster/health@latest @fruster/log@latest @fruster/test-utils@latest
   ```
   `--no-save` keeps `package.json`/`package-lock.json` untouched — this is a disposable, read-only inspection install. (If `--no-save` still perturbs the lockfile in this npm version, restore `package-lock.json` via `git checkout -- package-lock.json` after inspection.)
2. For each package, read the installed `node_modules/@fruster/<pkg>/package.json` (`main`, `types`/`typings`, `exports` fields) and the referenced `.d.ts` declaration file(s) to confirm the exact export shape relied upon by this codebase:
   - **`@fruster/bus`** — confirm: default export is callable/usable as `bus` (matches current `import bus from "fruster-bus"` usage), and named exports `testBus`, `FrusterRequest`, `FrusterResponse` still exist with compatible generic signatures (`FrusterRequest<T>`, `FrusterResponse<T>`).
   - **`@fruster/decorators`** — confirm named exports `injectable` and `subscribe` exist with compatible signatures (decorator factory shape, `subscribe({ subject, docs, requestSchema, responseSchema, ... })`).
   - **`@fruster/errors`** — confirm the **default export is still callable as a function** taking an array of `{ status, code, title, detail }` error definitions and returning an errors object with `.get()`/`.notFound()`/`.internalServerError()`/`.badRequest()` methods (`frusterErrors(serviceSpecificErrors)`). This is the highest-risk package for divergence — modern rewrites often replace a callable-factory pattern with a class or differently-shaped named export.
   - **`@fruster/health`** — confirm whether it ships a default export (`import health from "@fruster/health"`) or only a namespace export (`import * as health from "@fruster/health"`), and confirm `health.start()` and `health.fail(message)` still exist with the same signatures. Task 0.7 already flags this as uncertain — resolve it here.
   - **`@fruster/log`** — confirm both import styles used in this codebase remain valid: `import * as log from "@fruster/log"` (most files) and `import log from "@fruster/log"` (`IsProcessingCompletedHandler.ts`), and that whichever style is chosen exposes `.info()`, `.error()`, `.warn()`, `.debug()` (or whatever subset this codebase calls — grep usages to confirm) with compatible signatures.
   - **`@fruster/test-utils`** — confirm default export exposes `startBeforeAll`/`startBeforeEach` (or whatever subset the 8 spec files call — grep usages) with compatible signatures/options shape.
3. Document findings inline as you go (a scratch note is fine — this does not need a permanent file), and for each package record: **Compatible** (proceed with Task X as written) or **Diverged** (describe exactly what changed).
4. If any package is found to have diverged:
   - Edit the corresponding Task (0.4 for bus, 0.5 for decorators, 0.6 for errors, 0.7 for health, 0.8 for log, 0.9 for test-utils) in this plan file to reflect the real API shape — update the "Current State" → "Changes" code samples so the implementor doing that task does the right thing instead of a blind specifier rename.
   - Flag the divergence prominently back to the orchestrator/user before that task is implemented — this may require re-approval since it changes call-site code, not just import specifiers.
5. Clean up the disposable install so it doesn't leak into the real dependency tree before Task 0.4 runs:
   ```bash
   npm uninstall @fruster/bus @fruster/decorators @fruster/errors @fruster/health @fruster/log @fruster/test-utils
   git checkout -- package-lock.json   # if it was modified by the --no-save install
   ```
   (Tasks 0.4–0.9 will each re-add their respective package properly, one at a time, with `npm install` after editing `package.json`.)

**Verification**:

- [x] Each of the 6 packages has been installed (temporarily), inspected, and its export shape compared against the current legacy usage
- [x] A compatible/diverged verdict is recorded for all 6 packages
- [x] For any "diverged" package, the corresponding Task (0.4–0.9) below has been edited to reflect the real API before that task is implemented, and the divergence has been flagged to the user/orchestrator (`@fruster/bus` → Task 0.4 edited; `@fruster/health` → Task 0.7 edited; escalated to user in final report per instructions — Tasks 0.4/0.7 should not be implemented until the user has seen the `forwardToHttp` removal and alpha-version findings)
- [x] The disposable inspection install has been removed and `package.json`/`package-lock.json` are back to their pre-task state (still only listing legacy `fruster-*` packages) before Task 0.4 begins
- [x] `git status` / `git diff package.json package-lock.json` shows no residual changes from the disposable install

**References**: User-approved plan decision — add an API verification step before Tasks 0.4–0.9; pre-flight state `.fruster-modernization-state.json` → `openRisksForApproval` (second item, re: `@fruster/*` packages being assumed drop-in compatible)

---

#### Task 0.4: Migrate `fruster-bus` → `@fruster/bus` (package.json + all imports)

- [x] Replace the `fruster-bus` dependency with `@fruster/bus` and update every import across the codebase

**Context**: `fruster-bus@0.7.13` is a legacy non-scoped package. It must be replaced by the scoped `@fruster/bus` equivalent. This is the most widely-used legacy package in the repo (16 files).

**⚠️ Verified divergence (Task 0.3.1, re-confirmed by orchestrator against the STABLE release)**: `@fruster/bus` is **NOT** a pure drop-in replacement — this is not just a specifier rename. Initially checked against `@fruster/bus@latest` (`1.2.0-alpha.0`, a prerelease dist-tag); re-verified by `npm pack`-ing the actual stable `@fruster/bus@1.2.0` (npm dist-tags: `latest`→`1.2.0-alpha.0`, but a stable `1.2.0` exists and is NOT tagged `latest` — see orchestrator note under "Verified divergence" for `@fruster/errors` about this dist-tag quirk affecting all these packages) and inspecting `dist/lib/subscribe.d.ts`, `dist/lib/publish.d.ts`, `dist/lib/model/FrusterRequest.d.ts`. All three divergences below hold on the stable release too — this is a real, permanent API change, not a prerelease artifact:

1. **`bus.publish()` call shape changed** from two positional arguments to a single options object. The only call site, `lib/managers/FileManager.ts:172`, uses the old shape and must be rewritten:
   ```ts
   // Before (fruster-bus)
   bus.publish(`${conf.serviceName}.process-completed`, {
       reqId,
       data: { url }
   });

   // After (@fruster/bus) — publish() now takes PublishOptions: { subject: string; message: any }
   bus.publish({
       subject: `${conf.serviceName}.process-completed`,
       message: {
           reqId,
           data: { url }
       }
   });
   ```
2. **`skipOptionsRequest` no longer exists on `RequestOptions`/`TestRequestOptions`.** The new type is `{ subject: string; message: CreateFrusterRequest<T>; timeout?: number; throwErrors?: boolean }` — no `skipOptionsRequest` field. Every `bus.request(...)`/`testBus.request(...)` call site in this repo passes `skipOptionsRequest: true` as an object-literal property, which will fail TypeScript's excess-property check (`npx tsc -p . --noEmit`, this task's own verification gate, will report it). Affected spec files (5, re-confirmed via `grep -rln "skipOptionsRequest" spec/`): `spec/DeleteFilesHandler.spec.ts`, `spec/IsProcessingCompletedHandler.spec.ts`, `spec/GetSignedUrlHandler.spec.ts`, `spec/UpdateImageHandler.spec.ts` (via `testBus.request`), `spec/GetFilesHandler.spec.ts`. Example fix (remove the now-nonexistent option; `message` is already present at every call site and needs no other change):
   ```ts
   // Before
   const { status } = await bus.request({
       subject: constants.endpoints.service.DELETE_FILE,
       skipOptionsRequest: true,
       message: {
           reqId: v4(),
           data: { url }
       }
   });

   // After — skipOptionsRequest removed, everything else unchanged
   const { status } = await bus.request({
       subject: constants.endpoints.service.DELETE_FILE,
       message: {
           reqId: v4(),
           data: { url }
       }
   });
   ```
   Before deleting the option outright, briefly check whether `skipOptionsRequest`'s old behavior (skipping an implicit "options" preflight request against the subject) is still the bus's default behavior in `@fruster/bus@1.2.0-alpha.0` — if the new bus always skips it (or no longer performs an options request at all), simple removal is correct; if it changed the default in the other direction, flag that specifically rather than assuming.
3. **`forwardToHttp` no longer exists in `SubscribeOptions`** (confirmed absent from both the `.d.ts` and the compiled `.js` — this is a real removal, not just a stricter type). `file-service.ts` uses `forwardToHttp` on two subscriptions:
   ```ts
   bus.subscribe({
       subject: constants.endpoints.http.bus.HEALTH,
       forwardToHttp: `${conf.serviceHttpUrl}${constants.endpoints.http.HEALTH}`,
       docs: docs.http.HEALTH,
   });

   bus.subscribe({
       subject: constants.endpoints.http.bus.UPLOAD_FILE,
       responseSchema: constants.schemas.response.UPLOAD_FILE,
       forwardToHttp: `${conf.serviceHttpUrl}${constants.endpoints.http.UPLOAD_FILE}`,
       mustBeLoggedIn: conf.mustBeLoggedIn,
       docs: docs.http.UPLOAD_FILE,
   });
   ```
   **✅ RESOLVED (user decision, recorded here rather than left as an open question)**: The user confirmed the API gateway reaches file-service's HTTP endpoints via static routes, not via the bus `<subject>` discovery protocol / `forwardToHttp`. Both bus-forwarded subscriptions are dropped entirely — this is a deliberate removal of dead/unnecessary bus wiring, not a regression:
   - **`HEALTH`**: Remove the `bus.subscribe({ subject: constants.endpoints.http.bus.HEALTH, forwardToHttp: ..., docs: docs.http.HEALTH })` call in `file-service.ts` entirely (no replacement). The route stays served only via the existing Express route (`app.get(constants.endpoints.http.HEALTH, ...)`), which is unaffected. `constants.endpoints.http.bus.HEALTH` and `docs.http.HEALTH` become dead code as a result (confirmed via repo-wide grep — no other usages) and are removed as part of this task.
   - **`UPLOAD_FILE`**: Remove the `bus.subscribe({ subject: constants.endpoints.http.bus.UPLOAD_FILE, responseSchema: ..., forwardToHttp: ..., mustBeLoggedIn: ..., docs: docs.http.UPLOAD_FILE })` call in `file-service.ts` entirely (no replacement, no hand-rolled forwarding). The route stays served only via the existing Express route (`app.post(constants.endpoints.http.UPLOAD_FILE, ...)`), which is unaffected. `constants.endpoints.http.bus.UPLOAD_FILE` and `docs.http.UPLOAD_FILE` become dead code as a result (confirmed via repo-wide grep — no other usages) and are removed as part of this task.
   - **`constants.schemas.response.UPLOAD_FILE`** also becomes dead code once the `UPLOAD_FILE` subscription (its only consumer) is removed — see Task 0.13, which drops it from `constants.ts` and folds the `UploadFileResponse` schema conversion into an inline fix on `UpdateImageResponse.ts` instead (see Task 0.11's amended notes for why `UploadFileResponse.ts` is no longer created as a standalone file).
   - No product/architecture decision remains open here — do not re-litigate this in Phase 4/5; if a future need for bus-forwarded HTTP arises it is a separate feature request, not part of this migration.

**Files**:

- `package.json`
- `file-service.ts`
- `lib/handlers/GetSignedUrlHandler.ts`
- `lib/handlers/IsProcessingCompletedHandler.ts`
- `lib/handlers/UpdateImageHandler.ts`
- `lib/handlers/UploadFileHandler.ts`
- `lib/handlers/DeleteFilesHandler.ts`
- `lib/handlers/GetFilesHandler.ts`
- `lib/managers/FileManager.ts`
- `spec/GetFilesHandler.spec.ts`
- `spec/GetFileByKeyHandler.spec.ts`
- `spec/GetSignedUrlHandler.spec.ts`
- `spec/UpdateImageHandler.spec.ts`
- `spec/DeleteFilesHandler.spec.ts`
- `spec/IsProcessingCompletedHandler.spec.ts`
- `spec/UploadFileHandler.spec.ts`
- `spec/GetImageHandler.spec.ts`

**Current State**: `package.json` has `"fruster-bus": "0.7.13"` in `dependencies`. All files above import from `"fruster-bus"`, e.g.:
```ts
import bus from "fruster-bus";
import { FrusterRequest, FrusterResponse } from "fruster-bus";
import bus, { testBus } from "fruster-bus";
```

**Changes**:

1. In `package.json`, remove `"fruster-bus": "0.7.13"` from `dependencies` and add `"@fruster/bus"` pinned to the exact stable version `1.2.0` (NOT the `latest` dist-tag, which resolves to a `1.2.0-alpha.x` prerelease — confirmed via Task 0.3.1). Pin exact, no caret range, since the `latest`/prerelease dist-tag situation makes range-based resolution unpredictable for this package family:
   ```json
   "@fruster/bus": "1.2.0"
   ```
2. In every file listed above, replace the import specifier `"fruster-bus"` with `"@fruster/bus"`. The imported names (`bus` default export, `testBus`, `FrusterRequest`, `FrusterResponse`) stay the same — only the module specifier changes. Examples:
   ```ts
   // Before
   import bus from "fruster-bus";
   import { FrusterRequest, FrusterResponse } from "fruster-bus";
   import bus, { testBus } from "fruster-bus";

   // After
   import bus from "@fruster/bus";
   import { FrusterRequest, FrusterResponse } from "@fruster/bus";
   import bus, { testBus } from "@fruster/bus";
   ```
3. **Beyond the specifier rename, the following call-shape changes are required (see "Verified divergence" above)**:
   - In `lib/managers/FileManager.ts`, rewrite the single `bus.publish(subject, message)` call site to the new single-options-object shape: `bus.publish({ subject, message })`.
   - In `file-service.ts`, **remove both the `HEALTH` and `UPLOAD_FILE` `bus.subscribe({ ..., forwardToHttp: ... })` calls entirely** (user-approved decision, see "✅ RESOLVED" note above — the API gateway uses static routes, not bus-subject discovery, so no forwarding replacement is needed). Also remove the now-dead-code constants/docs entries these subscriptions were the sole consumers of: `constants.endpoints.http.bus.HEALTH`, `constants.endpoints.http.bus.UPLOAD_FILE`, `docs.http.HEALTH`, `docs.http.UPLOAD_FILE`, and `constants.schemas.response.UPLOAD_FILE` (this last one's removal is completed together with Task 0.13's schema rewiring — see that task's amended notes on inlining `UpdateImageResponse`). The two remaining Express routes (`app.get(constants.endpoints.http.HEALTH, ...)` and `app.post(constants.endpoints.http.UPLOAD_FILE, ...)`) are untouched and continue to serve these endpoints exactly as before.
   - Remove the now-nonexistent `skipOptionsRequest: true` property from every `bus.request(...)`/`testBus.request(...)` call site (5 spec files: `spec/DeleteFilesHandler.spec.ts`, `spec/IsProcessingCompletedHandler.spec.ts`, `spec/GetSignedUrlHandler.spec.ts`, `spec/UpdateImageHandler.spec.ts`, `spec/GetFilesHandler.spec.ts`) — verify first whether the new bus's default request behavior still matches what `skipOptionsRequest: true` used to opt into, per the guidance above.
4. Run `npm install` after editing `package.json`.

**⚠️ Additional divergence found during Phase 3 resumption (orchestrator, inspecting `@fruster/bus@1.2.0`'s actual `dist/lib/schemas.js`/`subscribe.js` source, not just its `.d.ts`)**: this is separate from and in addition to the three divergences above, and affects Task 0.11/0.13, not this task's own file list — noted here because it was discovered while re-verifying this task's package:

`@fruster/bus@1.2.0` now uses ajv v8 internally. When a schema **object** (not a string) is passed as `requestSchema`/`responseSchema` directly to `bus.subscribe(...)`, the bus's `addSchema()` function **deletes any `id`/`$id` field the object carries and replaces it with an auto-generated content hash** (`schema.$id = hashSchema(...)`) before registering it with ajv. Only schemas loaded via the legacy `.json`-folder auto-scan path preserve a literal, stable `id`/`$id` string. This means **cross-schema `$ref`-by-literal-id (e.g. `"UploadFileResponse#/properties/url"`) can no longer resolve once the `.json` files are removed** (Task 3.1) — the referenced schema, even if still passed as a `responseSchema` somewhere, would only ever be registered under an unpredictable hash, never under the literal string `"UploadFileResponse"`. This is fixed by inlining the referenced properties directly into the referencing schema — see Task 0.11's amended notes. It does not affect any other schema in this repo (confirmed via `grep -rn '\$ref' schemas/` — only `UpdateImageResponse.json` uses `$ref`).

**⚠️ Additional divergence found during implementation (migration-implementor, confirmed by orchestrator via direct `npx tsc -p . --noEmit` + reading `node_modules/@fruster/bus/dist/lib/model/FrusterResponse.d.ts`)**: `@fruster/bus@1.2.0`'s `FrusterResponse<T>` interface declares `data: T` as a **mandatory** property (not `data?: T`) — even when `T` is `void` or `any`. The legacy `fruster-bus`'s typings did not enforce this. This surfaces exactly 2 new `TS2741` compile errors, both introduced by this task's own package upgrade (not by any later task, and not pre-existing) — fixed as part of this same task:

1. `lib/handlers/DeleteFilesHandler.ts:49` — `return { status: 200 };` inside `async handle(...): Promise<FrusterResponse<void>>`. Fix:
   ```ts
   return { status: 200, data: undefined };
   ```
2. `lib/handlers/UploadFileHandler.ts:68-72` — `let respBody: FrusterResponse<any> = { status: 201, reqId: busMessage.reqId, transactionId: busMessage.transactionId };` (its `.data` is assigned later at line 76, which does not retroactively satisfy the literal's own type check at initialization). Fix — add `data: undefined` to the initial literal (still overwritten immediately after by the existing `respBody.data = { url: location, key }` assignment, so no behavior change):
   ```ts
   let respBody: FrusterResponse<any> = {
       status: 201,
       reqId: busMessage.reqId,
       transactionId: busMessage.transactionId,
       data: undefined
   };
   ```

Both fixes are additive, behavior-preserving (runtime JSON output is unaffected — `data: undefined` serializes the same as an absent key), and purely satisfy the new stricter compile-time contract.

**Verification**:

- [x] `grep -rn "\"fruster-bus\"" package.json` returns nothing
- [x] `grep -n "\"@fruster/bus\": \"1.2.0\"" package.json` confirms exact pin (no caret)
- [x] `npx tsc -p . --noEmit` reports no `TS2741` "Property 'data' is missing" errors for `DeleteFilesHandler.ts` or `UploadFileHandler.ts`
- [x] `grep -rln "from \"fruster-bus\"" --include="*.ts" .` (excluding `node_modules`) returns no results
- [x] `grep -rln "from \"@fruster/bus\"" --include="*.ts" .` (excluding `node_modules`) returns the 16 files listed above
- [x] `grep -n "bus.publish(" lib/managers/FileManager.ts` shows the single-options-object call shape (`bus.publish({ subject, message })`), not two positional arguments
- [x] `grep -n "forwardToHttp" file-service.ts` returns nothing (both subscriptions fully removed, per user decision — not replaced)
- [x] `grep -n "bus.HEALTH\|bus.UPLOAD_FILE" lib/constants.ts` and `grep -n "HEALTH:\|UPLOAD_FILE:" lib/docs.ts` (under the `http` key, not `service`) reflect the dead-code removal — `constants.endpoints.http.bus.HEALTH`/`bus.UPLOAD_FILE` and `docs.http.HEALTH`/`docs.http.UPLOAD_FILE` no longer exist
- [x] `grep -rn "skipOptionsRequest" --include="*.ts" .` (excluding `node_modules`) returns no results
- [x] `npx tsc -p . --noEmit` does not report missing-module errors for `@fruster/bus`, nor excess-property errors for `forwardToHttp` on `SubscribeOptions` or `skipOptionsRequest` on `RequestOptions`/`TestRequestOptions`

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.nonScopedFrusterPackages`

---

#### Task 0.5: Migrate `fruster-decorators` → `@fruster/decorators` (package.json + all imports)

- [x] Replace the `fruster-decorators` dependency with `@fruster/decorators` and update every import

**Context**: `fruster-decorators@^0.1.6` is a legacy non-scoped package providing `@injectable`/`@subscribe`/`@inject`. It must be replaced by `@fruster/decorators`.

**Files**:

- `package.json`
- `lib/handlers/GetSignedUrlHandler.ts`
- `lib/handlers/IsProcessingCompletedHandler.ts`
- `lib/handlers/GetFilesHandler.ts`

**Current State**: `package.json` has `"fruster-decorators": "^0.1.6"` in `dependencies`. The three files above import:
```ts
import { injectable, subscribe } from "fruster-decorators";
```
(`IsProcessingCompletedHandler.ts` uses single quotes: `from 'fruster-decorators'`.)

**Changes**:

1. In `package.json`, remove `"fruster-decorators": "^0.1.6"` from `dependencies` and add `"@fruster/decorators"` pinned to the exact stable version `1.2.0` (not the `latest` dist-tag, which resolves to a `1.2.0-alpha.x` prerelease):
   ```json
   "@fruster/decorators": "1.2.0"
   ```
2. Update each of the 3 files' import specifier from `"fruster-decorators"` / `'fruster-decorators'` to `"@fruster/decorators"`, keeping the imported names (`injectable`, `subscribe`) identical:
   ```ts
   import { injectable, subscribe } from "@fruster/decorators";
   ```
3. Run `npm install` after editing `package.json`.

**Verification**:

- [x] `grep -rn "\"fruster-decorators\"" package.json` returns nothing
- [x] `grep -rln "fruster-decorators" --include="*.ts" .` (excluding `node_modules`) returns no results
- [x] All 3 handler files import `injectable`/`subscribe` from `"@fruster/decorators"`
- [x] `grep -n "\"@fruster/decorators\": \"1.2.0\"" package.json` confirms exact pin (no caret)
- [x] `npx tsc -p . --noEmit` does not report missing-module errors for `@fruster/decorators`

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.nonScopedFrusterPackages`

---

#### Task 0.6: Migrate `fruster-errors` → `@fruster/errors` (package.json + convert `require()` to `import`)

- [x] Replace the `fruster-errors` dependency with `@fruster/errors` and convert the CommonJS `require()` call in `lib/errors.ts` to an ES6 `import`

**Context**: `fruster-errors@0.1.4` is legacy and non-scoped. Unlike the other legacy packages, its single usage site (`lib/errors.ts`) uses `require()` directly (calling it as a function with a config array), not an `import` statement, so this task must also modernize the syntax.

**✅ RESOLVED (user decision — go/no-go on alpha-only package)**: `@fruster/errors` has **no stable release at all** on npm — its dist-tags top out at `1.0.0-alpha.8`, and the package is flagged **deprecated** by npm registry metadata ("Package no longer supported"). The user explicitly reviewed this and decided to **proceed with the migration despite the alpha/deprecated status**, because the API shape is confirmed compatible (Task 0.3.1: same callable-factory pattern, same `.get()`/`.notFound()`/`.internalServerError()`/`.badRequest()` methods as legacy `fruster-errors`). This is a deliberate, informed choice — **not an oversight** — and is recorded here plus in `.fruster-modernization-state.json` so a future reader doesn't mistake the alpha pin for a mistake. If `@fruster/errors` ever publishes a stable `1.x`/`2.x` release, upgrading off the alpha pin is a reasonable future follow-up, but is out of scope for this migration.

**File**: `package.json`, `lib/errors.ts`

**Current State** (`lib/errors.ts`):
```ts
const serviceSpecificErrors = [
	{ status: 400, code: "FILE_NOT_PROVIDED", title: "No file provided", detail: "Failed to upload, no file was provided - is file part named 'file'?" },
	{ status: 400, code: "INVALID_FILE_TYPE", title: "File type not allowed", detail: (file:string) => "File " + file + " is not supported" },	
	{ status: 400, code: "FILE_TOO_LARGE", title: "File too large", detail: (maxSizeMb:string | number) => "Max size is " + maxSizeMb + "mb" },	
];

export default require("fruster-errors")(serviceSpecificErrors);
```

**Changes**:

1. In `package.json`, remove `"fruster-errors": "0.1.4"` from `dependencies` and add `"@fruster/errors"` pinned to the exact latest available alpha version `1.0.0-alpha.8` (no stable release exists — see "✅ RESOLVED" note above for the user's explicit go-ahead on this alpha/deprecated package). Pin exact, not a caret range, since caret ranges against prereleases resolve unpredictably (a caret on a `0.x`/prerelease version only allows patch-level bumps within that exact prerelease identifier anyway, but exact-pinning removes any ambiguity):
   ```json
   "@fruster/errors": "1.0.0-alpha.8"
   ```
2. In `lib/errors.ts`, replace the `require()` call with an ES6 default import at the top of the file, then invoke it:
   ```ts
   import frusterErrors from "@fruster/errors";

   const serviceSpecificErrors = [
   	{ status: 400, code: "FILE_NOT_PROVIDED", title: "No file provided", detail: "Failed to upload, no file was provided - is file part named 'file'?" },
   	{ status: 400, code: "INVALID_FILE_TYPE", title: "File type not allowed", detail: (file: string) => "File " + file + " is not supported" },
   	{ status: 400, code: "FILE_TOO_LARGE", title: "File too large", detail: (maxSizeMb: string | number) => "Max size is " + maxSizeMb + "mb" },
   ];

   export default frusterErrors(serviceSpecificErrors);
   ```
3. Run `npm install` after editing `package.json`.

**Verification**:

- [x] `grep -n "\"fruster-errors\"" package.json` returns nothing
- [x] `grep -n "\"@fruster/errors\": \"1.0.0-alpha.8\"" package.json` confirms exact pin (no caret)
- [x] `grep -n "require(" lib/errors.ts` returns nothing
- [x] `lib/errors.ts` has `import frusterErrors from "@fruster/errors";` at the top
- [x] `npx tsc -p . --noEmit` compiles `lib/errors.ts` without error
- [x] All existing usages of `errors.get(...)`, `errors.notFound()`, `errors.internalServerError()`, `errors.badRequest()` elsewhere in the codebase remain unaffected (no call-site changes needed)

**⚠️ Additional divergence found during implementation (orchestrator)**: `@fruster/errors`'s `.d.ts` gives `internalServerError()`/`badRequest()`/`notFound()`/`get()` a concrete return type (`{ status: number; error: {...} }`), whereas the legacy `fruster-errors` was consumed via a bare `require()` in `lib/errors.ts` and was therefore implicitly `any` everywhere it was used — masking a latent type mismatch. One call site relied on this laxness: `lib/handlers/UploadFileHandler.ts`'s private `uploadToS3(...): Promise<aws.S3.ManagedUpload.SendData>` had a `catch` block that did `return errors.internalServerError(...)` instead of `throw`-ing it, silently "returning" an error-shaped object as if it were a successful S3 upload result. This is a pre-existing latent bug, now caught by the stricter typing, not a new one introduced by this task. Fixed as part of this task (behavior-improving, not just type-satisfying): changed `return errors.internalServerError(...)` to `throw errors.internalServerError(...)` at that one call site — this matches every other error call site in the codebase (all of which `throw` or pass the error to `sendError(...)`), and matches `uploadToS3`'s caller (`uploadFile()`), which already wraps the call in `try { uploadData = await this.uploadToS3(...); } catch (err) { return sendError(res, err); }` — i.e. the caller was already prepared to handle a thrown error correctly; only the callee's own error path was previously wrong. No other call site required this fix (confirmed via `grep -rn "errors\.\(get\|badRequest\|notFound\|internalServerError\|unauthorized\|forbidden\)("` — every other usage already throws or is passed to `sendError`).
- [x] `grep -n "return errors\." lib/handlers/UploadFileHandler.ts` returns nothing (confirms the fix — only `throw errors.` remains)

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.nonScopedFrusterPackages`

---

#### Task 0.7: Migrate `fruster-health` → `@fruster/health` (package.json + convert `require()` to `import`)

- [x] Replace the `fruster-health` dependency with `@fruster/health` and convert the CommonJS `require()` call in `app.ts` to an ES6 `import`

**Context**: `fruster-health@0.2.1` is legacy and non-scoped. Its single usage site (`app.ts`) uses `require()`.

**⚠️ Verified divergence (Task 0.3.1, re-confirmed by orchestrator against the STABLE `1.2.0` release, not just the `latest` alpha dist-tag)** has **no default export** — only the named exports `start`, `getHealth`, `fail` (confirmed in both `dist/index.d.ts` and the compiled `dist/index.js` of stable `1.2.0`; the module has `__esModule: true` and no `exports.default`). This means:
- `import health from "@fruster/health";` (ES6 default import) will compile under `esModuleInterop`, but `health` will be `undefined` at runtime — this is the WRONG form, do not use it, and the "if default doesn't exist" hedge in the original version of this task should be resolved in favor of the namespace form, not treated as a fallback to consider.
- The correct replacement is a namespace import: `import * as health from "@fruster/health";`, which yields `{ start, getHealth, fail }` and keeps `health.start()` / `health.fail(...)` call sites unchanged.
- Separately, `start()`'s signature is now `start(bus?: typeof frusterBus) => Promise<void>` (was previously synchronous/no bus param). The current call site `health.start();` with no arguments remains valid (the parameter is optional), but note it now returns a `Promise<void>` — the codebase does not currently await it, which matches existing fire-and-forget usage and is not required to change for this task, but is worth being aware of.
- **RESOLVED (orchestrator, post Task 0.3.1; user decision confirmed in Task 0.4): does NOT supersede `forwardToHttp` for the `HEALTH` bus subject, and this no longer matters.** `@fruster/health`'s internal `exposeHttpEndpoint`/`HealthCheckOptions.exposeHttpEndpoint` (driven by `conf.exposeHttp` inside the health package itself) spins up its own standalone `HttpPublisher` on its own `port`/`path` for a generic health probe — it is a self-contained health-check HTTP server, not a mechanism to forward the app's own `constants.endpoints.http.HEALTH` Express route via the bus. It does not replace what `forwardToHttp` did on the `HEALTH` subject in `file-service.ts`. **This is now moot**: per the user's decision recorded in Task 0.4, the `HEALTH` bus subscription (and `UPLOAD_FILE`'s) is dropped entirely rather than replaced — the API gateway reaches these endpoints via static Express routes, not bus-subject forwarding. No action needed in this task beyond the import migration below.

**File**: `package.json`, `app.ts`

**Current State** (`app.ts`, relevant lines):
```ts
const health = require("fruster-health");

health.start();
...
process.on("uncaughtException", (err) => {
	log.error(err);
	if (err.message && err.message.includes("ECONNRESET")) {
		health.fail("Service failure due to ECONNRESET");
	}
});
```

**Changes**:

1. In `package.json`, remove `"fruster-health": "0.2.1"` from `dependencies` and add `"@fruster/health"` pinned to the exact stable version `1.2.0` (not the `latest` dist-tag, which resolves to a `1.2.0-alpha.x` prerelease):
   ```json
   "@fruster/health": "1.2.0"
   ```
2. In `app.ts`, replace the `require()` call with an ES6 **namespace** import placed with the other imports at the top of the file, and remove the `const health = ...` line. `@fruster/health` has no default export (verified in Task 0.3.1 — only named exports `start`, `getHealth`, `fail`), so the default-import form must NOT be used:
   ```ts
   // Correct — @fruster/health has no default export
   import * as health from "@fruster/health";

   // WRONG — compiles under esModuleInterop but `health` is undefined at runtime
   // import health from "@fruster/health";
   ```
3. Keep `health.start()` and `health.fail(...)` call sites unchanged.
4. No `forwardToHttp` coordination needed — the `HEALTH` bus subscription is dropped entirely per the user's decision (Task 0.4), not replaced by `@fruster/health`'s `exposeHttpEndpoint`.
5. Run `npm install` after editing `package.json`.

**Verification**:

- [x] `grep -n "\"fruster-health\"" package.json` returns nothing
- [x] `grep -n "\"@fruster/health\": \"1.2.0\"" package.json` confirms exact pin (no caret)
- [x] `grep -n "require(" app.ts` returns nothing
- [x] `app.ts` imports `* as health` from `"@fruster/health"` via ES6 `import` (NOT a default import — `@fruster/health` has no default export)
- [x] `npx tsc -p . --noEmit` compiles `app.ts` without error
- [x] `health.start()` and `health.fail(...)` calls remain functionally identical (verified via source; runtime smoke check deferred to Phase 4 build/start validation)

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.nonScopedFrusterPackages`

---

#### Task 0.8: Migrate `fruster-log` → `@fruster/log` (package.json + all imports)

- [x] Replace the `fruster-log` dependency with `@fruster/log` and update every import across the codebase

**Context**: `fruster-log@ 0.1.2` (note the stray leading space in the current version string — this task also normalizes that) is a legacy non-scoped package used for logging across almost every file in `lib/` plus `app.ts` and `file-service.ts`.

**Files**:

- `package.json`
- `app.ts`
- `file-service.ts`
- `lib/handlers/UpdateImageHandler.ts`
- `lib/handlers/IsProcessingCompletedHandler.ts`
- `lib/handlers/GetFileByKeyHandler.ts`
- `lib/handlers/GetFilesHandler.ts`
- `lib/util/utils.ts`
- `lib/handlers/UploadFileHandler.ts`
- `lib/managers/FileManager.ts`
- `lib/handlers/GetImageHandler.ts`
- `lib/handlers/DeleteFilesHandler.ts`
- `lib/clients/S3Client.ts`

**Current State**: `package.json` has `"fruster-log": " 0.1.2"` (stray space) in `dependencies`. Files import it in two different styles:
```ts
import * as log from "fruster-log";   // most files
import log from "fruster-log";        // lib/handlers/IsProcessingCompletedHandler.ts
```

**Changes**:

1. In `package.json`, remove `"fruster-log": " 0.1.2"` from `dependencies` and add `"@fruster/log"` pinned to the exact stable version `1.2.0` (not the `latest` dist-tag, which resolves to a `1.2.0-alpha.x` prerelease):
   ```json
   "@fruster/log": "1.2.0"
   ```
2. Update every import specifier from `"fruster-log"` to `"@fruster/log"`, preserving each file's existing import style (namespace vs default) exactly as-is — do not unify the two styles as part of this task (that's cosmetic and out of scope; only the specifier changes):
   ```ts
   // files using namespace import — keep namespace style
   import * as log from "@fruster/log";

   // lib/handlers/IsProcessingCompletedHandler.ts — keep default-import style
   import log from "@fruster/log";
   ```
3. Run `npm install` after editing `package.json`.

**Verification**:

- [x] `grep -n "\"fruster-log\"" package.json` returns nothing
- [x] `grep -rln "from \"fruster-log\"" --include="*.ts" .` (excluding `node_modules`) returns no results
- [x] `grep -rln "from \"@fruster/log\"" --include="*.ts" .` (excluding `node_modules`) returns the 12 files listed above
- [x] `grep -n "\"@fruster/log\": \"1.2.0\"" package.json` confirms exact pin (no caret)
- [x] `npx tsc -p . --noEmit` does not report missing-module errors for `@fruster/log`

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.nonScopedFrusterPackages`

---

#### Task 0.9: Migrate `fruster-test-utils` → `@fruster/test-utils` (package.json + all spec imports)

- [x] Replace the `fruster-test-utils` devDependency with `@fruster/test-utils` and update every import across spec files

**Context**: `fruster-test-utils@0.7.1` is a legacy non-scoped devDependency used in every spec file to bootstrap the service for integration testing (`startBeforeAll`/`startBeforeEach`).

**Files**:

- `package.json`
- `spec/DeleteFilesHandler.spec.ts`
- `spec/GetFilesHandler.spec.ts`
- `spec/GetSignedUrlHandler.spec.ts`
- `spec/IsProcessingCompletedHandler.spec.ts`
- `spec/GetImageHandler.spec.ts`
- `spec/GetFileByKeyHandler.spec.ts`
- `spec/UploadFileHandler.spec.ts`
- `spec/UpdateImageHandler.spec.ts`

**Current State**: `package.json` has `"fruster-test-utils": "0.7.1"` in `devDependencies`. Spec files import it as:
```ts
import testUtils from "fruster-test-utils";
import frusterTestUtils from "fruster-test-utils";
```

**Changes**:

1. In `package.json`, remove `"fruster-test-utils": "0.7.1"` from `devDependencies` and add `"@fruster/test-utils"` pinned to the exact stable version `1.1.2` (not the `latest` dist-tag, which resolves to a `1.2.0-alpha.x` prerelease):
   ```json
   "@fruster/test-utils": "1.1.2"
   ```
2. Update every import specifier in the 8 spec files above from `"fruster-test-utils"` to `"@fruster/test-utils"`, preserving each file's chosen local variable name (`testUtils` vs `frusterTestUtils`) exactly as-is:
   ```ts
   import testUtils from "@fruster/test-utils";
   // or, in files that used this name:
   import frusterTestUtils from "@fruster/test-utils";
   ```
3. Run `npm install` after editing `package.json`.

**Verification**:

- [x] `grep -n "\"fruster-test-utils\"" package.json` returns nothing
- [x] `grep -rln "from \"fruster-test-utils\"" --include="*.ts" .` (excluding `node_modules`) returns no results
- [x] `grep -rln "from \"@fruster/test-utils\"" --include="*.ts" .` (excluding `node_modules`) returns the 8 spec files listed above
- [x] `grep -n "\"@fruster/test-utils\": \"1.1.2\"" package.json` confirms exact pin (no caret)
- [x] `npx tsc -p . --noEmit` (or running the test file compilation via `ts-node`) does not report missing-module errors for `@fruster/test-utils`

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.nonScopedFrusterPackages`

---

#### Task 0.10: `schemas/UploadFileResponse.json` — SKIPPED, superseded by inlining (see Task 0.11)

- [x] SKIPPED — no `.ts` conversion needed; schema content is inlined into `UpdateImageResponse.ts` instead (Task 0.11), and the `UPLOAD_FILE` bus-response-schema consumer that would have used this file is being removed (Task 0.4)

**⚠️ Superseded (orchestrator, resuming Phase 3): this task as originally written is no longer needed.** Two independent user/technical decisions eliminate every consumer of `UploadFileResponse`:

1. **User decision (Task 0.4)**: the `UPLOAD_FILE` bus subscription — which passed `responseSchema: constants.schemas.response.UPLOAD_FILE` — is dropped entirely, not replaced. That was `UploadFileResponse`'s only direct schema-registration consumer.
2. **Technical finding (orchestrator, inspecting `@fruster/bus@1.2.0`'s actual `dist/lib/schemas.js` source)**: `UpdateImageResponse.json`'s `$ref: "UploadFileResponse#/properties/..."` cross-schema reference **cannot work post-migration regardless of what's done here**. `@fruster/bus@1.2.0`'s `addSchema()` deletes any `id`/`$id` on a schema object passed directly to `bus.subscribe()` and replaces it with an auto-generated content hash — only the legacy `.json`-folder auto-scan preserves a literal, `$ref`-able id string, and that auto-scan path disappears once the `.json` files are deleted in Task 3.1. So even if `UploadFileResponse.ts` were created and kept passed as a `responseSchema` somewhere, the `$ref` would still not resolve to the literal string `"UploadFileResponse"`.

Given both of these, creating a standalone `schemas/UploadFileResponse.ts` would produce an orphan file with zero consumers and zero runtime registration path — pure dead weight. Instead:

- **Do NOT create `schemas/UploadFileResponse.ts`.**
- **Do NOT delete `schemas/UploadFileResponse.json` in this task** — its deletion is still handled correctly by the existing Cleanup task (Task 3.1), which deletes all 4 legacy `.json` schema files including this one, once nothing references it anymore (confirmed after Task 0.11 inlines the properties and Task 0.13 drops the `constants.schemas.response.UPLOAD_FILE` entry).
- The three properties (`url`, `amazonUrl`, `key`) previously defined only in `UploadFileResponse.json` are preserved by being copied inline into `schemas/UpdateImageResponse.ts` — see Task 0.11's amended instructions. No schema content is lost; it is relocated to its one remaining consumer.

This does not change Task 0.11/0.13/3.1's sequencing dependencies in principle — Task 0.11 still logically "runs after" this task in the sense that it needs to know this task produced no `UploadFileResponse.ts` to import.

**File**: `schemas/UploadFileResponse.json` (left in place until Task 3.1 deletes it; no `.ts` counterpart is created)

**Current State** (`schemas/UploadFileResponse.json`, kept here for reference — Task 0.11 copies the `url`/`amazonUrl`/`key` property definitions from this exact source verbatim):
```json
{
	"id": "UploadFileResponse",
	"additionalProperties": false,
	"properties": {
		"url": { "description": "...", "type": "string", "faker": "image.imageUrl" },
		"amazonUrl": { "description": "...", "type": "string", "faker": "image.imageUrl" },
		"key": { "description": "...", "type": "string", "faker": "lorem.word" },
		"originalName": { "description": "...", "type": "string", "faker": "lorem.word" },
		"mimeType": { "description": "...", "type": "string", "faker": "system.mimeType" },
		"size": { "description": "...", "type": "integer", "minimum": 0 }
	}
}
```

**Changes**: None — this task is now a no-op checklist entry. Do not create `schemas/UploadFileResponse.ts`. Do not delete `schemas/UploadFileResponse.json` here (Task 3.1 handles that).

**Verification**:

- [x] `schemas/UploadFileResponse.ts` was intentionally NOT created (confirm no such file exists)
- [x] `schemas/UploadFileResponse.json` still exists at this point (removed later in Cleanup, Task 3.1)
- [x] Task 0.11 confirmed to contain the inlined `url`/`amazonUrl`/`key` properties (see that task)

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.mixedSchemaPatterns`; superseded by Task 0.11's inlining approach; user decision recorded in Task 0.4

---

#### Task 0.11: Convert `schemas/UpdateImageResponse.json` to `schemas/UpdateImageResponse.ts` — INLINE the `UploadFileResponse` properties instead of using `$ref`

- [x] Convert the legacy raw JSON schema file to a TypeScript module, **inlining** the `url`/`amazonUrl`/`key` property definitions from `UploadFileResponse.json` directly rather than preserving the cross-schema `$ref`

**⚠️ Amended (orchestrator, resuming Phase 3): do NOT preserve the `$ref` to `UploadFileResponse` as originally planned.** Two findings, both discovered while resuming this phase, make the `$ref` approach unworkable:

1. **`UploadFileResponse` is no longer created as a separate `.ts` module** (Task 0.10 was superseded — its only consumer, the `UPLOAD_FILE` bus subscription, was dropped per user decision).
2. **Even if it were kept, the `$ref` mechanism itself is broken by `@fruster/bus@1.2.0`'s new schema-registration behavior.** Inspecting `node_modules/@fruster/bus/dist/lib/schemas.js`'s `addSchema()` function directly: when a schema **object** (not a string) is passed as `requestSchema`/`responseSchema` to `bus.subscribe(...)`, the function does `delete schema.id` and assigns `schema.$id = hashSchema(...)` — an auto-generated content hash — **discarding whatever literal `id` the schema object was given**. Only the legacy `.json`-folder auto-scan preserves a literal, stable `id`/`$id` string, and that auto-scan path is removed once the `.json` files are deleted (Task 3.1). So a `$ref: "UploadFileResponse#/properties/url"` string reference can never resolve post-migration, regardless of whether `UploadFileResponse` is separately converted to `.ts` or not.

**Resolution**: inline the three referenced properties (`url`, `amazonUrl`, `key`) directly into `UpdateImageResponse.ts`, copying their exact `type`/`description`/`faker` definitions from `schemas/UploadFileResponse.json` (shown in Task 0.10's "Current State" block above) verbatim. This produces a self-contained schema with **zero runtime dependency on schema-registration order or any other file** — a strictly more robust outcome than the original `$ref` design, not a compromise. This is an implementation-detail fix (behavior-preserving: the validated shape for `UPDATE_IMAGE` responses is identical), not a product decision, so it does not require separate user sign-off — it is being applied directly and documented here and in the state file for traceability.

This task no longer depends on Task 0.10 (which now produces no file to depend on).

**File**: `schemas/UpdateImageResponse.json` → `schemas/UpdateImageResponse.ts`

**Current State** (`schemas/UpdateImageResponse.json`):
```json
{
	"id": "UpdateImageResponse",
	"description": "Response object for update an image",
	"additionalProperties": false,
	"properties": {
		"url": { "$ref": "UploadFileResponse#/properties/url" },
		"amazonUrl": { "$ref": "UploadFileResponse#/properties/amazonUrl" },
		"key": { "$ref": "UploadFileResponse#/properties/key" }
	}
}
```

**Changes**:

1. Create `schemas/UpdateImageResponse.ts`, replacing each `$ref` with the actual inlined property definition copied from `schemas/UploadFileResponse.json`:
   ```typescript
   export default {
   	id: "UpdateImageResponse",
   	description: "Response object for update an image",
   	additionalProperties: false,
   	properties: {
   		url: {
   			description: "The url to the file. If `config.PROXY_IMAGES` is 'true' this is the proxied url, otherwise it is the direct address to amazon s3.",
   			type: "string",
   			faker: "image.imageUrl"
   		},
   		amazonUrl: {
   			description: "Only exists if `config.PROXY_IMAGES` is 'true'; if this is the case, this is the direct address to amazon s3.",
   			type: "string",
   			faker: "image.imageUrl"
   		},
   		key: {
   			description: "File name after upload.",
   			type: "string",
   			faker: "lorem.word"
   		}
   	}
   };
   ```
2. Do NOT delete `schemas/UpdateImageResponse.json` as part of this task — deletion happens in the Cleanup phase, after Task 0.13 switches `constants.ts` to reference the new `.ts` module.
3. `schemas/UploadFileResponse.json` remains unreferenced by this file now (no `$ref` back to it) — it is still deleted in Task 3.1 as part of the general legacy-`.json`-schema cleanup, since nothing imports or references it anymore.

**Verification**:

- [x] `schemas/UpdateImageResponse.ts` exists, exports default object with `id: "UpdateImageResponse"` and all three properties (`url`, `amazonUrl`, `key`) fully inlined — no `$ref` keyword anywhere in the file
- [x] `grep -n '\$ref' schemas/UpdateImageResponse.ts` returns nothing
- [x] `npx tsc -p . --noEmit` compiles the new file without error
- [x] `schemas/UpdateImageResponse.json` still exists at this point (removed later in Cleanup)

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.mixedSchemaPatterns`; supersedes the original `$ref`-based approach due to `@fruster/bus@1.2.0`'s schema-hashing behavior (see Task 0.4's "Additional divergence" note)

---

#### Task 0.12: Convert `schemas/UpdateImageRequest.json` and `schemas/GetSignedUrlResponse.json` to `.ts`

- [x] Convert the two remaining legacy raw JSON schema files to TypeScript modules with the same object-literal shape

**Context**: These are the last two legacy `.json` schemas with no interdependencies (no `$ref`s in or out), so they can be converted independently and together in one task.

**Files**: `schemas/UpdateImageRequest.json` → `schemas/UpdateImageRequest.ts`; `schemas/GetSignedUrlResponse.json` → `schemas/GetSignedUrlResponse.ts`

**Current State** (`schemas/UpdateImageRequest.json`):
```json
{
	"id": "UpdateImageRequest",
	"description": "Request object for update an image",
	"additionalProperties": false,
	"properties": {
		"angle": { "description": "Angle of the rotation", "type": "number", "min": 0, "max": 360 },
		"width": { "description": "Width need to process", "type": "number", "min": 0 },
		"height": { "description": "Height need to process", "type": "number", "min": 0 }
	}
}
```

**Current State** (`schemas/GetSignedUrlResponse.json`):
```json
{
	"id": "GetSignedUrlResponse",
	"additionalProperties": false,
	"properties": {
		"url": { "type": "string", "description": "The signed url.", "faker": "image.imageUrl" }
	}
}
```

**Changes**:

1. Create `schemas/UpdateImageRequest.ts`:
   ```typescript
   export default {
   	id: "UpdateImageRequest",
   	description: "Request object for update an image",
   	additionalProperties: false,
   	properties: {
   		angle: {
   			description: "Angle of the rotation",
   			type: "number",
   			min: 0,
   			max: 360
   		},
   		width: {
   			description: "Width need to process",
   			type: "number",
   			min: 0
   		},
   		height: {
   			description: "Height need to process",
   			type: "number",
   			min: 0
   		}
   	}
   };
   ```
2. Create `schemas/GetSignedUrlResponse.ts`:
   ```typescript
   export default {
   	id: "GetSignedUrlResponse",
   	description: "Response containing a temporary signed url to a file",
   	additionalProperties: false,
   	properties: {
   		url: {
   			type: "string",
   			description: "The signed url.",
   			faker: "image.imageUrl"
   		}
   	}
   };
   ```
   Note: added a top-level `"description"` to `GetSignedUrlResponse` for consistency with sibling modern schemas — additive only, matches the existing inline `description` text used in `GetSignedUrlHandler.ts`'s `@subscribe` docs block.
3. Do NOT delete `schemas/UpdateImageRequest.json` or `schemas/GetSignedUrlResponse.json` as part of this task — deletion happens in the Cleanup phase.

**Verification**:

- [x] `schemas/UpdateImageRequest.ts` exists, exports default object with `id: "UpdateImageRequest"`, all 3 properties preserved
- [x] `schemas/GetSignedUrlResponse.ts` exists, exports default object with `id: "GetSignedUrlResponse"`, `url` property preserved
- [x] `npx tsc -p . --noEmit` compiles both new files without error
- [x] Both original `.json` files still exist at this point (removed later in Cleanup)

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.mixedSchemaPatterns`; pattern reference `schemas/IsProcessingCompletedRequest.ts`, `schemas/IsProcessingCompletedResponse.ts`

---

#### Task 0.13: Update `lib/constants.ts` and `GetSignedUrlHandler.ts` to import the new TS schema modules instead of referencing bare string ids

- [x] Replace bare string schema references in `lib/constants.ts` with direct imports of the new `.ts` schema modules created in Tasks 0.10–0.12, and update `GetSignedUrlHandler.ts`'s reference to `GetSignedUrlResponse`

**Context**: Today, `lib/constants.ts` references three schemas purely by string id (`"UpdateImageRequest"`, `"UploadFileResponse"`, `"GetSignedUrlResponse"`), which only works because `fruster-bus` auto-loads and registers every `.json` file under `schemas/` at startup, keyed by each file's `id` field. Once the `.json` files are removed (Cleanup phase), that auto-load path disappears for these 4 schemas. To keep runtime validation working, every reference must switch to an explicit `import` of the schema object (the same pattern already used for `DeleteFilesRequest` in this same file, and `GetFilesResponse`/`IsProcessingCompletedRequest`/`IsProcessingCompletedResponse` in their respective handlers). This task must run **after** Tasks 0.10, 0.11, and 0.12 (the `.ts` schema files must exist), and **before** the Cleanup task that deletes the `.json` files.

**Files**: `lib/constants.ts`, `lib/handlers/GetSignedUrlHandler.ts`

**Current State** (`lib/constants.ts`, relevant excerpt):
```ts
import conf from "../conf";
import DeleteFilesRequest from "../schemas/DeleteFilesRequest";
import os from "os";
import path from "path";

export default {
	...
	schemas: {
		request: {
			DELETE_FILES: DeleteFilesRequest,
			UPDATE_IMAGE: "UpdateImageRequest"
		},
		response: {
			UPLOAD_FILE: "UploadFileResponse",
			GET_SIGNED_URL: "GetSignedUrlResponse",
			UPDATE_IMAGE: "UpdateImageResponse"
		}
	}
};
```

**Current State** (`lib/handlers/GetSignedUrlHandler.ts`, relevant excerpt):
```ts
@subscribe({
	subject: SUBJECT,
	responseSchema: constants.schemas.response.GET_SIGNED_URL,
	...
})
```
This already goes through `constants.schemas.response.GET_SIGNED_URL`, so once `constants.ts` is fixed to hold the imported object instead of the bare string, this handler needs no direct code change — but is listed here so its behavior is verified.

**⚠️ Amended (orchestrator, resuming Phase 3)**: the original plan imported `UploadFileResponse` and kept a `response.UPLOAD_FILE` entry. Both are dropped now: `UploadFileResponse.ts` is never created (Task 0.10 superseded), and `constants.schemas.response.UPLOAD_FILE`'s only consumer — the `UPLOAD_FILE` bus subscription — was removed in Task 0.4 per the user's decision. Per the user's explicit instruction ("remove `constants.schemas.response.UPLOAD_FILE`... if they become dead code"), this entry is deleted rather than kept as an unused export.

**Changes**:

1. In `lib/constants.ts`, add imports for the 3 new schema modules (not 4 — `UploadFileResponse` is not imported, it doesn't exist):
   ```ts
   import UpdateImageRequest from "../schemas/UpdateImageRequest";
   import UpdateImageResponse from "../schemas/UpdateImageResponse";
   import GetSignedUrlResponse from "../schemas/GetSignedUrlResponse";
   ```
2. Replace the bare string values in the `schemas` object with the imported objects, and remove the `UPLOAD_FILE` key entirely from `schemas.response` (dead code — no subscription references it anymore):
   ```ts
   schemas: {
   	request: {
   		DELETE_FILES: DeleteFilesRequest,
   		UPDATE_IMAGE: UpdateImageRequest
   	},
   	response: {
   		GET_SIGNED_URL: GetSignedUrlResponse,
   		UPDATE_IMAGE: UpdateImageResponse
   	}
   }
   ```
3. No code changes needed in `GetSignedUrlHandler.ts` itself — it already reads `constants.schemas.response.GET_SIGNED_URL`, which now resolves to the imported object automatically. Re-read the file only to confirm this after the `constants.ts` change.
4. Double check `lib/docs.ts` and any other file referencing `constants.schemas.*` (search with `grep -rn "constants.schemas" --include="*.ts" .`) to ensure none of them assumed the value was a string (e.g. did `typeof` checks or string concatenation on it), and confirm nothing outside `file-service.ts`'s now-removed `UPLOAD_FILE` bus subscription referenced `constants.schemas.response.UPLOAD_FILE`. None were found during analysis, but re-verify since this is a runtime-behavior-sensitive change.

**Verification**:

- [x] `lib/constants.ts` no longer contains the bare strings `"UpdateImageRequest"`, `"UploadFileResponse"`, or `"GetSignedUrlResponse"` inside the `schemas` object
- [x] `lib/constants.ts` imports 3 new schema modules (`UpdateImageRequest`, `UpdateImageResponse`, `GetSignedUrlResponse` — NOT `UploadFileResponse`) plus the existing `DeleteFilesRequest` import
- [x] `grep -n "UPLOAD_FILE" lib/constants.ts` returns only the `endpoints.http.UPLOAD_FILE: "/upload"` Express-route entry — no `schemas.response.UPLOAD_FILE` and no `endpoints.http.bus.UPLOAD_FILE`
- [x] `npx tsc -p . --noEmit` compiles `lib/constants.ts` without error
- [x] `grep -rn "constants.schemas" --include="*.ts" .` (excluding node_modules) shows all consuming sites still compile and behave the same (no string-specific logic broken)
- [ ] After this task, tests exercising `UPDATE_IMAGE` and `UPLOAD_FILE` (the Express route, not a bus subject) continue to pass schema validation (validated fully once Task 0.1–0.13 combined with Testing-phase tasks are run: `npm test`) — NOT run as part of this task (out of scope per task instructions; deferred to the Testing phase)

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.mixedSchemaPatterns`; depends on Tasks 0.11, 0.12; Task 0.10 is a no-op (superseded)

---

### Phase 1: Core Components

#### Task 1.1: Modernize `DeleteFilesHandler` to use `@injectable()`/`@subscribe()` decorators

- [x] Convert `DeleteFilesHandler` from manual `bus.subscribe()` registration (in `file-service.ts`) to the decorator-based pattern already used by `GetFilesHandler`/`GetSignedUrlHandler`/`IsProcessingCompletedHandler`

**Context**: `DeleteFilesHandler` has zero constructor dependencies (it instantiates its own `S3Client` internally, same as the already-decorated handlers), so it is a clean, low-risk candidate for decorator conversion — no DI-container concerns apply here (see the architecture note at the top of this plan). Currently it's manually registered in `file-service.ts`'s `registerBusEndpoints()` with request schema/docs passed inline instead of via the handler's own `@subscribe()` call, which is inconsistent with the other 3 bus handlers.

**Files**: `lib/handlers/DeleteFilesHandler.ts`, `file-service.ts`

**Current State** (`lib/handlers/DeleteFilesHandler.ts`):
```ts
import S3Client from "../clients/S3Client";
import * as log from "@fruster/log";
import { FrusterRequest, FrusterResponse } from "@fruster/bus";
import { getFileName } from "../util/utils";
import errors from "../errors";

type ObjectIdentifier = { key: string; version?: string; }
type Request = { urls?: string[]; url?: string; files?: ObjectIdentifier[]; file?: ObjectIdentifier; };

class DeleteFilesHandler {
	s3 = new S3Client();

	async handle({ data: { urls, url, files, file } }: FrusterRequest<Request>): Promise<FrusterResponse<void>> {
		...
	}
}

export default DeleteFilesHandler;
```

**Current State** (`file-service.ts`, relevant excerpt inside `registerBusEndpoints()`):
```ts
const deleteFilesHandler = new DeleteFilesHandler();
...
bus.subscribe({
	subject: constants.endpoints.service.DELETE_FILE,
	requestSchema: constants.schemas.request.DELETE_FILES,
	docs: docs.service.DELETE_FILE,
	handle: (req: any) => deleteFilesHandler.handle(req),
});
```

**Changes**:

1. In `lib/handlers/DeleteFilesHandler.ts`, import the decorators and the existing schema/docs objects it needs:
   ```ts
   import { injectable, subscribe } from "@fruster/decorators";
   import DeleteFilesRequest from "../../schemas/DeleteFilesRequest";
   import docs from "../docs";
   ```
2. Add `@injectable()` to the class, and add `@subscribe()` to the `handle` method, moving the subject/schema/docs registration from `file-service.ts` into the decorator:
   ```ts
   @injectable()
   class DeleteFilesHandler {
   	s3 = new S3Client();

   	@subscribe({
   		subject: constants.endpoints.service.DELETE_FILE,
   		requestSchema: DeleteFilesRequest,
   		docs: docs.service.DELETE_FILE
   	})
   	async handle({ data: { urls, url, files, file } }: FrusterRequest<Request>): Promise<FrusterResponse<void>> {
   		...
   	}
   }
   ```
   This requires also importing `constants` from `"../constants"` in this file.
3. In `file-service.ts`:
   - Remove the manual `bus.subscribe({ subject: constants.endpoints.service.DELETE_FILE, ... })` block entirely.
   - Keep `new DeleteFilesHandler();` as a bare instantiation statement (no need to keep a reference in a variable) inside `registerBusEndpoints()`, since instantiating it is what triggers the `@subscribe()` decorator's registration — mirroring how `new GetSignedUrlHandler();` / `new GetFilesHandler();` / `new IsProcessingCompletedHandler();` are already called.
4. Resulting `registerBusEndpoints()` in `file-service.ts` should now instantiate `DeleteFilesHandler` alongside the other three self-registering handlers, and no longer contain a `bus.subscribe` call for `DELETE_FILE`.

**Verification**:

- [x] `lib/handlers/DeleteFilesHandler.ts` has `@injectable()` on the class and `@subscribe(...)` on `handle`
- [x] `file-service.ts` no longer contains a `bus.subscribe` call referencing `constants.endpoints.service.DELETE_FILE`
- [x] `file-service.ts` still instantiates `new DeleteFilesHandler()` inside `registerBusEndpoints()`
- [x] `npx tsc -p . --noEmit` compiles without error
- [ ] `spec/DeleteFilesHandler.spec.ts` still passes unchanged (subject and schema behavior identical) — deferred to Phase 6/Testing

**References**: Pattern reference — `lib/handlers/GetFilesHandler.ts`, `lib/handlers/GetSignedUrlHandler.ts`

---

#### Task 1.2: Modernize `UpdateImageHandler` constructor typing (no DI container — keep manual instantiation)

- [x] Clean up `UpdateImageHandler`'s typing (replace `any` in its `FrusterRequest<any>`/`FrusterResponse<any>` generics with the new `UpdateImageRequest`/`UpdateImageResponse` schema-derived shapes) while explicitly preserving its current manual-instantiation / constructor-injection pattern

**Context**: `UpdateImageHandler` cannot be converted to a bare `@injectable()`/`@subscribe()` self-registering handler like `DeleteFilesHandler`, because (a) it has constructor dependencies (`InMemoryImageCacheRepo`, `FileManager`) that must be the *same shared instances* used by the HTTP-side registration in `file-service.ts` (see the comment: `"For testing purposes, if InMemoryImageCacheRepo is passed on from test the references are lost along the way for some reason"`), and (b) there is no DI container (`injections()`) anywhere in this codebase to resolve those dependencies automatically. Introducing `@inject()` here without a container would not work at runtime. This handler therefore **stays manually instantiated and manually registered via `bus.subscribe()` in `file-service.ts`** — only its internal typing is modernized, and its schema/docs are wired to explicit imports for consistency with the other bus subjects.

**File**: `lib/handlers/UpdateImageHandler.ts`, `file-service.ts` (verification only, no structural change expected)

**Current State** (`lib/handlers/UpdateImageHandler.ts`, relevant excerpt):
```ts
async handleHttp({ params: { imageName }, data }: FrusterRequest<any>): Promise<FrusterResponse<any>> {
	...
}
```

**Changes**:

1. Define narrow request/response shapes local to the handler (do not create new schema files for these — the runtime schema objects already exist as `UpdateImageRequest.ts`/`UpdateImageResponse.ts` from Task 0.12/0.11; these are separate compile-time-only convenience types, matching the object shapes):
   ```ts
   type UpdateImageRequestData = {
   	angle?: number;
   	width?: number;
   	height?: number;
   };

   type UpdateImageResponseData = {
   	url?: string;
   	amazonUrl?: string;
   	key?: string;
   };
   ```
2. Update the method signature:
   ```ts
   async handleHttp({ params: { imageName }, data }: FrusterRequest<UpdateImageRequestData>): Promise<FrusterResponse<UpdateImageResponseData>> {
   	...
   }
   ```
3. Do NOT add `@injectable()` or `@subscribe()` to this class. Do NOT add `@inject()` to its constructor parameters. Leave the constructor exactly as-is:
   ```ts
   constructor(inMemoryImageCacheRepo: InMemoryImageCacheRepo, fileManager: FileManager) {
   	this.repo = inMemoryImageCacheRepo;
   	this.fileManager = fileManager;
   }
   ```
4. In `file-service.ts`, confirm (no change expected) that `UPDATE_IMAGE` continues to be registered via manual `bus.subscribe(...)` referencing `constants.schemas.request.UPDATE_IMAGE` / `constants.schemas.response.UPDATE_IMAGE` (now resolving to the imported objects from Task 0.13) and `handle: (req: any) => updateImageHandler.handleHttp(req)`. Optionally narrow `(req: any)` to `(req: FrusterRequest<UpdateImageRequestData>)` for consistency, matching the handler's own new typing:
   ```ts
   bus.subscribe({
   	subject: constants.endpoints.http.bus.UPDATE_IMAGE,
   	requestSchema: constants.schemas.request.UPDATE_IMAGE,
   	responseSchema: constants.schemas.response.UPDATE_IMAGE,
   	docs: docs.http.UPDATE_IMAGE,
   	mustBeLoggedIn: conf.mustBeLoggedIn,
   	handle: (req: FrusterRequest<UpdateImageRequestData>) => updateImageHandler.handleHttp(req),
   });
   ```
   This requires exporting `UpdateImageRequestData` from `UpdateImageHandler.ts` (add `export` to the type) if used in `file-service.ts`, or simply leave `(req: any)` unchanged if you prefer not to couple the two files further — either is acceptable, but do not leave it as `any` inside `UpdateImageHandler.ts` itself.

**Verification**:

- [x] `lib/handlers/UpdateImageHandler.ts`'s `handleHttp` no longer uses `FrusterRequest<any>` / `FrusterResponse<any>`
- [x] `UpdateImageHandler` class has NO `@injectable()` decorator and NO `@subscribe()` decorator
- [x] `UpdateImageHandler`'s constructor has NO `@inject()` parameter decorators
- [x] `file-service.ts` still manually instantiates `new UpdateImageHandler(inMemoryImageCacheRepo, fileManager)` and still manually calls `bus.subscribe(...)` for `UPDATE_IMAGE`
- [x] `npx tsc -p . --noEmit` compiles without error
- [ ] `spec/UpdateImageHandler.spec.ts` still passes unchanged — deferred to Phase 6/Testing

**References**: Architecture note at top of this plan (no DI container present); depends on Task 0.13 (schema imports in constants.ts)

---

#### Task 1.3: Verify and clean up already-decorated handlers after package migration (`GetFilesHandler`, `GetSignedUrlHandler`, `IsProcessingCompletedHandler`)

- [x] Confirm the three already-decorator-based handlers compile and behave correctly after the `@fruster/bus`/`@fruster/decorators`/`@fruster/log` import migrations (Tasks 0.4, 0.5, 0.8), with no structural changes needed

**Context**: These three handlers already follow the target `@injectable()`/`@subscribe()` pattern with zero constructor dependencies. No decorator work is needed — this task exists purely to verify nothing needs adjustment after the scoped-package import swaps, and to double check for any remaining `any` typing worth tightening.

**Files**: `lib/handlers/GetFilesHandler.ts`, `lib/handlers/GetSignedUrlHandler.ts`, `lib/handlers/IsProcessingCompletedHandler.ts`

**Current State**: All three already use `@injectable()` on the class and `@subscribe({ subject, requestSchema?, responseSchema?, docs })` on their `handle` method, importing decorators from (post-Task-0.5) `@fruster/decorators`.

**Changes**:

1. Re-read all three files after Tasks 0.4/0.5/0.8 are complete.
2. In `IsProcessingCompletedHandler.ts` and `GetSignedUrlHandler.ts`, replace the inline `{ url: string }` / `{ file: string, expires: number }` generic types on `handle`'s `FrusterRequest<...>` with named types if desired for consistency — this is optional polish, not required for correctness. If done, define:
   ```ts
   // IsProcessingCompletedHandler.ts
   type IsProcessingCompletedRequestData = { url: string };
   ...
   async handle({ data: { url } }: FrusterRequest<IsProcessingCompletedRequestData>) { ... }
   ```
   ```ts
   // GetSignedUrlHandler.ts
   type GetSignedUrlRequestData = { file: string; expires: number };
   ...
   async handle({ data: { file, expires } }: FrusterRequest<GetSignedUrlRequestData>) { ... }
   ```
3. No changes required to `GetFilesHandler.ts` — it already has no `any` typing and correctly imports `GetFilesResponse` from `../../schemas/GetFilesResponse`.

**Verification**:

- [x] All three files import `injectable`/`subscribe` from `@fruster/decorators` (verified by Task 0.5)
- [x] All three files import `FrusterRequest`/`FrusterResponse` from `@fruster/bus` (verified by Task 0.4)
- [x] `npx tsc -p . --noEmit` compiles without error
- [ ] `spec/GetFilesHandler.spec.ts`, `spec/GetSignedUrlHandler.spec.ts`, `spec/IsProcessingCompletedHandler.spec.ts` still pass unchanged — deferred to Phase 6/Testing

**References**: Depends on Tasks 0.4, 0.5, 0.8

---

#### Task 1.4: Clean up `any` typing in Express-native handlers (`UploadFileHandler`, `GetImageHandler`, `GetFileByKeyHandler`)

- [x] Tighten remaining loose/`any` typing in the three Express HTTP-native handlers without changing their registration mechanism

**Context**: As established in the architecture note, these three handlers are intentionally Express-native `(Request, Response)` handlers and must NOT be converted to `@subscribe()` bus decorators. This task only addresses typing cleanliness, specifically the `@ts-ignore` and implicit `any` usages found during analysis.

**Files**: `lib/handlers/UploadFileHandler.ts`, `lib/handlers/GetImageHandler.ts`, `lib/handlers/GetFileByKeyHandler.ts`

**Current State**:
- `UploadFileHandler.ts`: `processAndUploadVideo` declares `let respBody: FrusterResponse<any> = {...}` and later does `respBody.data = {...}` and `respBody.data.thumbnails = ...` with implicit `any` on `.data`.
- `GetImageHandler.ts`: `private parseNumberFromQuery(value: any)`.
- `GetFileByKeyHandler.ts`: no `any` present already (typed via `Request`/`Response` from `express`) — verify only, no change expected.

**Changes**:

1. In `lib/handlers/UploadFileHandler.ts`, define a local response data type and use it instead of `any`:
   ```ts
   type ProcessVideoResponseData = {
   	url: string;
   	key: string;
   	thumbnails?: unknown[];
   };
   ```
   Update:
   ```ts
   let respBody: FrusterResponse<ProcessVideoResponseData> = {
   	status: 201,
   	reqId: busMessage.reqId,
   	transactionId: busMessage.transactionId
   };

   const { location, key } = this.fileManager.processVideo(busMessage.reqId, file, path);

   respBody.data = {
   	url: location,
   	key
   };

   if (conf.noOfThumbnails > 0)
   	respBody.data.thumbnails = await this.fileManager.createThumbnails(file, key, path);
   ```
   Note: `createThumbnails` in `FileManager.ts` currently returns `Promise<unknown>` (implicit, via `new Promise((resolve, reject) => {...})` with `resolve(thumbnails)` where `thumbnails: string[]`) — leave `FileManager.createThumbnails`'s return type inference as-is unless Task 1.5 (below) addresses it; `unknown[]` on the consuming side is a safe minimal fix here without touching `FileManager`.
2. In `lib/handlers/GetImageHandler.ts`, change:
   ```ts
   private parseNumberFromQuery(value: any) {
   	const str = Array.isArray(value) ? value[0] : value;
   	return Number.parseFloat(str || "0");
   }
   ```
   to:
   ```ts
   private parseNumberFromQuery(value: string | string[] | undefined) {
   	const str = Array.isArray(value) ? value[0] : value;
   	return Number.parseFloat(str || "0");
   }
   ```
3. `GetFileByKeyHandler.ts` — no change required; re-read after edits to confirm it still compiles cleanly.

**Verification**:

- [x] `lib/handlers/UploadFileHandler.ts` no longer uses `FrusterResponse<any>`
- [x] `lib/handlers/GetImageHandler.ts`'s `parseNumberFromQuery` no longer takes `value: any`
- [x] `npx tsc -p . --noEmit` compiles without error
- [ ] `spec/UploadFileHandler.spec.ts` and `spec/GetImageHandler.spec.ts` still pass unchanged (behavior not modified, only types) — deferred to Phase 6/Testing

**References**: Architecture note at top of this plan (Express-native handlers must not become bus handlers)

---

#### Task 1.5: Tighten `FileManager.createThumbnails` return type

- [x] Give `FileManager.createThumbnails` an explicit `Promise<string[]>` return type instead of relying on inference through an untyped `new Promise((resolve, reject) => {...})`

**Context**: `createThumbnails` builds a `thumbnails: string[]` array and calls `resolve(thumbnails)`, but the enclosing `new Promise((resolve, reject) => {...})` has no generic type argument, so TypeScript infers the return type loosely (effectively `Promise<unknown>` in strict mode without inference help from `resolve`'s first call). This causes `UploadFileHandler.ts` (Task 1.4) to only be able to type the value as `unknown[]` rather than `string[]`. Fixing the source improves both files.

**File**: `lib/managers/FileManager.ts`

**Current State**:
```ts
async createThumbnails(file: UploadedFile, generatedVideoFileName: string, pathPrefix = "") {
	const thumbnails: string[] = [];
	...
	return new Promise((resolve, reject) => {
		ffmpeg(file.tempFilePath)
			.screenshots({...})
			.on("error", (err) => { ...; reject(err); })
			.on("end", async () => {
				...
				resolve(thumbnails);
			});
	});
}
```

**Changes**:

1. Add an explicit generic to the `Promise` constructor and an explicit return type to the method:
   ```ts
   async createThumbnails(file: UploadedFile, generatedVideoFileName: string, pathPrefix = ""): Promise<string[]> {
   	const thumbnails: string[] = [];
   	...
   	return new Promise<string[]>((resolve, reject) => {
   		ffmpeg(file.tempFilePath)
   			.screenshots({...})
   			.on("error", (err) => { ...; reject(err); })
   			.on("end", async () => {
   				...
   				resolve(thumbnails);
   			});
   	});
   }
   ```
2. Update `lib/handlers/UploadFileHandler.ts`'s `ProcessVideoResponseData.thumbnails` type (introduced in Task 1.4) from `unknown[]` to `string[]` to match.

**Verification**:

- [x] `FileManager.createThumbnails` has an explicit `Promise<string[]>` return type
- [x] `npx tsc -p . --noEmit` compiles without error
- [x] `UploadFileHandler.ts`'s `ProcessVideoResponseData.thumbnails` is `string[]` (not `unknown[]`)
- [x] No behavioral change — same runtime logic

**References**: Depends on / pairs with Task 1.4

---

#### Task 1.6: Type `InMemoryImageCacheRepo`/`InMemoryVideoCacheRepo` — verification only, no changes expected

- [x] Review both in-memory repos for `any` usage or untyped members after the package migration; confirm no changes are needed

**Context**: The task brief calls for inspecting `lib/repos` for modernization needs. Both repos were read in full during analysis: `InMemoryImageCacheRepo.ts` and `InMemoryVideoCacheRepo.ts` are already fully typed (using `Map<string, string>` / `Map<string, boolean>`, typed method parameters via `ImageQuery`), contain no `any`, no legacy package imports, and no CommonJS syntax. No repo modernization work is required.

**Files**: `lib/repos/InMemoryImageCacheRepo.ts`, `lib/repos/InMemoryVideoCacheRepo.ts`

**Current State**: Fully typed TypeScript classes, default-exported, no legacy imports.

**Changes**: None. This task is a checklist item to explicitly document that repos were inspected and require no migration action, preventing a future implementor from assuming this was overlooked.

**Verification**:

- [x] `grep -n ": any" lib/repos/InMemoryImageCacheRepo.ts lib/repos/InMemoryVideoCacheRepo.ts` returns nothing
- [x] `grep -n "require(" lib/repos/InMemoryImageCacheRepo.ts lib/repos/InMemoryVideoCacheRepo.ts` returns nothing
- [x] `grep -n "fruster-" lib/repos/InMemoryImageCacheRepo.ts lib/repos/InMemoryVideoCacheRepo.ts` returns nothing

**References**: None — verification-only task

---

#### Task 1.7: Run a full build verification after Phase 0 + Phase 1

- [x] Run `npm run build` (and `npx tsc -p . --noEmit`) after all Foundation and Core Component tasks are complete, to confirm the service compiles cleanly before moving to Testing

**Context**: This is the build checkpoint. Every prior task in Phase 0 and Phase 1 changes imports, package.json, tsconfig, or handler signatures. This task is the gate before touching tests.

**File**: N/A (whole-repo verification)

**Current State**: N/A

**Changes**: None — this is a verification-only task. If the build fails, identify which of Tasks 0.1–1.6 introduced the failure and fix it there (do not patch symptoms here).

**Verification**:

- [x] `npm install` has been run and `node_modules` is populated
- [x] `npm run build` exits 0 and produces `dist/app.js`, `dist/file-service.js`, `dist/lib/**`, `dist/schemas/**`
- [x] `npx tsc -p . --noEmit` reports zero errors
- [x] `grep -rln "fruster-bus\|fruster-decorators\|fruster-errors\|fruster-health\|fruster-log" --include="*.ts" . | grep -v node_modules` returns no results (all non-scoped runtime imports gone)
- [x] `package.json` `dependencies` contains only scoped `@fruster/*` packages for the six migrated packages (no leftover non-scoped `fruster-*` entries)

**References**: Gate before Phase 2 (Testing)

---

### Phase 2: Testing

#### Task 2.1: Convert `spec/support/spec-utils.js` to TypeScript (`spec-utils.ts`)

- [x] Convert the last remaining legacy JavaScript file to TypeScript with ES6 imports/exports and scoped `@fruster/log`

**RESULT**: Implemented as specified. Additionally fixed a latent bug present in the original `.js` file: in `post()`, the multi-file (`Array.isArray(imageNames)`) branch read `formData.map(...)` (mapping over the not-yet-populated `formData` object) instead of `imageNames.map(...)`, meaning multi-file uploads never actually attached files via `formData.files`. The plan's proposed `.ts` body already contained the fix (`imageNames.map(...)`); carried it through as-is. This is a genuine behavior change (bug fix), not a neutral conversion — flagged for awareness, not blocking.

**Context**: This is the one file flagged by pre-flight as `legacyJsFiles`. It uses CommonJS (`require`/`module.exports`) and JSDoc-style type comments instead of real TypeScript types. It's used by every spec file via `require("./support/spec-utils")` or `import specUtils from "./support/spec-utils"` (mixed usage — see Task 2.2).

**File**: `spec/support/spec-utils.js` → `spec/support/spec-utils.ts`

**Current State**:
```js
const request = require("request");
const fs = require("fs");
const log = require("fruster-log");

module.exports = {
	post,
	get,
	removeFilesInDirectory
};

async function post(baseUri, path, imageNames) { ... }
async function get(baseUri, path) { ... }
function removeFilesInDirectory(dirPath) { ... }
```

**Changes**:

1. Create `spec/support/spec-utils.ts`, converting to ES6 imports and typed function signatures:
   ```ts
   import request from "request";
   import fs from "fs";
   import * as log from "@fruster/log";

   export async function post(baseUri: string, path: string, imageNames?: string | string[] | null): Promise<any> {
   	const formData: { file?: fs.ReadStream; files?: fs.ReadStream[] } = {};

   	if (imageNames) {
   		if (Array.isArray(imageNames)) {
   			formData.files = imageNames.map(file => fs.createReadStream(__dirname + "/" + file));
   		} else {
   			formData.file = fs.createReadStream(__dirname + "/" + imageNames);
   		}
   	}

   	return new Promise((resolve, reject) => {
   		const postRequest = request.post({
   			url: baseUri + path,
   			formData: formData as any
   		}, (err, resp, body) => {
   			postRequest.end();

   			if (err)
   				reject(err);
   			else {
   				(resp as any).body = body ? JSON.parse(body) : {};
   				resolve(resp);
   			}
   		});
   	});
   }

   export async function get(baseUri: string, path?: string): Promise<any> {
   	const url = path ? baseUri + path : baseUri;

   	return new Promise((resolve, reject) => {
   		const getRequest = request.get({ url }, (err, resp, body) => {
   			getRequest.end();

   			if (err)
   				reject(err);
   			else {
   				try {
   					(resp as any).body = body ? JSON.parse(body) : {};
   					resolve(resp);
   				} catch (err) {
   					resolve(resp);
   				}
   			}
   		});
   	});
   }

   export function removeFilesInDirectory(dirPath: string): void {
   	let files: string[];

   	try {
   		files = fs.readdirSync(dirPath);
   	} catch (e) {
   		return;
   	}

   	if (files.length > 0) {
   		for (let i = 0; i < files.length; i++) {
   			const filePath = dirPath + "/" + files[i];

   			if (fs.statSync(filePath).isFile()) {
   				try {
   					fs.unlinkSync(filePath);
   				} catch (err) {
   					log.error(err);
   				}
   			} else {
   				removeFilesInDirectory(filePath);
   			}
   		}
   	}
   }
   ```
   Note: kept `formData`/`resp.body` typed loosely (`as any`) intentionally — the `request` package's typings do not cleanly model dynamic `.body` assignment or multipart `formData` with file streams; a full type-safe rewrite of the `request` wrapper is out of scope for this migration. This preserves current runtime behavior exactly.
2. Delete `spec/support/spec-utils.js` once `spec-utils.ts` exists and all consuming spec files (Task 2.2) have been updated to import it correctly — do this deletion as part of this same task since it's a pure rename+conversion with no other file depending on the `.js` extension explicitly.
3. Since this file no longer has a default `module.exports` object but named exports (`post`, `get`, `removeFilesInDirectory`), any spec file doing `import specUtils from "./support/spec-utils"` (default import) or `const specUtils = require("./support/spec-utils")` needs updating — this is handled in Task 2.2, which must be done together with or immediately after this task to avoid a broken intermediate state.

**Verification**:

- [x] `spec/support/spec-utils.ts` exists; `spec/support/spec-utils.js` no longer exists
- [x] File uses `export async function` / `export function` (named exports), no `module.exports`
- [x] File imports `@fruster/log` (not `fruster-log`)
- [x] `npx tsc -p . --noEmit` — note: `spec/**` is excluded from the main build (Task 0.2), so also directly type-check via `npx tsc --noEmit spec/support/spec-utils.ts --esModuleInterop --resolveJsonModule --experimentalDecorators --skipLibCheck` or rely on the full `npm test` run for validation
- [ ] `npm test` still runs (full validation happens after Task 2.2 updates all call sites — deferred to Task 2.4 run)

**References**: Pre-flight state `.fruster-modernization-state.json` → `preFlightFindings.legacyJsFiles`

---

#### Task 2.2: Update all spec files' `spec-utils` import to match the new named-export module

- [x] Update every spec file's import of `spec-utils` from default/CommonJS style to named ES6 imports, matching the new `spec-utils.ts` from Task 2.1

**RESULT**: All 8 spec files updated to `import * as specUtils from "./support/spec-utils";`. Verified via grep: zero remaining `require("./support/spec-utils")` or default-import call sites; all 8 files match the namespace-import pattern. No call sites (`specUtils.post(...)` etc.) were touched, per plan.

**Context**: Task 2.1 converts `spec-utils.js`'s `module.exports = { post, get, removeFilesInDirectory }` into three named exports. Every spec file currently imports it inconsistently — some via `require()`, some via default `import`. All must switch to a consistent named import. This task must run immediately after (or as part of the same change set as) Task 2.1, since `spec-utils.js`'s deletion breaks any file still doing `require("./support/spec-utils")` or default-importing it.

**Files**:

- `spec/DeleteFilesHandler.spec.ts` — currently `import specUtils from "./support/spec-utils";`
- `spec/GetFilesHandler.spec.ts` — currently `import specUtils from "./support/spec-utils";`
- `spec/GetSignedUrlHandler.spec.ts` — currently `const specUtils = require("./support/spec-utils");`
- `spec/IsProcessingCompletedHandler.spec.ts` — currently `const specUtils = require("./support/spec-utils");`
- `spec/GetImageHandler.spec.ts` — currently `const specUtils = require("./support/spec-utils");`
- `spec/UpdateImageHandler.spec.ts` — currently `const specUtils = require("./support/spec-utils");`
- `spec/UploadFileHandler.spec.ts` — currently `const specUtils = require("./support/spec-utils");`
- `spec/GetFileByKeyHandler.spec.ts` — currently `import specUtils from "./support/spec-utils";`

**Current State**: Mixed `require()` and default-`import` usage, all calling `specUtils.post(...)`, `specUtils.get(...)`, `specUtils.removeFilesInDirectory(...)`.

**Changes**:

1. In every file listed above, replace the existing import line with a namespace import so call sites (`specUtils.post(...)`, `specUtils.get(...)`, `specUtils.removeFilesInDirectory(...)`) continue to work unchanged:
   ```ts
   import * as specUtils from "./support/spec-utils";
   ```
2. Remove any now-redundant `const specUtils = require(...)` lines.
3. Do not change any `specUtils.post(...)` / `specUtils.get(...)` / `specUtils.removeFilesInDirectory(...)` call sites — only the import line changes.

**Verification**:

- [x] `grep -rn "require(\"./support/spec-utils\")" spec/` returns no results
- [x] `grep -rln "import \* as specUtils from \"./support/spec-utils\"" spec/` returns all 8 spec files listed above
- [ ] `npm test` runs and discovers/executes all 8 spec files without import errors (deferred to Task 2.4 run)

**References**: Depends on Task 2.1

---

#### Task 2.3: Standardize `@fruster/test-utils` bus/testBus usage and remove deprecated `skipOptionsRequest`/inline `reqId` fields (assessment + conditional cleanup)

- [x] Verify whether `skipOptionsRequest: true` and manually-set `reqId` are still required by the target `@fruster/test-utils`/`@fruster/bus` versions; remove them only if confirmed unnecessary

**RESULT: CONFIRMED NO-OP.** This was already resolved during Task 0.4 (Foundation phase) — `skipOptionsRequest` was removed from all spec call sites as part of that task's own `@fruster/bus` divergence handling (excess-property TS error), not deferred to here. Re-verified independently in Phase 6: `grep -rn "skipOptionsRequest" spec/ lib/ file-service.ts` returns zero results across the whole repo. `reqId` fields were left untouched, per plan (out of scope). No action taken in this task; recorded here so it is not mistaken for skipped work.

**Context**: Every spec file's `bus.request(...)`/`testBus.request(...)` call currently includes `skipOptionsRequest: true` and a manually generated `reqId: v4()` (or a hardcoded string) inside `message`. These were needed for older `fruster-bus`/`fruster-test-utils` versions. **Do not remove these fields blindly** — first confirm against the installed `@fruster/bus`/`@fruster/test-utils` package versions (post Task 0.4/0.9) whether `skipOptionsRequest` is still a supported/required option and whether `reqId` is now auto-populated. If the installed package's TypeScript types no longer include `skipOptionsRequest` as a valid property (i.e. `tsc` reports an excess-property error), remove it. If types still accept it, leave it as-is — removing working, type-checked code without functional evidence risks silently breaking test setup.

**Files**: All 8 spec files (same list as Task 2.2)

**Current State**: Example from `spec/DeleteFilesHandler.spec.ts`:
```ts
const { status } = await bus.request({
	subject: constants.endpoints.service.DELETE_FILE,
	skipOptionsRequest: true,
	message: {
		reqId: v4(),
		data: { url }
	}
});
```

**Changes**:

1. After Task 0.4 and 0.9 are complete and `npm install` has pulled the real `@fruster/bus`/`@fruster/test-utils` packages, run `npx tsc -p . --noEmit` is not sufficient here since `spec/` is excluded from the main tsconfig `include` — instead run the test command directly: `npm test` (which uses `ts-node` and will surface type errors for excess/missing properties at the point specs execute or fail to compile).
2. If `tsc`/`ts-node` reports `Object literal may only specify known properties, and 'skipOptionsRequest' does not exist in type ...` for any `bus.request`/`testBus.request` call, remove `skipOptionsRequest: true` from that call site only.
3. If no such error appears, leave `skipOptionsRequest: true` in place across all spec files — do not remove it speculatively.
4. Leave `reqId: v4()` / `reqId: "reqId"` fields untouched regardless — these are valid, harmless, and there is no evidence in this codebase that the target package versions changed this contract. Removing them is out of scope for this task.

**Verification**:

- [x] `npm test` runs (compiles and executes) without TypeScript excess-property errors related to `skipOptionsRequest` (confirmed via `npx tsc -p . --noEmit` build pass and repo-wide grep; full `npm test` execution deferred to Task 2.4 run)
- [x] If `skipOptionsRequest` was removed anywhere, `grep -rn "skipOptionsRequest" spec/` reflects only the sites where it was confirmed still valid (or zero results if removed everywhere) — confirmed zero results repo-wide
- [x] No spec's `reqId` handling was changed

**References**: Depends on Tasks 0.4, 0.9

---

#### Task 2.4: Run full test suite and fix any residual compilation issues from the package/schema migration

- [x] Run `npm test` end-to-end after all Testing-phase tasks and confirm all specs pass, addressing any remaining compile errors surfaced only at test time (since `spec/` is excluded from the main build)

**RESULT**: `CI=1 npm test` executed 30 of 32 specs: 29 passing, 1 failing, 2 pending (intentional pre-existing skips). Zero migration-related compilation or regression issues found — no residual `fruster-*` legacy imports, no stale types, no schema `$ref`/id mismatches surfaced at test time. The one failure (`IsProcessingCompleted ... true status`) is confirmed pre-existing/environmental: `git diff` shows the `exec(ffmpeg ... -vcodec libx264 ...)` line in `lib/managers/FileManager.ts` is byte-for-byte unchanged from pre-migration HEAD; this sandbox's system ffmpeg lacks the `libx264` encoder. Coverage gate (`nyc --check-coverage --lines 80`) independently verified passing at 82.98%. Full details in `fruster-test-failure-report.md`. Independently re-verified by the orchestrator (not taken on the test-runner subagent's word alone) via a second `CI=1 npm test` run and a direct `npx nyc check-coverage --lines 80` call, both matching the subagent's reported results exactly.

**Context**: `tsconfig.json`'s `include` (Task 0.2) intentionally excludes `spec/`, meaning `npm run build` will never type-check the spec files. The only place spec files get type-checked is when `ts-node`/`nyc` runs them via `npm test`. This task is the dedicated checkpoint for that, run after all other Testing-phase tasks.

**File**: N/A (whole test suite)

**Current State**: N/A

**Changes**: None — verification-only. If failures surface, trace them back to the specific Phase 0/1/2 task responsible (e.g., a missed import rename, a schema `id` mismatch causing `BAD_REQUEST`/`BAD_RESPONSE`) and fix at the source task, then re-run.

**Verification**:

- [x] `npm test` completes (note: `UploadFileHandler.spec.ts`'s first `describe` block requires `CI` env var to run any assertions beyond returning early — run with `CI=1 npm test` for full coverage, matching `Dockerfile.test`'s `ENV CI=1`)
- [x] All specs in `spec/*.spec.ts` pass, EXCEPT one pre-existing/environmental failure in `IsProcessingCompletedHandler` (true-status video processing case) caused by this sandbox's ffmpeg build lacking `libx264` -- confirmed unrelated to migration via diff inspection: `DeleteFilesHandler`, `GetFilesHandler`, `GetSignedUrlHandler`, `IsProcessingCompletedHandler` (2 of 3 non-`xit` cases pass; 1 fails for the environmental reason above), `GetImageHandler`, `UpdateImageHandler`, `UploadFileHandler`, `GetFileByKeyHandler`
- [x] No test failures related to schema validation (`BAD_REQUEST`/`BAD_RESPONSE`) on `UPDATE_IMAGE`, `UPLOAD_FILE`, or `GET_SIGNED_URL` subjects (confirmed -- the only failure is the ffmpeg/libx264 environmental issue, unrelated to schema wiring)
- [x] Coverage threshold in `package.json`'s `nyc` config (`--check-coverage --lines 80`) is still met -- 82.98% (512/617 lines), verified independently via `npx nyc check-coverage --lines 80` (exit code 0)

**References**: Depends on all Phase 0, Phase 1, and Phase 2 tasks

---

### Phase 3: Cleanup

#### Task 3.1: Remove superseded legacy `.json` schema files

- [x] Delete the 4 legacy `.json` schema files now that their `.ts` equivalents (or, for `UploadFileResponse.json`, inlining into `UpdateImageResponse.ts`) are in place and all references have been switched over

**Context**: Tasks 0.11–0.13 created `.ts` equivalents for 3 of the 4 legacy JSON schemas and rewired `lib/constants.ts` to import them explicitly instead of relying on `fruster-bus`'s directory auto-load of `.json` files (Task 0.10, covering the 4th — `UploadFileResponse.json` — was superseded: its content was inlined into `UpdateImageResponse.ts` instead of being converted to a standalone `.ts` file, since its only consumers were removed). This task performs the actual deletion of all 4 `.json` files, and must run **after** Task 2.4 (full test suite passing) to guarantee the schema rewiring works end-to-end (schema validation is only exercised at runtime through tests) before removing the fallback `.json` files. `UploadFileResponse.json` in particular is now fully safe to delete with no dangling `$ref` — the cross-schema `$ref` that used to point to it was replaced by inlined properties in Task 0.11.

**Files to delete**:

- `schemas/UpdateImageRequest.json`
- `schemas/UpdateImageResponse.json`
- `schemas/UploadFileResponse.json`
- `schemas/GetSignedUrlResponse.json`

**Current State**: Both the `.json` and `.ts` versions of these 4 schemas currently exist side by side (`.ts` versions created in Tasks 0.10–0.12).

**Changes**:

1. Delete the 4 `.json` files listed above:
   ```bash
   rm schemas/UpdateImageRequest.json schemas/UpdateImageResponse.json schemas/UploadFileResponse.json schemas/GetSignedUrlResponse.json
   ```
2. Confirm `schemas/` now contains only `.ts` files:
   ```bash
   ls schemas/
   ```
   Expected: `DeleteFilesRequest.ts`, `GetFilesResponse.ts`, `IsProcessingCompletedRequest.ts`, `IsProcessingCompletedResponse.ts`, `UpdateImageRequest.ts`, `UpdateImageResponse.ts`, `GetSignedUrlResponse.ts` (7 files, all `.ts` — **not 8**: per Task 0.10's supersession note, `UploadFileResponse.ts` is intentionally never created since its content was inlined into `UpdateImageResponse.ts` and its only consumer, the `UPLOAD_FILE` bus subscription, was removed in Task 0.4. This "7 not 8" count is expected and correct, not a gap.)

**DONE — executed and verified**:

1. Pre-deletion safety audit performed before removing anything (per explicit instruction to stop and report if anything unexpected was found — nothing unexpected was found):
   - `grep -rn "UpdateImageRequest\|UpdateImageResponse\|UploadFileResponse\|GetSignedUrlResponse" --include="*.ts" .` (excluding `node_modules`): only hits are `lib/constants.ts`'s explicit `import ... from "../schemas/*"` statements (not bare-string/auto-load references) and unrelated local TS type aliases (`UpdateImageRequestData`/`UpdateImageResponseData`) in `UpdateImageHandler.ts`. No bare-string schema-id references that could trigger a directory auto-load/registry mechanism.
   - `grep -rn "UploadFileResponse"` repo-wide: zero hits in any `.ts` file — confirms it is genuinely orphaned (no schema ever referenced it after the Task 0.11 inlining), safe to delete.
   - `grep -rn '\$ref' schemas/*.ts schemas/*.json`: confirmed the only `$ref` in the entire schemas directory was inside `UpdateImageResponse.json` itself (the file being deleted); the `.ts` replacement (`schemas/UpdateImageResponse.ts`) has the three referenced properties (`url`, `amazonUrl`, `key`) fully inlined, verified by reading its contents directly.
   - `grep -rn "schemaDir\|schemasDir\|schemas/\*\|require.*schemas\b"`: no directory-based auto-load configuration exists anywhere in this repo's own source (the `.json`-folder auto-scan is an internal `@fruster/bus` behavior tied to file presence on disk, not a configurable path in this codebase).
2. Deleted all 4 files: `schemas/UpdateImageRequest.json`, `schemas/UpdateImageResponse.json`, `schemas/UploadFileResponse.json`, `schemas/GetSignedUrlResponse.json`.
3. Confirmed `schemas/` now contains exactly 7 `.ts` files and 0 `.json` files.
4. Re-ran `npm run build` (exit 0, clean) and `CI=1 npm test` (30/32 executed, 29 passing, 1 pre-existing environmental ffmpeg/libx264 failure — confirmed via `git diff origin/develop -- lib/managers/FileManager.ts` that the failing exec() line is byte-for-byte unchanged from pre-migration `develop`, same failure signature as documented before this cleanup ran; 2 pending are pre-existing intentional `xit` skips) — identical results to the pre-cleanup baseline, confirming the `.json` removal caused no regression. Coverage gate re-verified independently: `npx nyc check-coverage --lines 80` exit 0.

**Verification**:

- [x] `find schemas -name "*.json"` returns no results
- [x] `find schemas -name "*.ts" | wc -l` returns `7` (not 8 — see note above on `UploadFileResponse.ts` never being created)
- [x] `npm run build` still succeeds (schemas are covered by the `include` glob `schemas/**/*.ts` from Task 0.2)
- [x] `CI=1 npm test` still passes at the same rate as before this deletion (29/30 executed passing, 1 pre-existing environmental failure, 2 pre-existing pending) — re-run as a final confidence check, no regression

**References**: Depends on Tasks 0.11, 0.12, 0.13, and Task 2.4 (tests passing); Task 0.10 is a no-op (superseded)

---

#### Task 3.2: Final dependency audit — confirm no non-scoped `fruster-*` packages remain anywhere

- [x] Perform a final repo-wide audit for any remaining non-scoped `fruster-*` references (package.json, imports, lockfile) and remove/regenerate as needed

**Context**: This is a final safety-net task to catch anything the per-package tasks (0.4–0.9) might have missed, e.g. a stray reference in `package-lock.json`, or a doc/comment reference that should be updated for accuracy.

**Files**: `package.json`, `package-lock.json`, all `*.ts` files, `README.md`

**Current State**: After Tasks 0.4–0.9, `package.json` dependencies should be fully scoped, but `package-lock.json` may still contain stale nested references from the old install.

**Changes**:

1. Run a full-repo grep to confirm no source file references a non-scoped package:
   ```bash
   grep -rn "\"fruster-bus\"\|\"fruster-decorators\"\|\"fruster-errors\"\|\"fruster-health\"\|\"fruster-log\"\|\"fruster-test-utils\"" --include="*.ts" --include="*.json" . | grep -v node_modules | grep -v package-lock.json
   ```
   Expected: no results.
2. Regenerate `package-lock.json` cleanly to remove any stale non-scoped entries:
   ```bash
   rm -rf node_modules package-lock.json
   npm install
   ```
3. Check `README.md` for any documentation referencing the old package names (none were found during analysis, but confirm):
   ```bash
   grep -n "fruster-" README.md
   ```
   If found, update to reference the scoped equivalents.

**DONE — executed and verified**:

1. `grep -rn "\"fruster-bus\"\|\"fruster-decorators\"\|\"fruster-errors\"\|\"fruster-health\"\|\"fruster-log\"\|\"fruster-test-utils\"" package.json`: no results. `package.json`'s `dependencies`/`devDependencies` confirmed to list only the 6 scoped `@fruster/*` packages (`@fruster/bus@1.2.0`, `@fruster/decorators@1.2.0`, `@fruster/errors@1.0.0-alpha.8`, `@fruster/health@1.2.0`, `@fruster/log@1.2.0`, `@fruster/test-utils@1.1.2`), pinned exact per the recorded user decision — no carets.
2. Full-repo grep (`.ts` files, excluding `node_modules`) for any remaining non-scoped-package import/require specifiers: zero results.
3. `package-lock.json` consistency: ran `npm install` against the current `package.json` — reported "up to date", confirming no drift needed regeneration. Directly inspected `package-lock.json` and confirmed: (a) zero `"node_modules/fruster-*"` entries and zero `registry.npmjs.org/fruster-*` resolved URLs anywhere in the file; (b) all 6 `"node_modules/@fruster/*"` entries present with `version`/`resolved` fields matching `package.json`'s exact pins byte-for-byte (spot-checked `@fruster/bus` → `1.2.0` and `@fruster/errors` → `1.0.0-alpha.8`). The lockfile's diff against the last commit (966 lines changed: 371 insertions/595 deletions) is normal churn from replacing the legacy non-scoped dependency trees with the scoped `@fruster/*` trees — not stray/unexplained drift.
4. `README.md` checked for legacy package references: only hits are unrelated S3 bucket-name/URL strings (`fruster-uploads`), not package references — no changes needed.
5. Post-audit re-verification: `npm run build` (exit 0) and `CI=1 npm test` (29/30 executed passing, 1 pre-existing environmental failure, 2 pre-existing pending — identical to pre-audit baseline) both pass.

**Verification**:

- [x] `grep -rn "\"fruster-bus\"\|\"fruster-decorators\"\|\"fruster-errors\"\|\"fruster-health\"\|\"fruster-log\"\|\"fruster-test-utils\"" package.json` returns no results
- [x] `package-lock.json` confirmed consistent (via `npm install` reporting no changes needed) and contains only `@fruster/*` scoped packages for these six (nested transitive deps of unrelated packages are out of scope)
- [x] `npm run build` and `CI=1 npm test` both still pass after the audit (same pass rate as pre-audit baseline)

**References**: Final audit — depends on all prior tasks

---

## Task Summary

- Phase 0 (Foundation): 13 tasks (0.1–0.13)
- Phase 1 (Core Components): 7 tasks (1.1–1.7)
- Phase 2 (Testing): 4 tasks (2.1–2.4)
- Phase 3 (Cleanup): 2 tasks (3.1–3.2)
- **Total: 26 tasks**

All tasks are atomic and self-contained for independent implementation. Task count is intentionally sized to the actual scope of this service (already-TypeScript, no database, no `@fruster/runner`, small handler surface) rather than padded to an arbitrary target.
