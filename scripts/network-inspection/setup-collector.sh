#!/bin/bash
set -euo pipefail
umask 077

case "${1:-}" in
  ""|--start) ;;
  *) echo "Usage: PYTHON=/path/to/python3.12 setup-collector.sh [--start]" >&2; exit 2 ;;
esac
src=$(cd "$(dirname "$0")" && pwd)
runtime="$HOME/.tapflow/inspection-runtime"
pki="$HOME/.tapflow/inspection-pki"
label=io.tapflow.network-inspection
domain="gui/$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
python=${PYTHON:-python3}
"$python" -c 'import os, sys; sys.exit(0 if sys.platform == "darwin" and sys.version_info >= (3,12) and os.getuid() else "Run as the Simulator user on macOS with Python 3.12+.")'
mkdir -p -m 700 "$runtime"
if [[ ! -x "$runtime/venv/bin/python" ]]; then "$python" -m venv "$runtime/venv"; fi
"$runtime/venv/bin/python" -m pip install --disable-pip-version-check 'mitmproxy==12.3.1'
"$runtime/venv/bin/python" -c 'from mitmproxy.tools.dump import DumpMaster'
install -m 600 "$src/collector.py" "$runtime/collector.py.new"
mv "$runtime/collector.py.new" "$runtime/collector.py"

if [[ "${1:-}" != --start ]]; then
  echo "Installed in $runtime"
  exit 0
fi
[[ -r "$pki/ca.pem" && -r "$pki/ca.key" ]] || { echo "Provision the agent CA before starting the collector." >&2; exit 1; }
mkdir -p "$HOME/Library/LaunchAgents"
"$python" - "$plist" "$runtime" "$label" <<'PY'
import os, plistlib, sys
from pathlib import Path
path, runtime, label = sys.argv[1:]
job = dict(Label=label, ProgramArguments=[runtime+'/venv/bin/python', runtime+'/collector.py'],
           RunAtLoad=True, KeepAlive=dict(SuccessfulExit=False), ThrottleInterval=15,
           StandardErrorPath=runtime+'/collector.stderr.log')
tmp = Path(path+'.new')
with tmp.open('wb') as f:
    plistlib.dump(job, f)
os.replace(tmp, path)
PY
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  # The job has a stable executable and arguments. Restart it against the new installed file.
  launchctl kickstart -k "$domain/$label"
else
  launchctl bootstrap "$domain" "$plist"
fi
echo "Installed launch agent $label. Inspect its state with launchctl print $domain/$label."
