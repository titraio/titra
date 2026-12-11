"""Report whether the metadata consumed by apiDoc changed from a prior commit."""
import json
from pathlib import Path
import subprocess
import sys


def apidoc_metadata(package):
    return json.loads(package).get("apidoc")


before = subprocess.check_output(["git", "show", f"{sys.argv[1]}:package.json"])
after = Path("package.json").read_bytes()
print("true" if apidoc_metadata(before) != apidoc_metadata(after) else "false")
