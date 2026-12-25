"""Static audit of .github/workflows/*.yml (run in CI test job).

Guards the invariants the bot relies on:
- every job has timeout-minutes (no hung runner eating the free quota)
- top-level permissions are declared (least privilege)
- workflow_dispatch inputs are never interpolated directly into run:
  shell (script injection via crafted filenames/URLs); they must go
  through env: instead.
Requires PyYAML (CI installs it; locally optional).
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WF = ROOT / ".github" / "workflows"
INPUT_IN_RUN = re.compile(r"\$\{\{\s*(github\.event\.inputs|inputs)\.")
BROKEN_EXPR = re.compile(r"\$\{(?!\{)\s*(secrets|inputs|github)\.")


def main() -> int:
    try:
        import yaml
    except ImportError:
        print("PyYAML not installed; skipping workflow audit")
        return 0
    problems = []
    for path in sorted(WF.glob("*.yml")):
        text = path.read_text()
        doc = yaml.safe_load(text)
        if not isinstance(doc, dict):
            problems.append(f"{path.name}: not a mapping")
            continue
        if BROKEN_EXPR.search(text):
            problems.append(
                f"{path.name}: broken expression '${{ ... }}' "
                "(single brace; value would be a literal string)")
        if "permissions" not in doc:
            problems.append(f"{path.name}: missing top-level permissions")
        for job_name, job in (doc.get("jobs") or {}).items():
            if not isinstance(job, dict):
                continue
            if "timeout-minutes" not in job:
                problems.append(
                    f"{path.name}:{job_name} missing timeout-minutes")
            for step in job.get("steps") or []:
                run = (step or {}).get("run") or ""
                if INPUT_IN_RUN.search(run):
                    problems.append(
                        f"{path.name}:{job_name} interpolates inputs "
                        "directly into run: (use env: instead)")
    if problems:
        print("Workflow audit FAILED:")
        for p in problems:
            print(" -", p)
        return 1
    print(f"Workflow audit OK ({len(list(WF.glob('*.yml')))} workflows)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
