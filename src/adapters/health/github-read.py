"""Bounded collector reads using the registered GitHub adapter's auth resolver.

No credential is printed or returned to Node. Adapter installation and broker
identity validation remain owned by agent_os_github_adapter.
"""

import argparse
import errno
import json
import os
import re
import signal
from pathlib import Path
import subprocess
import sys
import time


GH_RETRY_DELAYS_SECONDS = (0.1, 0.25)
GH_ATTEMPT_TIMEOUT_SECONDS = 5
TRANSIENT_GH_ERROR = re.compile(
    r"\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|"
    r"ENETUNREACH|EAI_AGAIN|EPIPE|EIO)\b|TLS handshake timeout|SSL|"
    r"timed?\s*out|timeout|connection (?:reset|refused)|network|early EOF|"
    r"RPC failed|remote end hung up|HTTP 5\d\d|Bad Gateway|"
    r"Service Unavailable|Gateway Timeout",
    re.IGNORECASE,
)
ADAPTER_DIAGNOSTIC_CODES = {
    "broker-unreachable",
    "github-app-token-unavailable",
    "github-app-owner-not-configured",
    "github-app-id-not-configured",
    "github-app-id-mismatch",
    "github-installation-owner-mismatch",
    "github-installation-id-mismatch",
}


class AdapterCredentialError(ValueError):
    """Only a known, token-free adapter code may leave the collector."""

    def __init__(self, payload):
        code = payload.get("code") if isinstance(payload, dict) else None
        self.diagnostic = (
            code
            if isinstance(code, str) and code in ADAPTER_DIAGNOSTIC_CODES
            else "adapter-token-refused"
        )
        super().__init__(self.diagnostic)


def run_metered(command, *, env, capture_output, text, timeout, check):
    del capture_output, check
    # The meter adds one child layer. Let it reap gh before terminating the
    # helper, including when the collector's outer deadline interrupts us.
    proc = subprocess.Popen(
        command,
        env=env,
        text=text,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=True,
    )
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
    except BaseException:
        proc.send_signal(signal.SIGTERM)
        try:
            proc.communicate(timeout=2)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
        raise
    return subprocess.CompletedProcess(command, proc.returncode, stdout, stderr)


def run_gh(
    command, child_env, kind, *, run, sleep, timeout_seconds=GH_ATTEMPT_TIMEOUT_SECONDS
):
    # Three 5s attempts plus 350ms backoff fit within Node's 20s outer
    # deadline. SIGTERM's TimeoutError must unwind, never restart a child.
    for attempt in range(len(GH_RETRY_DELAYS_SECONDS) + 1):
        try:
            proc = run(
                command,
                env=child_env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
        except subprocess.TimeoutExpired:
            transient = True
        except TimeoutError:
            raise
        except OSError as error:
            transient = error.errno in {
                errno.EAGAIN,
                errno.EIO,
                errno.EMFILE,
                errno.ENFILE,
            }
            if not transient:
                raise ValueError("github read failed") from None
        else:
            if proc.returncode == 0:
                return proc
            # gh checks returns 1 for failed checks, 8 for pending. Accept
            # these only with list data; a TLS failure can also exit with 1.
            if kind == "checks" and proc.returncode in {1, 8}:
                try:
                    if isinstance(json.loads(proc.stdout), list):
                        return proc
                except (ValueError, TypeError):
                    pass
            transient = bool(TRANSIENT_GH_ERROR.search(f"{proc.stderr}\n{proc.stdout}"))
        if not transient or attempt == len(GH_RETRY_DELAYS_SECONDS):
            raise ValueError("github read failed") from None
        sleep(GH_RETRY_DELAYS_SECONDS[attempt])


def read(args, *, run=run_metered, sleep=time.sleep):
    child_env = {
        key: value
        for key, value in os.environ.items()
        if key
        in {
            "PATH",
            "HOME",
            "USER",
            "LOGNAME",
            "TMPDIR",
            "GH_CONFIG_DIR",
            "GH_HOST",
            "GITHUB_HOST",
            "LANG",
            "LC_ALL",
            "HQ_PYTHON3",
            "HAM_NODE_BIN",
            "HAM_VALIDATION_NODE_BIN",
            "AGENT_OS_CONFIG_PATH",
            "OAUTH_BROKER_URL",
            "OAUTH_BROKER_URL_FALLBACK",
            "OAUTH_BROKER_SHARED_SECRET_FILE",
            "AGENT_OS_GITHUB_ADAPTER_BROKER_URL",
            "AGENT_OS_GITHUB_ADAPTER_BROKER_URL_FALLBACK",
            "AGENT_OS_GITHUB_ADAPTER_BROKER_SECRET_FILE",
            "AGENT_OS_GITHUB_ADAPTER_TOKEN_CACHE_DIR",
            "GHO_RATE_LIMIT_SHARED_STATE_PATH",
            "GHO_RATE_LIMIT_THROTTLE_FLOOR",
            "GHO_GITHUB_USAGE_LOG_DIR",
            "GHO_API_CALL_LOG_DISABLE",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "NO_PROXY",
            "http_proxy",
            "https_proxy",
            "no_proxy",
            "NODE_EXTRA_CA_CERTS",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
            "SSL_CERT_FILE_BUNDLE",
        }
    }
    child_env["AGENT_OS_GITHUB_ADAPTER_RETRY_MAX_ATTEMPTS"] = "1"
    credential = subprocess.run(
        [args.adapter_bin, "token", "--role", args.role, "--repo", args.repo],
        env=child_env,
        capture_output=True,
        text=True,
        check=False,
        timeout=args.attempt_timeout_seconds,
    )
    payload = json.loads(credential.stdout)
    if (
        credential.returncode != 0
        or not isinstance(payload, dict)
        or payload.get("ok") is not True
    ):
        raise AdapterCredentialError(payload)
    token = payload.get("access_token")
    if payload.get("ok") is not True or not isinstance(token, str) or not token:
        raise ValueError("adapter returned no token")
    child_env["GH_TOKEN"] = token
    command = [
        os.environ.get("HAM_NODE_BIN", "node"),
        str(Path(__file__).resolve().parents[3] / "bin" / "metered-gh.mjs"),
        "exec-collector-read",
        "pr",
    ]
    if args.kind == "list":
        command += [
            "list",
            "--state",
            "open",
            "--limit",
            "100",
            "--json",
            "number,url,title,headRefName,headRefOid,baseRefName,mergeable,isDraft,updatedAt,labels",
        ]
    elif args.kind == "state":
        command += [
            "view",
            args.number,
            "--json",
            "state,mergedAt,closedAt,headRefName,headRefOid",
        ]
    else:
        command += ["checks", args.number, "--json", "name,state,bucket"]
    command += ["--repo", args.repo]
    proc = run_gh(
        command,
        child_env,
        args.kind,
        run=run,
        sleep=sleep,
        timeout_seconds=getattr(
            args, "attempt_timeout_seconds", GH_ATTEMPT_TIMEOUT_SECONDS
        ),
    )
    data = json.loads(proc.stdout)
    if args.kind in {"list", "checks"} and not isinstance(data, list):
        raise ValueError("invalid list")
    if args.kind == "list" and len(data) >= 100:
        raise ValueError("incomplete list")
    if args.kind == "state" and not isinstance(data, dict):
        raise ValueError("invalid state")
    return data


def cancel_read(_signal, _frame):
    # Raising through subprocess.run kills/waits for the child, including when
    # Node's outer deadline interrupts a slow broker + gh combination.
    raise TimeoutError("collector deadline")


def main():
    signal.signal(signal.SIGTERM, cancel_read)
    parser = argparse.ArgumentParser()
    for name in ("adapter-bin", "repo", "role"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--kind", choices=("list", "state", "checks"), required=True)
    parser.add_argument("--number")
    parser.add_argument(
        "--attempt-timeout-seconds", type=float, default=GH_ATTEMPT_TIMEOUT_SECONDS
    )
    args = parser.parse_args()
    try:
        print(json.dumps(read(args)))
        return 0
    except AdapterCredentialError as error:
        print(f"github-adapter-read-inconclusive: {error.diagnostic}", file=sys.stderr)
        return 1
    except Exception:
        # Never emit exception text, subprocess stdout/stderr or broker metadata.
        print("github-adapter-read-inconclusive", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
