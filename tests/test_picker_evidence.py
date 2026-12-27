import json
import sys
import tempfile
import unittest
from pathlib import Path

from picker_evidence import evaluate, read_events, supervise


def records(rounds=2):
    rows = [{"kind": "started", "pid": 123, "round": 0}]
    for n in range(1, rounds + 1):
        rows += [{"kind": "action", "round": n, "pid": 123, "action": "native_cancel_bm_click"},
                 {"kind": "round_pass", "round": n, "pid": 123, "responding": True, "window": 1}]
    return rows + [{"kind": "terminal", "result": "PASS", "planned": rounds, "pid": 123, "exited": False}]


class EvidenceTest(unittest.TestCase):
    def test_complete(self):
        self.assertEqual(evaluate(records(), [], 0, False, 2)[0], "PASS")

    def test_missing_round(self):
        rows = records()
        del rows[2]
        self.assertEqual(evaluate(rows, [], 0, False, 2)[0], "BLOCKED")

    def test_wrong_pid(self):
        rows = records()
        rows[2]["pid"] = 222
        self.assertEqual(evaluate(rows, [], 0, False, 2)[0], "BLOCKED")

    def test_failure_even_after_timeout(self):
        rows = [{"kind": "terminal", "result": "FAIL", "reason": "unexpected exit"}]
        self.assertEqual(evaluate(rows, [], None, True, 2)[0], "FAIL")

    def test_zero_exit_without_evidence(self):
        self.assertEqual(evaluate([], [], 0, False, 2)[0], "BLOCKED")

    def test_wrong_exit_code(self):
        self.assertEqual(evaluate(records(), [], 2, False, 2)[0], "BLOCKED")

    def test_timeout(self):
        with tempfile.TemporaryDirectory() as temp:
            result = supervise([sys.executable, "-c", "import time; time.sleep(5)"], Path(temp), 2, .1)
            self.assertEqual(result["result"], "BLOCKED")
            self.assertTrue(result["timeout"])

    def test_subprocess_writes_evidence(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            payload = "\n".join(json.dumps(row) for row in records()) + "\n"
            code = f"from pathlib import Path; Path({str(directory / 'events.jsonl')!r}).write_text({payload!r}, encoding='utf-8')"
            result = supervise([sys.executable, "-c", code], directory, 2, 5)
            self.assertEqual(result["result"], "PASS")

    def test_malformed_records(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "events.jsonl"
            path.write_text("invalid\n", encoding="utf-8")
            events, errors = read_events(path)
            self.assertEqual(evaluate(events, errors, 0, False, 2)[0], "BLOCKED")


if __name__ == "__main__":
    unittest.main()
