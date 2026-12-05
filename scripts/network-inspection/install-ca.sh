#!/bin/bash
set -euo pipefail
if [[ $# != 3 || ! "$1" =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$ ]]; then
  echo "Usage: install-ca.sh <booted-simulator-udid> <public-ca.pem> <SHA-256-hex>" >&2
  exit 2
fi
expected=$(echo "$3" | tr -d ':' | tr '[:lower:]' '[:upper:]')
[[ "$expected" =~ ^[A-F0-9]{64}$ ]] || { echo "Invalid SHA-256 digest" >&2; exit 2; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Canonicalize a single public certificate before passing anything to the trust store.
/usr/bin/openssl x509 -in "$2" -out "$tmp/ca.pem"
actual=$(/usr/bin/openssl x509 -in "$tmp/ca.pem" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':')
[[ "$expected" == "$actual" ]] || { echo "Certificate fingerprint mismatch" >&2; exit 1; }
/usr/bin/openssl x509 -in "$tmp/ca.pem" -noout -text | grep -q 'CA:TRUE'
/usr/bin/openssl verify -CAfile "$tmp/ca.pem" "$tmp/ca.pem"
xcrun simctl keychain "$1" add-root-cert "$tmp/ca.pem"
