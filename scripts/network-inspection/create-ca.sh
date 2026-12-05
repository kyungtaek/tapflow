#!/bin/bash
set -euo pipefail
umask 077
# Each installation owns its signing key. Refuse to replace a CA clients already trust.
state="${HOME}/.tapflow/inspection-pki"
mkdir -p "${HOME}/.tapflow"
mkdir -m 700 "$state" || { echo "CA directory already exists. Inspect it before rotating the CA." >&2; exit 1; }
tmp=$(mktemp -d "$state/.new.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/ca.cnf" <<'CONFIG'
[req]
prompt=no
distinguished_name=name
x509_extensions=ca
[name]
CN=tapflow QA Network Inspection Root
[ca]
basicConstraints=critical,CA:TRUE,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
CONFIG
/usr/bin/openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 365 \
  -config "$tmp/ca.cnf" -keyout "$tmp/ca.key" -out "$tmp/ca.pem"
mv "$tmp/ca.key" "$state/ca.key"
mv "$tmp/ca.pem" "$state/ca.pem"
/usr/bin/openssl x509 -in "$state/ca.pem" -noout -fingerprint -sha256
