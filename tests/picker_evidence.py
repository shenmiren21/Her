"""Run the native Cancel probe, retaining evidence and distinguishing failures from blockers."""
import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

BASE = Path(__file__).resolve().parent


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_events(path):
    if not path.exists():
        return [], []
    rows, errors = [], []
    for number, line in enumerate(path.read_text(encoding="utf-8-sig", errors="replace").splitlines(), 1):
        try:
            row = json.loads(line)
            if not isinstance(row, dict):
                raise ValueError("not an object")
            rows.append(row)
        except ValueError:
            errors.append(f"invalid event line {number}")
    return rows, errors


def evaluate(events, errors, returncode, timeout, rounds):
    terminals = [e for e in events if e.get("kind") == "terminal"]
    # Explicit app failure is never overwritten by an infrastructure timeout.
    failed = next((e for e in terminals if e.get("result") == "FAIL"), None)
    if failed:
        return "FAIL", failed.get("reason", "native worker reported FAIL")
    if timeout:
        return "BLOCKED", "worker timed out; inspect last event and isolated child PID"
    if errors:
        return "BLOCKED", "; ".join(errors)
    if len(terminals) != 1 or events[-1] != terminals[0]:
        return "BLOCKED", "missing or invalid final record"
    terminal = terminals[0]
    if terminal.get("result") != "PASS":
        return "BLOCKED", terminal.get("reason", "worker did not reach PASS")
    if returncode != 0 or terminal.get("planned") != rounds or terminal.get("exited") is not False:
        return "BLOCKED", "terminal status disagrees with worker exit or plan"
    starts = [e for e in events if e.get("kind") == "started"]
    if len(starts) != 1 or not isinstance(starts[0].get("pid"), int):
        return "BLOCKED", "missing unique child process identity"
    pid = starts[0]["pid"]
    if terminal.get("pid") != pid:
        return "BLOCKED", "terminal process identity differs"
    # Require exact order and one action/pass for every planned iteration.
    steps = [e for e in events if e.get("kind") in {"action", "round_pass"}]
    expected = [(k, n) for n in range(1, rounds + 1) for k in ("action", "round_pass")]
    if [(e.get("kind"), e.get("round")) for e in steps] != expected:
        return "BLOCKED", "missing, duplicated or out-of-order round evidence"
    if any(e.get("pid") != pid for e in steps):
        return "BLOCKED", "child process identity changed"
    if any(e.get("action") != "native_cancel_bm_click" for e in steps if e["kind"] == "action"):
        return "BLOCKED", "non-native action evidence"
    if any(e.get("responding") is not True or not e.get("window") for e in steps if e["kind"] == "round_pass"):
        return "BLOCKED", "missing main-window or response assertion"
    return "PASS", "native Cancel process/window smoke only; no data or full REG acceptance"


def supervise(command, directory, rounds, timeout):
    timed_out, returncode = False, None
    with (directory / "worker.stdout.log").open("wb") as stdout, (directory / "worker.stderr.log").open("wb") as stderr:
        try:
            # subprocess.run kills only its worker on timeout, never an arbitrary HER process.
            returncode = subprocess.run(command, stdout=stdout, stderr=stderr, timeout=timeout, check=False).returncode
        except subprocess.TimeoutExpired:
            timed_out = True
        except OSError as exc:
            return {"result": "BLOCKED", "reason": f"worker could not start: {exc}", "worker_exit": None, "timeout": False, "recorded_rounds": 0}
    events, errors = read_events(directory / "events.jsonl")
    status, reason = evaluate(events, errors, returncode, timed_out, rounds)
    starts = [e for e in events if e.get("kind") == "started"]
    return {
        "result": status, "reason": reason, "worker_exit": returncode, "timeout": timed_out,
        "recorded_rounds": sum(e.get("kind") == "round_pass" for e in events),
        "child": starts[0] if len(starts) == 1 else None,
        "last_event": events[-1] if events else None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--exe", type=Path, required=True)
    parser.add_argument("--rounds", type=int, default=100)
    parser.add_argument("--wait-seconds", type=int, default=20)
    parser.add_argument("--timeout", type=int, help="external worker timeout in seconds")
    parser.add_argument("--output", type=Path, default=Path("build/qa"))
    parser.add_argument("--source-commit", help="declared build commit (not independently verified)")
    args = parser.parse_args()
    if not 1 <= args.rounds <= 1000 or not 5 <= args.wait_seconds <= 120 or (args.timeout is not None and args.timeout <= 0):
        parser.error("invalid rounds or timeout")
    args.output.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix="picker-", dir=args.output.resolve()))
    exe = args.exe.resolve()
    manifest = {
        "schema_version": 1, "scope": "native Cancel PID/main-window smoke only",
        "case": "UI-01/UI-03 partial, HER-QA-001", "planned_rounds": args.rounds,
        "exe_name": exe.name, "exe_sha256": digest(exe) if exe.is_file() else None,
        "source_commit_declared": args.source_commit, "os": platform.platform(),
        "worker_sha256": digest(BASE / "check-picker-qa.ps1"), "started_unix": time.time(),
    }
    (directory / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    powershell = shutil.which("powershell.exe")
    if os.name != "nt" or not powershell or not exe.is_file():
        result = {"result": "BLOCKED", "reason": "interactive Windows, Windows PowerShell and real EXE required", "recorded_rounds": 0}
    else:
        command = [powershell, "-NoProfile", "-File", str(BASE / "check-picker-qa.ps1"),
                   "-Exe", str(exe), "-RunDir", str(directory), "-Rounds", str(args.rounds), "-WaitSeconds", str(args.wait_seconds)]
        result = supervise(command, directory, args.rounds, args.timeout or (60 + args.rounds * (3 * args.wait_seconds + 5)))
    result.update(manifest, finished_unix=time.time())
    result["evidence_sha256"] = {f.name: digest(f) for f in directory.iterdir() if f.is_file()}
    (directory / "summary.json").write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"result": result["result"], "reason": result["reason"], "recorded_rounds": result["recorded_rounds"], "directory": str(directory)}, ensure_ascii=False))
    return {"PASS": 0, "FAIL": 1, "BLOCKED": 2}[result["result"]]


if __name__ == "__main__":
    sys.exit(main())
