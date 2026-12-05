#!/bin/bash
# Build with SDK tools already present on a development machine. Output contains only the public QA root.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-"$HOME/Library/Android/sdk"}}
ca=${1:-"$HOME/.tapflow/inspection-pki/ca.pem"}
name=${2:-probe}
case "$name" in probe|control) ;; *) echo "Choose probe or control." >&2; exit 2;; esac
bt=$(ls -d "$sdk"/build-tools/[0-9]* 2>/dev/null | grep -E '/[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)
platform=$(ls -d "$sdk"/platforms/android-[0-9]* 2>/dev/null | grep -E '/android-[0-9]+$' | sort -V | tail -1)
jar="$platform/android.jar"
out=$(mktemp -d "${TMPDIR:-/tmp}/tapflow-android-probe.XXXXXXXX")
mkdir -p "$out/res/raw" "$out/res/xml" "$out/classes" "$out/dex"
openssl x509 -in "$ca" -out "$out/res/raw/qa_ca.pem"
cat >"$out/res/xml/network.xml" <<'XML'
<network-security-config>
    <domain-config>
        <domain>jsonplaceholder.typicode.com</domain>
        <trust-anchors><certificates src="system"/><certificates src="@raw/qa_ca"/></trust-anchors>
    </domain-config>
</network-security-config>
XML
cat >"$out/AndroidManifest.xml" <<XML
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.tapflow.inspection.$name">
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:label="Inspection $name" android:theme="@android:style/Theme.Material.Light.NoActionBar" android:networkSecurityConfig="@xml/network">
    <activity android:name="dev.tapflow.inspection.Probe" android:exported="true">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
    </activity>
  </application>
</manifest>
XML
"$bt/aapt2" compile --dir "$out/res" -o "$out/resources.zip"
"$bt/aapt2" link -o "$out/unsigned.apk" --manifest "$out/AndroidManifest.xml" -I "$jar" --min-sdk-version 24 --target-sdk-version 35 --version-code 1 --version-name 1 "$out/resources.zip"
javac --release 8 -Xlint:-options -cp "$jar" -d "$out/classes" "$src/Probe.java"
"$bt/d8" --min-api 24 --lib "$jar" --output "$out/dex" "$out/classes/dev/tapflow/inspection/Probe.class"
(cd "$out/dex" && zip -q -j "$out/unsigned.apk" classes.dex)
"$bt/zipalign" -f 4 "$out/unsigned.apk" "$out/aligned.apk"
key=${TAPFLOW_SAMPLE_KEYSTORE:-"$HOME/.android/debug.keystore"}
alias=androiddebugkey
if [[ ! -f "$key" ]]; then
  key="$out/sample.keystore"
  alias=sample
  keytool -genkeypair -keystore "$key" -storepass android -keypass android -alias sample -keyalg RSA -dname 'CN=Tapflow QA Sample' -validity 30 >/dev/null 2>&1
fi
"$bt/apksigner" sign --ks "$key" --ks-key-alias "$alias" --ks-pass pass:android --out "$out/$name.apk" "$out/aligned.apk"
if [[ "$key" == "$out/sample.keystore" ]]; then rm "$key"; fi
echo "$out/$name.apk"
