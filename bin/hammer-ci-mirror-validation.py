"""Apply closer CI evidence and keep the mirror's commands under HAM custody."""

import ast
import hashlib
import inspect
import json
import locale
import os
import re
import selectors
import shutil
import subprocess
import sys
import time
from contextlib import suppress
from dataclasses import fields, make_dataclass, replace
from pathlib import Path
from tempfile import NamedTemporaryFile
from types import ModuleType


LOG_LIMIT = 4 * 1024 * 1024
PROGRESS_INTERVAL = 15
SOCKET_PATH_FAILURE = re.compile(
    r"(?:OSError: AF_UNIX path too long|"
    r"(?:Error: )?(?:listen|bind) ENAMETOOLONG:[^\r\n]*)[ \t]*"
)


def socket_only_output(output):
    lines = [line for line in output.split("\n") if line.strip(" \t")]
    return len(lines) == 1 and SOCKET_PATH_FAILURE.fullmatch(lines[0]) is not None


class CheckDeadline(BaseException):
    """Leave the battery immediately so its outer owner can drain the group."""


class ProcessInspectionUnavailable(BaseException):
    """The Telegram guard explicitly returned no verdict for its Python lane."""


class BaselineSelectionUnavailable(BaseException):
    """The mirror did not honor the filtered base selection."""


def check_identity(check):
    return (
        check.name,
        check.cwd,
        hashlib.sha256(check.command.encode()).hexdigest(),
    )


def locally_scoped(check):
    return getattr(check, "tier", "fast") != "slow" and (
        "audit-oss-readiness-hardcodes.py" not in check.command
        or "--changed-files-base" in check.command
    )


def compatible_shell_runner(runner):
    """Only replace the known combined-output, keyword-only runner contract."""
    try:
        parameters = list(inspect.signature(runner).parameters.values())
    except (TypeError, ValueError):
        return False
    return (
        [parameter.name for parameter in parameters]
        == ["command", "cwd", "env", "timeout"]
        and [parameter.kind for parameter in parameters]
        == [inspect.Parameter.POSITIONAL_OR_KEYWORD]
        + [inspect.Parameter.KEYWORD_ONLY] * 3
        and all(
            parameter.default is inspect.Parameter.empty for parameter in parameters
        )
    )


def launch_check(command, *, cwd, env, pass_fds):
    env = dict(env)
    try:
        count = json.loads(env.get("HAM_VALIDATION_SLOT", "{}")).get("slotCount")
    except (ValueError, AttributeError):
        count = None
    slots = count if type(count) is int and count > 0 else 1
    try:
        cpus = len(os.sched_getaffinity(0))
    except (AttributeError, OSError):
        cpus = os.cpu_count() or 1
    default = min(cpus, max(2, cpus // slots))
    budget = {"slotCount": slots, "priority": None}
    if "GOMAXPROCS" not in env:
        # A manifest's shell assignments can override this inherited default.
        env["GOMAXPROCS"] = str(default)
        budget["gomaxprocsDefault"] = default
    shell = ["/bin/sh", "-c", command]
    options = {
        "cwd": cwd,
        "env": env,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.STDOUT,
        "pass_fds": pass_fds,
    }
    if sys.platform in {"darwin", "linux"} and (tool := shutil.which("nice")):
        try:
            proc = subprocess.Popen([tool, "-n", "10", *shell], **options)
        except (FileNotFoundError, PermissionError):
            pass
        else:
            budget["priority"] = "nice -n 10"
            return proc, budget
    return subprocess.Popen(shell, **options), budget


def run_attached(command, *, cwd, env, timeout, capture, record_budget=None):
    deadline = None if timeout is None else time.monotonic() + timeout
    pass_fds = ()
    env = os.environ if env is None else env
    if env.get("HAM_VALIDATION_SLOT_FD") == "9":
        try:
            lock = os.fstat(9)
            if f"{lock.st_dev}:{lock.st_ino}" != env.get("HAM_VALIDATION_SLOT_ID"):
                raise OSError("descriptor does not match the admitted lock")
        except OSError as exc:
            print(
                f"hammer CI mirror: validation slot descriptor 9 unavailable: {exc}",
                file=sys.stderr,
                flush=True,
            )
            env = dict(env)
            env.pop("HAM_VALIDATION_SLOT_FD", None)
            env.pop("HAM_VALIDATION_SLOT_ID", None)
        else:
            pass_fds = (9,)
    proc, budget = launch_check(command, cwd=cwd, env=env, pass_fds=pass_fds)
    if record_budget is not None:
        record_budget(budget)

    def remaining():
        if deadline is None:
            return None
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise CheckDeadline
        return seconds

    # Keep the repository runner's complete output for its own classification.
    # The private on-disk diagnostic is bounded independently by capture().
    output = bytearray()
    next_progress = 0
    with proc.stdout as stream, selectors.DefaultSelector() as selector:
        selector.register(stream, selectors.EVENT_READ)
        while True:
            if not selector.select(remaining()):
                continue
            chunk = os.read(stream.fileno(), 64 * 1024)
            if not chunk:
                break
            output.extend(chunk)
            capture(chunk)
            now = time.monotonic()
            if now >= next_progress:
                with suppress(BrokenPipeError, BlockingIOError):
                    print(
                        f"hammer CI mirror: check output received ({len(output)} bytes)",
                        file=sys.stderr,
                        flush=True,
                    )
                next_progress = now + PROGRESS_INTERVAL
    try:
        status = proc.wait(timeout=remaining())
    except subprocess.TimeoutExpired as exc:
        raise CheckDeadline from exc
    encoding = "utf-8" if sys.flags.utf8_mode else locale.getencoding()
    text = output.decode(encoding).replace("\r\n", "\n").replace("\r", "\n")
    return subprocess.CompletedProcess(command, status, text, None)


def main():
    arguments = sys.argv[1:]
    comparing = arguments[:1] == ["--baseline"]
    if sys.version_info < (3, 10):
        print("hammer CI mirror: Python 3.10 or newer is required", file=sys.stderr)
        return 75 if comparing else 127
    plan_path, receipt_path, script, *args = arguments[1:] if comparing else arguments
    script_path = Path(script).resolve()
    sys.argv = [script, *args]
    sys.path[0] = str(script_path.parent)
    plan = {"manifests": {}, "reason": "ci-evidence-unavailable"}
    with suppress(OSError, ValueError):
        plan = json.loads(Path(plan_path).read_text(encoding="utf-8"))
    baseline = None
    if comparing:
        baseline = {
            (row["name"], row["cwd"], row["commandSha256"])
            for row in plan["baselineChecks"]
        }
        if not baseline:
            return 75
    # A mirror without the selection seam cannot run as a scoped validator.
    tree = ast.parse(script_path.read_bytes(), filename=script)
    definitions = {
        node.name
        for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.ClassDef))
    }
    if (
        not {"main", "load_manifest", "run_check", "Check", "CheckResult"}
        <= definitions
    ):
        return 75 if comparing else 127

    mirror = ModuleType("_hammer_ci_mirror")
    mirror.__file__ = str(script_path)
    sys.modules[mirror.__name__] = mirror
    exec(compile(tree, script, "exec"), vars(mirror))
    if not {"name", "command", "cwd", "skip_reason"} <= set(
        getattr(mirror.Check, "__dataclass_fields__", {})
    ):
        return 75 if comparing else 127

    receipt_file = Path(receipt_path)
    receipt = {"schemaVersion": 1, "checks": []}
    with suppress(OSError, ValueError):
        receipt = json.loads(receipt_file.read_text(encoding="utf-8"))
    if plan.get("source"):
        receipt["coverage"] = plan["source"]
    original_load = mirror.load_manifest
    original_run = mirror.run_check
    checkout = Path.cwd()
    check_fields = [field.name for field in fields(mirror.Check) if field.init]
    # Selection uses dataclasses.replace when combining matching globs. Carry
    # the manifest's evidence through that copy without setting skip_reason.
    mapped_check = make_dataclass(
        "MappedCheck",
        [("ci_evidence", dict)],
        bases=(mirror.Check,),
        frozen=mirror.Check.__dataclass_params__.frozen,
        kw_only=True,
    )

    def persist():
        temporary = None
        try:
            with NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=receipt_file.parent, delete=False
            ) as stream:
                temporary = Path(stream.name)
                json.dump(receipt, stream)
            temporary.replace(receipt_file)
        except OSError:
            return False
        finally:
            if temporary:
                with suppress(OSError):
                    temporary.unlink(missing_ok=True)
        return True

    def load_manifest(path, *positional, **keywords):
        try:
            relative = Path(path).resolve().relative_to(checkout).as_posix()
            declaration = plan["manifests"].get(relative)
            if (
                not declaration
                or hashlib.sha256(Path(path).read_bytes()).hexdigest()
                != declaration["sha256"]
            ):
                declaration = None
        except (OSError, ValueError):
            declaration = None
        checks = [
            check
            for check in original_load(path, *positional, **keywords)
            if locally_scoped(check)
        ]
        # A changed working file cannot lend evidence to what the loader saw.
        try:
            if (
                not declaration
                or hashlib.sha256(Path(path).read_bytes()).hexdigest()
                != declaration["sha256"]
            ):
                return checks
        except OSError:
            return checks
        entries = {
            (entry["name"], entry["command"]): entry for entry in declaration["checks"]
        }
        return [
            mapped_check(
                **{name: getattr(check, name) for name in check_fields},
                ci_evidence={
                    **entries.get((check.name, check.command), {}),
                    "manifest": relative,
                    "manifestSha256": declaration["sha256"],
                },
            )
            for check in checks
        ]

    # Supported mirrors run checks sequentially and let CheckDeadline escape.
    # Their runner combines stderr into stdout (CompletedProcess.stderr is None).
    # A concurrent runner needs separate receipt context before it is supported.
    active = None
    command_socket_faults = []
    compared = set()

    def open_diagnostic(row, *, capture_failures=True):
        log = None
        diagnostic = {"limitBytes": LOG_LIMIT}
        try:
            log = NamedTemporaryFile(
                prefix=f"{receipt_file.name}.check-",
                suffix=".log",
                dir=receipt_file.parent,
                buffering=0,
                delete=False,
            )
            diagnostic["path"] = log.name
        except OSError:
            diagnostic["unavailable"] = True
        row.setdefault("diagnostics", []).append(diagnostic)
        persist()
        stored = 0
        tail = b""
        pending = b""
        tests = []

        def capture(chunk):
            nonlocal stored, tail, pending
            if capture_failures:
                tail = (tail + chunk)[-4096:]
                lines = (pending + chunk).split(b"\n")
                pending = lines.pop()[-4096:]
                previous_count = len(tests)
                for line in lines:
                    match = re.match(rb"\s*(?:not ok \d+\s*-\s*|FAILED\s+)(.+)", line)
                    if (
                        match
                        and line.lstrip().startswith(b"not ok ")
                        and re.search(rb"\s+#\s*(?:TODO|SKIP)\b", line, re.IGNORECASE)
                    ):
                        continue
                    if match and len(tests) < 20:
                        name = match[1][:240].decode("utf-8", errors="replace").strip()
                        if name not in tests:
                            tests.append(name)
                if len(tests) > previous_count:
                    row["failure"] = {
                        "tests": tests,
                        "outputTail": tail.decode("utf-8", errors="replace"),
                    }
                    persist()
            if log is None or diagnostic.get("unavailable"):
                return
            try:
                data = chunk[: LOG_LIMIT - stored]
                if log.write(data) != len(data):
                    raise OSError("short diagnostic write")
                stored += len(data)
                if len(chunk) > len(data) and not diagnostic.get("truncated"):
                    diagnostic["truncated"] = True
                    persist()
            except OSError:
                diagnostic["unavailable"] = True
                persist()

        def refresh_failure_tail():
            if tests:
                row["failure"]["outputTail"] = tail.decode("utf-8", errors="replace")
                persist()

        return log, diagnostic, capture, refresh_failure_tail

    def run_shell_command(command, *, cwd, env, timeout):
        if active is None:
            return run_attached(
                command, cwd=cwd, env=env, timeout=timeout, capture=lambda _: None
            )
        log, diagnostic, capture, refresh_failure_tail = open_diagnostic(active)

        def record_budget(budget):
            active.setdefault("cpuBudgets", []).append(budget)
            persist()

        try:
            result = run_attached(
                command,
                cwd=cwd,
                env=env,
                timeout=timeout,
                capture=capture,
                record_budget=record_budget,
            )
            command_socket_faults.append(
                0 < result.returncode < 124 and socket_only_output(result.stdout)
            )
            diagnostic["exitStatus"] = result.returncode
            persist()
            if result.returncode == 124:
                raise CheckDeadline
            return result
        except CheckDeadline:
            refresh_failure_tail()
            raise
        finally:
            if log is not None:
                with suppress(OSError):
                    log.close()

    def run_check(check, *positional, **keywords):
        nonlocal active
        name, cwd, command_hash = check_identity(check)
        if baseline is not None:
            identity = (name, cwd, command_hash)
            if identity not in baseline or identity in compared:
                raise BaselineSelectionUnavailable
            compared.add(identity)
        decision = getattr(check, "ci_evidence", {})
        row = {
            "name": name,
            "cwd": cwd,
            "commandSha256": command_hash,
            "status": "run",
            "reason": decision.get("reason", plan["reason"]),
        }
        receipt["checks"].append(row)
        jobs = decision.get("jobs")
        if jobs and not (decision.get("manifest") and decision.get("manifestSha256")):
            jobs = None
            row["reason"] = "ci-evidence-unavailable"
        result = None
        if jobs and not check.skip_reason:
            row.update(
                status="ci-covered",
                reason="exact-head-ci-success",
                jobs=jobs,
                manifest=decision["manifest"],
                manifestSha256=decision["manifestSha256"],
            )
            if persist():
                result = original_run(
                    replace(check, skip_reason="ci-covered"), *positional, **keywords
                )
                if result.status == "skipped" and result.reason == "ci-covered":
                    return result
            row.pop("jobs")
            row.pop("manifest")
            row.pop("manifestSha256")
            row.update(status="run", reason="ci-evidence-unavailable")
            result = None
        if result is None:
            persist()
            command_socket_faults.clear()
            active = row
            try:
                result = original_run(check, *positional, **keywords)
            except CheckDeadline:
                row.update(
                    status="failed",
                    result="inconclusive",
                    localReason="check-timeout",
                    exitStatus=124,
                )
                persist()
                raise
            finally:
                active = None
        output = getattr(result, "output", "") or ""
        inspection_reasons = output.splitlines() + (result.reason or "").split("; ")
        inspection_unavailable = (
            check.name in {"telegram-responder-guard", "Telegram responder guard"}
            and result.status in {"pass", "inconclusive"}
            and any(
                re.fullmatch(
                    r"telegram guard lane (python|node): ps unusable in this sandbox: no verdict",
                    reason,
                )
                for reason in inspection_reasons
            )
        )
        if inspection_unavailable:
            row.update(
                status="failed",
                result="inconclusive",
                localReason="process-inspection-unavailable",
            )
        elif result.status in {"fail", "inconclusive"}:
            row.update(status="failed", result=result.status)
            if result.status == "fail":
                failure = row.setdefault("failure", {"tests": []})
                if output:
                    failure["outputTail"] = output[-4096:]
                else:
                    failure.setdefault("outputTail", "")
            if result.status == "fail" and command_socket_faults == [True]:
                row["socketPathFault"] = True
        elif result.status == "skipped":
            row.update(status="not-run", result=result.status)
        else:
            row["result"] = result.status
        if result.reason and not inspection_unavailable:
            row["localReason"] = result.reason
        # Preserve inconclusive excerpts for diagnosis without marking the
        # check failed. Passing checks can quote failure-like output.
        if row.get("result") == "inconclusive" and "failure" in row:
            provisional = row.pop("failure")
            if output:
                provisional["outputTail"] = output[-4096:]
            row["provisionalFailure"] = provisional
        elif result.status != "fail":
            row.pop("failure", None)
        if (
            (result.status != "pass" or inspection_unavailable)
            and not row.get("diagnostics")
            and output
        ):
            log, _, capture, _ = open_diagnostic(
                row, capture_failures=result.status == "fail"
            )
            if log is not None:
                with suppress(OSError), log:
                    capture(output.encode("utf-8", errors="replace"))
        if row.get("result") != "fail" or row.get("socketPathFault"):
            row.pop("failure", None)
        logs = (
            row.pop("diagnostics", [])
            if result.status == "pass" and not inspection_unavailable
            else []
        )
        if persist():
            for log in logs:
                if "path" in log:
                    with suppress(OSError):
                        Path(log["path"]).unlink(missing_ok=True)
        elif logs:
            row["diagnostics"] = logs
        if inspection_unavailable:
            raise ProcessInspectionUnavailable
        return result

    receipt["perCheck"] = True
    persist()
    mirror.load_manifest = load_manifest
    mirror.run_check = run_check
    original_run_checks = getattr(mirror, "run_checks", None)

    def run_checks(checks, *positional, **keywords):
        selected = [
            check
            for check in checks
            if (baseline is None or check_identity(check) in baseline)
            and locally_scoped(check)
        ]
        # Rows seen before a timeout cannot stand in for checks never reached.
        receipt["selectedCheckCount"] = receipt.get("selectedCheckCount", 0) + len(
            selected
        )
        persist()
        return original_run_checks(selected, *positional, **keywords)

    if callable(original_run_checks):
        mirror.run_checks = run_checks
    elif comparing:
        return 75
    else:
        receipt["selectionSizeReason"] = "selection-size-unavailable"
        persist()
        print(
            "hammer CI mirror: selection-size-unavailable; local coverage is incomplete",
            file=sys.stderr,
            flush=True,
        )
    shell_runner = getattr(mirror, "run_shell_command", None)
    if callable(shell_runner) and compatible_shell_runner(shell_runner):
        mirror.run_shell_command = run_shell_command
    elif baseline is not None:
        return 75
    elif callable(shell_runner):
        print(
            "hammer CI mirror: unsupported shell runner signature; keeping original runner",
            file=sys.stderr,
            flush=True,
        )
    try:
        return mirror.main(args)
    except CheckDeadline:
        print(
            "hammer CI mirror: check deadline expired; requesting group cleanup",
            file=sys.stderr,
            flush=True,
        )
        return 124
    except ProcessInspectionUnavailable:
        print(
            "hammer CI mirror: process inspection unavailable; no local verdict",
            file=sys.stderr,
            flush=True,
        )
        return (
            42
            if not comparing
            and any(row.get("result") == "fail" for row in receipt["checks"])
            else 75
        )
    except BaselineSelectionUnavailable:
        return 75


if __name__ == "__main__":
    sys.exit(main())
