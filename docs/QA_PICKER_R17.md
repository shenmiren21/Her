# HER-QA-001 · native Cancel smoke and evidence

This extends the existing `tests/check-picker.ps1` without replacing it or changing app behavior. It targets desktop branch commit `660a7704a6df501945b4fd1265b0d706e2f4edbe` (R17). The default main branch is not the desktop build.

## Run on Windows

Use a dedicated interactive Windows test account/VM with WebView2, Python 3.12 and Windows PowerShell 5.1, no other HER instance. Use a trusted HER.exe from this build, not real user data. The runner creates a fresh isolated LOCALAPPDATA and WEBVIEW2_USER_DATA_FOLDER, does not configure or call an actual model. It sends the native Cancel control BM_CLICK, not an HTML button.

From the repository root:

```powershell
py -3 tests/picker_evidence.py --exe .\build\bin\HER.exe --rounds 3 --source-commit 660a7704a6df501945b4fd1265b0d706e2f4edbe
py -3 tests/picker_evidence.py --exe .\build\bin\HER.exe --rounds 100 --source-commit 660a7704a6df501945b4fd1265b0d706e2f4edbe
```

Set `--source-commit` to the commit that actually built the EXE; it is a declaration, not an attestation. If local PowerShell policy blocks the script, have the test-machine owner review/authorize the script; this runner does not bypass policy. Use `--timeout` for a bounded external worker duration.

Exit status: 0 = PASS of native button smoke only; 1 = observed app FAIL; 2 = BLOCKED (including unsupported environment, incomplete evidence or external timeout). Each run creates a new directory in build/qa. Evidence includes executable SHA256, worker SHA256, OS, declared source hash, events JSONL, stdout/stderr, summary and evidence hashes. Inspect the first failed step, PID, exit code, and whether the native Cancel was actually posted before attributing a failure to cancellation.

A report PASS covers only the repeated Cancel operation and main window/process checks. It does **not** establish REG-001–007 as passing: Esc, window X, successful image selection, existing draft/attachment preservation, DB side effects, and long-term resource trends require separate checks. Resource counters are samples, not leak verdicts. The external supervisor kills its worker on timeout, never an arbitrary HER process; use the recorded isolated PID/profile to manually close the test instance if left open. Retain the evidence directory; do not copy the profile into a public issue.

## Offline test of evidence logic

```sh
python -m unittest discover -s tests -p test_picker_evidence.py -v
```

This exercises synthetic evidence, missing events, PID mismatch, malformed records, worker failure and timeouts. It does not execute Windows UI. In a Linux environment, the real runner must return BLOCKED, not PASS.

## Remaining QA-B work

- Independently reproduce the original report on the affected EXE; run the same probe on the repair-candidate EXE and register separate hashes.
- Capture Windows Event Viewer/WER or dump if unexpected exit occurs; explicitly distinguish main-window hiding from process exit.
- Extend native UI automation to Esc, dialog close, successfully selecting a synthetic image, and verifying the draft/attachment/database baseline. Do not close HER-QA-001 on mocked tests or smoke alone.
