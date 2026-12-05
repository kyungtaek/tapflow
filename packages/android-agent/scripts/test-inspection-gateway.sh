#!/usr/bin/env bash
# Exercises the Android socket table parser on any JDK, without an emulator or Android SDK.
set -euo pipefail
cd "$(dirname "$0")/.."
classes="$(mktemp -d)"
trap 'rm -rf "$classes"' EXIT
javac --release 8 -Xlint:all,-options -d "$classes" uidump/src/dev/tapflow/uidump/Inspection*.java uidump/tests/InspectionOwnerTest.java
java -cp "$classes" dev.tapflow.uidump.InspectionOwnerTest
