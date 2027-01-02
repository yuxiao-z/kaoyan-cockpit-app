#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 6 ]; then
  echo "Usage: bash android/build-apk.sh <siteDir> <outApkPath> <versionCode> <versionName> <keyPk8Path> <certPemPath>" >&2
  exit 1
fi

SITE_DIR="$(cd "$1" && pwd)"
OUT_APK="$2"
VERSION_CODE="$3"
VERSION_NAME="$4"
KEY_PK8="$5"
CERT_PEM="$6"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID_SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$ANDROID_SDK" ] || [ ! -d "$ANDROID_SDK" ]; then
  echo "ANDROID_HOME is not set or does not exist" >&2
  exit 1
fi

BUILD_TOOLS_DIR="$(find "$ANDROID_SDK/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
PLATFORM_DIR="$(find "$ANDROID_SDK/platforms" -mindepth 1 -maxdepth 1 -type d -name 'android-*' | sort -V | tail -n 1)"
ANDROID_JAR="$PLATFORM_DIR/android.jar"

if [ ! -f "$ANDROID_JAR" ] || [ ! -x "$BUILD_TOOLS_DIR/aapt2" ]; then
  echo "Missing Android SDK tools in $BUILD_TOOLS_DIR or $PLATFORM_DIR" >&2
  exit 1
fi

echo "Using build-tools: $BUILD_TOOLS_DIR"
echo "Using platform:    $PLATFORM_DIR"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/res/mipmap-xxhdpi" "$WORK/gen" "$WORK/classes" "$WORK/dex" "$WORK/assets"

if [ -f "$SITE_DIR/icon-192.png" ]; then
  cp "$SITE_DIR/icon-192.png" "$WORK/res/mipmap-xxhdpi/ic_launcher.png"
else
  echo "Missing $SITE_DIR/icon-192.png" >&2
  exit 1
fi

sed -e "s/__VERSION_CODE__/${VERSION_CODE}/g" \
    -e "s/__VERSION_NAME__/${VERSION_NAME}/g" \
    "$SCRIPT_DIR/AndroidManifest.xml" > "$WORK/AndroidManifest.xml"

"$BUILD_TOOLS_DIR/aapt2" compile --dir "$WORK/res" -o "$WORK/res.zip"
"$BUILD_TOOLS_DIR/aapt2" link \
  -I "$ANDROID_JAR" \
  --manifest "$WORK/AndroidManifest.xml" \
  -o "$WORK/unaligned.apk" \
  "$WORK/res.zip" \
  --java "$WORK/gen" \
  --auto-add-overlay

find "$SCRIPT_DIR/src" "$WORK/gen" -name '*.java' > "$WORK/sources.list"
javac -source 11 -target 11 -cp "$ANDROID_JAR" -d "$WORK/classes" @"$WORK/sources.list"

CLASS_FILES="$(find "$WORK/classes" -name '*.class')"
"$BUILD_TOOLS_DIR/d8" --lib "$ANDROID_JAR" --min-api 24 --output "$WORK/dex" $CLASS_FILES
cp "$WORK/dex/classes.dex" "$WORK/classes.dex"

cp -r "$SITE_DIR/." "$WORK/assets/"
rm -f "$WORK/assets/.nojekyll" "$WORK/assets/28kaoyan-cockpit.apk" "$WORK/assets/docs/05_shiep_2027_catalog.pdf"
rmdir "$WORK/assets/docs" 2>/dev/null || true

(
  cd "$WORK"
  zip -r -q "$WORK/unaligned.apk" classes.dex assets
)

"$BUILD_TOOLS_DIR/zipalign" -f -p 4 "$WORK/unaligned.apk" "$WORK/aligned.apk"

mkdir -p "$(dirname "$OUT_APK")"
"$BUILD_TOOLS_DIR/apksigner" sign \
  --key "$KEY_PK8" \
  --cert "$CERT_PEM" \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "$OUT_APK" \
  "$WORK/aligned.apk"

"$BUILD_TOOLS_DIR/apksigner" verify --verbose --print-certs "$OUT_APK"
ls -lh "$OUT_APK"
