"""Exec a controller-owned validator with Agent OS validation admission."""

import json
import os
import sys
from contextlib import ExitStack
from pathlib import Path


def admission_environment(stack, env):
    from agent_os_config import AgentOSConfigError
    from agent_os_config.roots import legacy_hq_root
    from cwp_dispatch.dispatch_core_import import worker_pool_value_runtime
    from cwp_dispatch.worker_validation import _validation_slot

    root = legacy_hq_root()
    state = Path(root) / "state" if root else None
    default = max(2, (os.cpu_count() or 1) // 6)
    try:
        count = (
            worker_pool_value_runtime("validation.max_concurrent_runs", default=default)
            if state
            else 0
        )
    except (AgentOSConfigError, OSError):
        count = default
    fd, admission, seconds = stack.enter_context(_validation_slot(state, count))
    admitted_env = env.copy()
    admitted_env["HAM_VALIDATION_SLOT"] = json.dumps(
        {
            "admission": admission,
            "waitSeconds": round(seconds, 3),
            "slotCount": count,
        }
    )
    if fd is not None:
        lock = os.fstat(fd)
        admitted_env["HAM_VALIDATION_SLOT_FD"] = "9"
        admitted_env["HAM_VALIDATION_SLOT_ID"] = f"{lock.st_dev}:{lock.st_ino}"
        # FD 4 belongs to the controller. Keep the flock's open file
        # description across exec and pass it to the suite subprocesses.
        if fd != 9:
            os.dup2(fd, 9, inheritable=True)
        else:
            os.set_inheritable(9, True)
    return admitted_env


if __name__ == "__main__":
    paths, *command = sys.argv[1:]
    env = os.environ.copy()
    env.pop("HAM_VALIDATION_SLOT_FD", None)
    env.pop("HAM_VALIDATION_SLOT_ID", None)
    sys.path[:0] = [path for path in paths.split(os.pathsep) if path]
    with ExitStack() as stack:
        try:
            admitted_env = admission_environment(stack, env)
        except Exception as exc:
            print(
                f"hammer validation slot unavailable: {exc}",
                file=sys.stderr,
                flush=True,
            )
        else:
            os.execvpe(command[0], command, admitted_env)
    env["HAM_VALIDATION_SLOT"] = json.dumps(
        {"admission": "runtime-unavailable", "waitSeconds": 0}
    )
    os.execvpe(command[0], command, env)
