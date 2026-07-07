# Fruster Modernization Test Failure Report

Generated: 2026-07-06T08:17:42Z
Service: fruster-file-service
Commit under test: 130d9db0fb1eeee8c4cf0e3b5e2010847439521c (develop, with in-progress modernization working-tree changes)

## Summary

- Total specs defined: 32
- Executed: 30
- Passing: 29 (96.7% of executed)
- Failing: 1 (3.3% of executed) — pre-existing/environmental, not a migration regression
- Pending (intentionally skipped): 2

### Migration Phase Results

- Fixed during modernization: 0 tests
- Pre-existing failures documented: 1 test (environmental — missing ffmpeg codec in this sandbox)
- Blocked (require manual fix): 0 tests
- Intentionally skipped (pre-existing `xit`/`xdescribe`): 2 tests

No test-level migration regressions were found. Task 2.1–2.3 prep work (spec-utils.ts conversion, import updates, `skipOptionsRequest` removal) was already complete and compiled/ran cleanly with no residual spec-level TypeScript errors.

## Test Execution

Command: `CI=1 npm test` (`nyc --reporter=html --check-coverage --lines 80 ts-node ./spec/support/jasmine-runner.ts`)
Exit code: 1 (see "Why exit code is 1" below — caused solely by the one pre-existing spec failure, not by the coverage gate)
Duration: ~1 second (Jasmine execution)

Raw Jasmine summary (from actual run output):

```
**************************************************
*                    Failures                    *
**************************************************

1) IsProcessingCompleted should possible to check a video is completed processing (true status)
  - Unhandled promise rejection: {"status":500,"error":{"code":"INTERNAL_SERVER_ERROR", ... }}

**************************************************
*                    Pending                     *
**************************************************

1) IsProcessingCompleted should possible to check a video is completed processing (false status)
  Temporarily disabled with xit

2) UploadFileHandler pt. 2 should fail to upload a large file
  No reason given

Executed 30 of 32 specs (1 FAILED) (2 PENDING) in 1 sec.
```

This result was confirmed identically across two independent full runs (random seeds 28688 and 97981), i.e. it is deterministic, not flaky.

**Note on CI=1**: `spec/UploadFileHandler.spec.ts`'s top-level `describe` block short-circuits (`return`) unless `process.env.CI` is set, per this guard in the file:

```ts
describe("UploadFileHandler", () => {
	if (!process.env.CI) {
		console.log("Enable test by setting env var CI to any value");
		return;
	}
	...
```

All runs in this report were executed with `CI=1` so that this suite's real assertions executed (matches `Dockerfile.test`'s `ENV CI=1`). A plain `npm test` would have silently skipped these assertions.

---

## Passing Tests (29 specs, all green)

Confirmed passing across suites: `spec/DeleteFilesHandler.spec.ts`, `spec/GetFileByKeyHandler.spec.ts`, `spec/GetFilesHandler.spec.ts`, `spec/GetImageHandler.spec.ts`, `spec/GetSignedUrlHandler.spec.ts`, `spec/IsProcessingCompletedHandler.spec.ts` (2 of its 3 non-pending specs — see failure below), `spec/UpdateImageHandler.spec.ts`, `spec/UploadFileHandler.spec.ts` (all its non-pending specs, executed correctly because `CI=1` was set).

---

## Fixed During Modernization

None. No migration-caused test failures were found during Task 2.4. This is a legitimate outcome: the orchestrator's Task 2.1–2.3 prep (spec-utils.ts conversion to named exports, `import * as specUtils` updates across all 8 spec files, `skipOptionsRequest` removal) already resolved all import/API-shape issues before this phase began, and `npm run build` passed clean going in. No schema `$ref`/id mismatches, no MongoDB projection issues, no stale `fruster-*` imports were found in any spec file at test-run time.

---

## Pre-Existing Failures (Not Migration-Related)

### Test: "should possible to check a video is completed processing (true status)"

**File**: `spec/IsProcessingCompletedHandler.spec.ts`

**Error** (raw tail of actual output):
```
Unhandled promise rejection: {"status":500,"error":{"code":"INTERNAL_SERVER_ERROR", ...
"detail":"Error: Command failed: ffmpeg -y -i /tmp/uploads/tmp-8-... -vf scale=... -vcodec libx264 ...
...
[vost#0:0 @ 0x5654c0e76980] Unknown encoder 'libx264'
[vost#0:0 @ 0x5654c0e76980] Error selecting an encoder
Error opening output file /tmp/videos/tra_small84c62ea.mp4.
Error opening output files: Encoder not found
```

**Root cause**: This sandbox's system-installed `ffmpeg` (7.1.2, Fedora/RPM build) was compiled with `--disable-encoders` and a curated re-enable list that excludes the patent-encumbered software `libx264` encoder — only hardware-accelerated H.264 encoders are present (`h264_amf`, `h264_nvenc`, `h264_qsv`, `h264_v4l2m2m`, `h264_vaapi`, `libopenh264`), none of which are usable without the corresponding GPU/driver stack. Verified directly:
```
$ ffmpeg -hide_banner -encoders | grep -i 264
 V....D libopenh264   ...
 V....D h264_amf      ...
 V....D h264_nvenc    ...
 V..... h264_qsv      ...
 V..... h264_v4l2m2m  ...
 V....D h264_vaapi    ...
```
No `libx264` entry exists on this host. This is a host/environment limitation, not a code defect.

**Is this migration-related?** No. Confirmed by diff inspection:
- `lib/handlers/IsProcessingCompletedHandler.ts`: diff is import-statement-only (`fruster-bus`→`@fruster/bus`, `fruster-decorators`→`@fruster/decorators`, `fruster-log`→`@fruster/log`).
- `lib/managers/FileManager.ts` (where the `exec(...)` ffmpeg invocation lives, including the `-vcodec libx264` argument at line 145): diff is import-statement changes, a `bus.publish()` call-shape update to match the new `@fruster/bus` API, and a TypeScript return-type annotation on an unrelated method (`createThumbnails`). The `exec(\`ffmpeg ... -vcodec libx264 ...\`)` line itself is byte-for-byte unchanged from the pre-migration commit.

This test would fail identically on the pre-migration codebase in this same sandbox — it depends on a system binary capability, not on any package this migration touched. It is expected to pass in the project's actual CI/Docker image (`Dockerfile.test`), which presumably bundles a full ffmpeg build with libx264.

**Recommendation**: No code action needed. If this is ever seen failing in the real CI pipeline (not this sandbox), investigate the CI image's ffmpeg build instead of the application code.

**Status**: Documented — pre-existing/environmental, not a migration regression, not fixed.

---

## Intentionally Skipped (Pending) — Not Failures

### 1. "should possible to check a video is completed processing (false status)"
**File**: `spec/IsProcessingCompletedHandler.spec.ts`
**Mechanism**: `xit(...)` with an inline comment: `// XIT because sometime processing completes when it checking. No way to keep file as processing.`
**Pre-existing?** Yes — present in the file before migration; migration diff for this file touches only the import lines. Not something to "fix" into running.

### 2. "should fail to upload a large file"
**File**: `spec/UploadFileHandler.spec.ts`
**Mechanism**: Wrapped in `xdescribe("UploadFileHandler pt. 2", ...)` (no explicit skip reason string given, hence Jasmine reports "No reason given").
**Pre-existing?** Yes — confirmed present in `HEAD` (last commit before this migration's working-tree changes) via `git show HEAD:spec/UploadFileHandler.spec.ts`, and the working-tree diff for this file does not touch that line.

Both are intentional, pre-existing skips unrelated to the modernization and are excluded from the failure tally per the orchestrator's instructions.

---

## Coverage Gate Status (distinct from spec pass/fail)

- Reporter configured: `nyc --reporter=html --check-coverage --lines 80`
- Actual line coverage from this run: **512/617 lines = 82.98%** (read from generated `coverage/index.html`)
- Threshold: 80% lines
- **Gate verdict: PASS**, verified independently of the Jasmine failure by re-running the check directly against the persisted `.nyc_output`:
  ```
  $ npx nyc check-coverage --lines 80; echo "GATE_EXIT=$?"
  GATE_EXIT=0
  ```
  This confirms the coverage gate itself is satisfied and is not a contributing cause of the nonzero exit code (see below).

## Why `CI=1 npm test` exits with code 1

The overall command exit code of 1 is caused **solely** by the one pre-existing/environmental Jasmine spec failure documented above (`IsProcessingCompleted ... true status`). It is not caused by the coverage gate (which independently passes, confirmed above) and not caused by any compilation error (the underlying `ts-node` process compiles and Jasmine executes 30 of 32 specs normally — this is spec execution failure, not a compilation/config failure).

---

## Recommendations

### Immediate Actions
None required for the migration itself. The one failure is environment-specific to this sandbox (missing `libx264` in the system ffmpeg build) and is expected to pass in the project's real CI Docker image.

### Migration Completion
- `npm run build` (tsc -p .) passes clean, exit code 0.
- All spec-level TypeScript compilation succeeds under `ts-node` (jasmine-runner.ts) — no residual `fruster-*` legacy imports, no stale types, no schema `$ref`/id mismatches surfaced.
- 0 migration-related test regressions found; 0 fixes were needed in this phase.
- Coverage gate (80% lines) passes at 82.98%.

### Next Steps
1. Run the suite in the project's actual `Dockerfile.test` environment (or any environment with a full/unrestricted ffmpeg build) to confirm the one currently-failing spec passes there as expected.
2. No tickets needed for migration-caused issues, since none were found.
3. Optional cleanup (non-blocking, unrelated to migration): the Jasmine DEPRECATION warnings in `spec/DeleteFilesHandler.spec.ts` ("async function took a done callback but also returned a promise") are pre-existing test style issues, not touched by this migration's import-only diff for that file.

---

## Appendix: Key Command Outputs

### Build check
```
$ npm run build
> fruster-file-service@0.0.1 build
> tsc -p .
(exit code 0, no output)
```

### Test run (tail, seed 97981)
```
Executed 30 of 32 specs (1 FAILED) (2 PENDING) in 1 sec.
Randomized with seed 97981.
```
(Exit code observed: 1 — attributable entirely to the one documented pre-existing failure.)

### Coverage gate independent verification
```
$ npx nyc check-coverage --lines 80; echo "GATE_EXIT=$?"
GATE_EXIT=0
```
