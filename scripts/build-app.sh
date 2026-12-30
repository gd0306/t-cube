#!/bin/bash
set -euo pipefail

TCUBE_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TCUBE_CONFIGURATION=release
TCUBE_CHANNEL=community
TCUBE_CUSTOM_BIN=""
TCUBE_BIN_NAME="TCube"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --debug)
            TCUBE_CONFIGURATION=debug
            shift
            ;;
        --channel)
            [[ $# -ge 2 ]] || { echo 'Missing value for --channel (community|official)' >&2; exit 2; }
            TCUBE_CHANNEL="$2"
            shift 2
            ;;
        --bin-path)
            [[ $# -ge 2 ]] || { echo 'Missing value for --bin-path' >&2; exit 2; }
            TCUBE_CUSTOM_BIN="$2"
            shift 2
            ;;
        --bin-name)
            [[ $# -ge 2 ]] || { echo 'Missing value for --bin-name' >&2; exit 2; }
            TCUBE_BIN_NAME="$2"
            shift 2
            ;;
        *)
            echo 'Usage: bash scripts/build-app.sh [--debug] [--channel community|official] [--bin-path PATH] [--bin-name NAME]' >&2
            exit 2
            ;;
    esac
done

case "$TCUBE_CHANNEL" in
    community)
        TCUBE_APP_NAME="T-Cube Community"
        TCUBE_BUNDLE_ID="local.tcube.launcher.community"
        ;;
    official)
        echo 'Official packaging requires the privately assembled build script.' >&2
        exit 1
        ;;
    *)
        echo "Unsupported --channel: $TCUBE_CHANNEL (expected community or official)" >&2
        exit 2
        ;;
esac

if [[ -n "$TCUBE_CUSTOM_BIN" ]]; then
    TCUBE_BIN="$TCUBE_CUSTOM_BIN"
else
    swift build --package-path "$TCUBE_ROOT" \
        --scratch-path "$TCUBE_ROOT/.build/app" \
        --configuration "$TCUBE_CONFIGURATION" --product TCube
    TCUBE_BIN="$(swift build --package-path "$TCUBE_ROOT" \
        --scratch-path "$TCUBE_ROOT/.build/app" \
        --configuration "$TCUBE_CONFIGURATION" --show-bin-path)"
fi

TCUBE_BIN_FILE="$TCUBE_BIN/$TCUBE_BIN_NAME"
if [[ ! -x "$TCUBE_BIN_FILE" ]]; then
    echo "Executable not found: $TCUBE_BIN_FILE" >&2
    exit 1
fi

# Gate: verify compiled binary channel signature matches requested --channel before bundling.
EXPECTED_SIG="TCUBE_BUILD_SIGNATURE:channel=$TCUBE_CHANNEL;platform=macos;"
if ! strings "$TCUBE_BIN_FILE" | grep -F "$EXPECTED_SIG" >/dev/null; then
    echo "Binary channel signature check failed: $TCUBE_BIN_FILE does not match --channel $TCUBE_CHANNEL." >&2
    exit 1
fi
if ! "$TCUBE_BIN_FILE" --verify-build-channel "$TCUBE_CHANNEL" >/dev/null; then
    echo "Binary runtime channel verification failed for --channel $TCUBE_CHANNEL." >&2
    exit 1
fi

mkdir -p "$TCUBE_ROOT/.build/app-bundles" "$TCUBE_ROOT/build/$TCUBE_CHANNEL"
TCUBE_STAGE="$(mktemp -d "$TCUBE_ROOT/.build/app-bundles/T-Cube.XXXXXX")"
TCUBE_APP="$TCUBE_STAGE/$TCUBE_APP_NAME.app"
mkdir -p "$TCUBE_APP/Contents/MacOS" "$TCUBE_APP/Contents/Resources" "$TCUBE_APP/Contents/Frameworks"
cp "$TCUBE_BIN_FILE" "$TCUBE_APP/Contents/MacOS/TCube"
cp "$TCUBE_ROOT/Resources/Info.plist" "$TCUBE_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $TCUBE_BUNDLE_ID" "$TCUBE_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName $TCUBE_APP_NAME" "$TCUBE_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $TCUBE_APP_NAME" "$TCUBE_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Delete :TCubeDistributionChannel" "$TCUBE_APP/Contents/Info.plist" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :TCubeDistributionChannel string $TCUBE_CHANNEL" "$TCUBE_APP/Contents/Info.plist"
if [[ "$TCUBE_CHANNEL" == "community" ]]; then
    /usr/libexec/PlistBuddy -c "Set :SUFeedURL ''" "$TCUBE_APP/Contents/Info.plist"
    /usr/libexec/PlistBuddy -c "Set :SUPublicEDKey ''" "$TCUBE_APP/Contents/Info.plist"
fi
cp "$TCUBE_ROOT/Resources/ThirdPartyNotices.txt" "$TCUBE_APP/Contents/Resources/ThirdPartyNotices.txt"

# SwiftPM links binary frameworks but this script creates the application bundle.
# Preserve Sparkle's version symlinks, helpers, permissions, and resources.
TCUBE_SPARKLE="$TCUBE_BIN/Sparkle.framework"
if [[ ! -d "$TCUBE_SPARKLE" ]]; then
    TCUBE_SPARKLE="$(find "$TCUBE_ROOT/.build/app/artifacts" -type d -name Sparkle.framework -print -quit)"
fi
if [[ -z "$TCUBE_SPARKLE" || ! -d "$TCUBE_SPARKLE" ]]; then
    echo 'Missing Sparkle.framework in SwiftPM build artifacts.' >&2
    exit 1
fi
ditto "$TCUBE_SPARKLE" "$TCUBE_APP/Contents/Frameworks/Sparkle.framework"

TCUBE_ICONSET="$TCUBE_ROOT/.build/AppIcon.iconset"
mkdir -p "$TCUBE_ICONSET"
swift "$TCUBE_ROOT/scripts/make-icon.swift" "$TCUBE_ICONSET"
iconutil --convert icns "$TCUBE_ICONSET" --output "$TCUBE_APP/Contents/Resources/AppIcon.icns"
TCUBE_SIGN_IDENTITY="${TCUBE_SIGN_IDENTITY:--}"
TCUBE_SIGN_OPTIONS=(--timestamp=none)
if [[ "$TCUBE_SIGN_IDENTITY" != '-' ]]; then
    TCUBE_SIGN_OPTIONS=(--options runtime --timestamp)
fi
TCUBE_FRAMEWORK="$TCUBE_APP/Contents/Frameworks/Sparkle.framework"
# Sign inside out as required by Sparkle's manual distribution instructions.
# Do not use --deep for signing; helpers have their own entitlement requirements.
codesign --force --sign "$TCUBE_SIGN_IDENTITY" "${TCUBE_SIGN_OPTIONS[@]}" "$TCUBE_FRAMEWORK/Versions/B/XPCServices/Installer.xpc"
codesign --force --sign "$TCUBE_SIGN_IDENTITY" "${TCUBE_SIGN_OPTIONS[@]}" --preserve-metadata=entitlements "$TCUBE_FRAMEWORK/Versions/B/XPCServices/Downloader.xpc"
codesign --force --sign "$TCUBE_SIGN_IDENTITY" "${TCUBE_SIGN_OPTIONS[@]}" "$TCUBE_FRAMEWORK/Versions/B/Autoupdate"
codesign --force --sign "$TCUBE_SIGN_IDENTITY" "${TCUBE_SIGN_OPTIONS[@]}" "$TCUBE_FRAMEWORK/Versions/B/Updater.app"
codesign --force --sign "$TCUBE_SIGN_IDENTITY" "${TCUBE_SIGN_OPTIONS[@]}" "$TCUBE_FRAMEWORK"
codesign --force --sign "$TCUBE_SIGN_IDENTITY" "${TCUBE_SIGN_OPTIONS[@]}" "$TCUBE_APP"
codesign --verify --deep --strict "$TCUBE_APP"
# Keep the previous generated bundle for inspection; no user installation is touched.
TCUBE_OUT_APP="$TCUBE_ROOT/build/$TCUBE_CHANNEL/$TCUBE_APP_NAME.app"
if [[ -e "$TCUBE_OUT_APP" ]]; then
    mv "$TCUBE_OUT_APP" "$TCUBE_STAGE/Previous-$TCUBE_APP_NAME.app"
fi
mv "$TCUBE_APP" "$TCUBE_OUT_APP"
TCUBE_APP="$TCUBE_OUT_APP"
printf '\nBuilt (%s): %s\n' "$TCUBE_CHANNEL" "$TCUBE_APP"
