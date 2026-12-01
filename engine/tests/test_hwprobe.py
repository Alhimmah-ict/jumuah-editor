import ast
import subprocess
import sys
from pathlib import Path

from jumuah_engine import hwprobe
from jumuah_engine.hwprobe import probe


def smi(out=None, exc=None):
    def run():
        if exc:
            raise exc
        return out
    return run


def test_apple_silicon_is_mlx():
    r = probe("Darwin", "arm64", smi(exc=FileNotFoundError()))
    assert (r["backend"], r["os"]) == ("mlx", "darwin-arm64")


def test_nvidia_550_is_cuda12():
    r = probe("Windows", "AMD64", smi("550.54.14\n"))
    assert (r["backend"], r["os"]) == ("cuda12", "win32-x64")
    assert probe("Linux", "x86_64", smi("525.60\n"))["os"] == "linux-x64"


def test_nvidia_470_is_cpu():
    r = probe("Linux", "x86_64", smi("470.82.01\n"))
    assert r["backend"] == "cpu" and r["os"] == "linux-x64" and "470" in r["reason"]


def test_no_nvidia_is_cpu():
    for exc in (
        FileNotFoundError(),
        subprocess.TimeoutExpired("nvidia-smi", 10),
        subprocess.CalledProcessError(9, "nvidia-smi"),
    ):
        assert probe("Linux", "x86_64", smi(exc=exc))["backend"] == "cpu"
    assert probe("Windows", "AMD64", smi(""))["backend"] == "cpu"
    assert probe("Windows", "AMD64", smi("garbage"))["backend"] == "cpu"


def test_multi_gpu_uses_first_line():
    assert probe("Linux", "x86_64", smi("550.1\n470.1\n"))["backend"] == "cuda12"


def test_intel_mac_unsupported():
    r = probe("Darwin", "x86_64", smi(exc=FileNotFoundError()))
    assert (r["backend"], r["os"]) == ("cpu", "unsupported")
    assert r["reason"]


def test_other_arch_unsupported():
    for s, m in (("Windows", "ARM64"), ("Linux", "aarch64")):
        r = probe(s, m, smi("550.1"))
        assert (r["backend"], r["os"]) == ("cpu", "unsupported") and r["reason"]


def test_module_imports_only_stdlib():
    tree = ast.parse(Path(hwprobe.__file__).read_text(encoding="utf-8"))
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            mods = [a.name for a in n.names]
        elif isinstance(n, ast.ImportFrom):
            assert n.level == 0
            mods = [n.module]
        else:
            continue
        for m in mods:
            assert m.split(".")[0] in sys.stdlib_module_names, m


def test_runs_standalone_prints_json():
    import json
    out = subprocess.run([sys.executable, hwprobe.__file__], capture_output=True, text=True, check=True).stdout
    assert json.loads(out)["backend"] in ("mlx", "cuda12", "cpu")
