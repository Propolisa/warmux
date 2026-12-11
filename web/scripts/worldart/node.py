"""Runs the package's browser helpers (*.mjs, Playwright)."""
import json, os, subprocess, tempfile
from .config import HERE, ROOT


def node(script, *args):
    return subprocess.run(['node', os.path.join(HERE, script), *args], check=True, capture_output=True,
                          text=True, cwd=ROOT).stdout


def node_json(script, payload):
    """Runs script with a JSON file of `payload` as its argument; returns its stdout."""
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
        json.dump(payload, f)
    try:
        return node(script, f.name)
    finally:
        os.remove(f.name)
