"""Exec a controller-owned validator with Agent OS validation admission."""

import json
import os
import sys
from pathlib import Path


def exec_admitted(command):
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
    with _validation_slot(state, count) as (fd, admission, seconds):
        slot = {"admission": admission, "waitSeconds": round(seconds, 3)}
        if fd is not None:
            # FD 4 belongs to the controller. Keep the flock's open file
            # description across exec and pass it to the suite subprocesses.
            if fd != 9:
                os.dup2(fd, 9, inheritable=True)
            else:
                os.set_inheritable(9, True)
            os.environ["HAM_VALIDATION_SLOT_FD"] = "9"
        run(command, slot)


def run(command, slot):
    os.environ["HAM_VALIDATION_SLOT"] = json.dumps(slot)
    os.execvp(command[0], command)


if __name__ == "__main__":
    paths, *command = sys.argv[1:]
    os.environ.pop("HAM_VALIDATION_SLOT_FD", None)
    sys.path[:0] = paths.split(os.pathsep)
    try:
        exec_admitted(command)
    except ImportError:
        run(command, {"admission": "runtime-unavailable", "waitSeconds": 0})
