"""Offline per-check mirror for a synthetic candidate and its merge base."""

import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

WARNINGS = ("advisory-one", "advisory-two")


@dataclass(frozen=True)
class Check:
    name: str
    command: str
    cwd: str | None = None
    skip_reason: str | None = None


@dataclass
class CheckResult:
    status: str
    output: str
    reason: str = ""


def load_manifest(_path):
    mode = os.environ["FIXTURE_BASELINE_MODE"]
    extra = {
        "warnings": tuple(f"passing-{i}" for i in range(1, 29)) + WARNINGS,
        "partial": ("extra-failure", *WARNINGS),
        "different-output": ("overlay-import", "workflow-parity"),
    }.get(mode, ())
    if mode == "missing-check" and Path("candidate").exists():
        extra = ("extra-failure",)
    return [
        Check(name, f'exec "{sys.executable}" check.py {name}')
        for name in ("passing", "regression", *extra)
    ]


def run_shell_command(command, *, cwd, env, timeout):
    return subprocess.run(
        command,
        cwd=cwd,
        env=env,
        timeout=timeout,
        shell=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )


def run_check(check):
    if (
        os.environ["FIXTURE_BASELINE_MODE"] == "different-phase"
        and check.name == "regression"
    ):
        setup = run_shell_command(
            "test -e candidate || (echo 'Fixture assertion failed'; exit 1)",
            cwd=Path.cwd(),
            env=os.environ.copy(),
            timeout=1,
        )
        if setup.returncode:
            return CheckResult("fail", setup.stdout)
    timeout = 30 if os.environ["FIXTURE_BASELINE_MODE"] == "controller-timeout" else 1
    if timeout == 30 and check.name == "regression" and not Path("candidate").exists():
        # Reset the idle clock after the absolute clock starts. The replay
        # still hangs so the validator has to enforce its absolute deadline.
        print("Fixture base regression started", flush=True)
    result = run_shell_command(
        check.command, cwd=Path.cwd(), env=os.environ.copy(), timeout=timeout
    )
    if check.name in WARNINGS:
        return CheckResult("warn", result.stdout, "advisory-only")
    return CheckResult("fail" if result.returncode else "pass", result.stdout)


def run_checks(checks):
    return [run_check(check) for check in checks]


def main(_args):
    return (
        42 if any(row.status == "fail" for row in run_checks(load_manifest(""))) else 0
    )
