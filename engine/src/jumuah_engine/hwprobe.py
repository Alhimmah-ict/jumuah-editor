"""Stdlib-only hardware probe. Picks the ML backend before any deps exist.

Runs standalone (`python hwprobe.py`) and prints JSON. Do not import
anything outside the standard library here.
"""
import json
import platform
import subprocess
import sys

MIN_CUDA12_DRIVER = 525


def _run_nvidia_smi():
    """Return stdout of nvidia-smi; raises OSError/CalledProcessError/TimeoutExpired."""
    kwargs = {}
    if sys.platform == "win32":
        # Avoid flashing a console window when spawned from the GUI app.
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    return subprocess.run(
        ["nvidia-smi", "--query-gpu=driver_version", "--format=csv,noheader"],
        capture_output=True, text=True, timeout=10, check=True, **kwargs,
    ).stdout


def _driver_major(nvidia_smi):
    try:
        out = nvidia_smi()
    except (OSError, subprocess.SubprocessError):
        return None, "nvidia-smi not available"
    lines = [ln.strip() for ln in (out or "").splitlines() if ln.strip()]
    if not lines:
        return None, "nvidia-smi reported no GPU"
    version = lines[0]
    try:
        return int(version.split(".")[0]), version
    except ValueError:
        return None, f"unparseable NVIDIA driver version {version!r}"


def probe(sysname=None, machine=None, nvidia_smi=None):
    sysname = sysname or platform.system()
    machine = (machine or platform.machine()).lower()
    nvidia_smi = nvidia_smi or _run_nvidia_smi

    def result(backend, os_, reason):
        return {"backend": backend, "os": os_, "reason": reason}

    if sysname == "Darwin":
        if machine == "arm64":
            return result("mlx", "darwin-arm64", "Apple Silicon")
        return result("cpu", "unsupported", f"Intel Mac ({machine}) is not supported")
    if sysname == "Windows" and machine in ("amd64", "x86_64"):
        os_ = "win32-x64"
    elif sysname == "Linux" and machine in ("x86_64", "amd64"):
        os_ = "linux-x64"
    else:
        return result("cpu", "unsupported", f"unsupported platform {sysname} {machine}")

    major, info = _driver_major(nvidia_smi)
    if major is None:
        return result("cpu", os_, info)
    if major >= MIN_CUDA12_DRIVER:
        return result("cuda12", os_, f"NVIDIA driver {info} supports CUDA 12")
    return result("cpu", os_, f"NVIDIA driver {info} is older than {MIN_CUDA12_DRIVER}")


if __name__ == "__main__":
    print(json.dumps(probe()))
