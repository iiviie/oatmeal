#!/usr/bin/env bash
set -euo pipefail

# Builds Oatmeal-<version>-<arch>.dmg and its .sha256 for other people's Macs.
#
#   OATMEAL_OUT_DIR         where to put the output (default: release/)
#   OATMEAL_SIGN_IDENTITY   Developer ID Application certificate (name or SHA-1), or "-" for ad-hoc.
#                           Default: the first Developer ID Application certificate found, else ad-hoc.
#
# Notarization needs a Developer ID certificate and one of:
#   OATMEAL_NOTARY_PROFILE  profile saved with `xcrun notarytool store-credentials`
#   OATMEAL_NOTARY_KEY, OATMEAL_NOTARY_KEY_ID, OATMEAL_NOTARY_ISSUER
#                           App Store Connect API key (.p8 path, key id, issuer id)

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${OATMEAL_OUT_DIR:-$ROOT_DIR/release}"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
APP="$OUT_DIR/Oatmeal.app"
VERSION="$(node -p 'require(process.argv[1]).version' "$ROOT_DIR/package.json")"

find_developer_id() {
  security find-identity -v -p codesigning 2>/dev/null | grep "Developer ID Application:" || true
}

IDENTITY="${OATMEAL_SIGN_IDENTITY:-}"
if [ -z "$IDENTITY" ]; then
  IDENTITY="$(find_developer_id | awk 'NR == 1 {print $2}')"
elif [ "$IDENTITY" != "-" ] && ! find_developer_id | grep -qF -- "$IDENTITY"; then
  echo "Error: OATMEAL_SIGN_IDENTITY is not an available Developer ID Application certificate." >&2
  echo "Apple Development certificates do not work on other people's Macs. Use \"-\" for an ad-hoc build." >&2
  exit 1
fi
IDENTITY="${IDENTITY:--}"

NOTARY_ARGS=()
if [ -n "${OATMEAL_NOTARY_PROFILE:-}" ]; then
  NOTARY_ARGS=(--keychain-profile "$OATMEAL_NOTARY_PROFILE")
elif [ -n "${OATMEAL_NOTARY_KEY:-}" ]; then
  : "${OATMEAL_NOTARY_KEY_ID:?is required with OATMEAL_NOTARY_KEY}"
  : "${OATMEAL_NOTARY_ISSUER:?is required with OATMEAL_NOTARY_KEY}"
  NOTARY_ARGS=(--key "$OATMEAL_NOTARY_KEY" --key-id "$OATMEAL_NOTARY_KEY_ID" --issuer "$OATMEAL_NOTARY_ISSUER")
fi
if [ "${#NOTARY_ARGS[@]}" -gt 0 ] && [ "$IDENTITY" = "-" ]; then
  echo "Error: notarization needs a Developer ID Application certificate, and none was found." >&2
  exit 1
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/oatmeal-dmg.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

notarize() {
  local result="$WORK/notary.txt"
  echo "==> Notarizing $(basename "$1") (this can take a few minutes)..."
  # notarytool can exit 0 for a rejected upload, so read the status too.
  if ! xcrun notarytool submit "$1" "${NOTARY_ARGS[@]}" --wait 2>&1 | tee "$result" \
    || ! grep -q "status: Accepted" "$result"; then
    echo "Error: Apple did not accept the upload. Run 'xcrun notarytool log <id>' for the reasons." >&2
    exit 1
  fi
}

OATMEAL_OUT_DIR="$OUT_DIR" OATMEAL_SIGN_IDENTITY="$IDENTITY" bash "$ROOT_DIR/scripts/package-mac.sh"

ARCH="$(lipo -archs "$APP/Contents/MacOS/Oatmeal" | tr ' ' '-')"
DMG="$OUT_DIR/Oatmeal-${VERSION}-${ARCH}.dmg"

if [ "${#NOTARY_ARGS[@]}" -gt 0 ]; then
  # The app gets its own ticket so it opens offline after it leaves the DMG.
  ditto -c -k --keepParent "$APP" "$WORK/Oatmeal.zip"
  notarize "$WORK/Oatmeal.zip"
  xcrun stapler staple "$APP"
fi

echo "==> Building $(basename "$DMG")..."
STAGE="$WORK/stage"
mkdir -p "$STAGE"
ditto "$APP" "$STAGE/Oatmeal.app"
ln -s /Applications "$STAGE/Applications"
if [ "${#NOTARY_ARGS[@]}" -eq 0 ]; then
  cat > "$STAGE/If macOS blocks Oatmeal.txt" <<'TXT'
This build of Oatmeal has not been checked by Apple, so macOS blocks it the first time.

1. Drag Oatmeal to Applications and open it from there.
2. macOS says it could not verify Oatmeal. Click Done (not Move to Trash).
3. Open System Settings > Privacy & Security and scroll down to Security.
4. Next to the message about Oatmeal, click Open Anyway and confirm.

You only do this once for each version you download.
TXT
fi

rm -f "$DMG" "$DMG.sha256"
for attempt in 1 2 3; do
  # hdiutil sometimes reports "Resource busy" while Spotlight looks at the new volume.
  if hdiutil create -volname "Oatmeal" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov -quiet "$DMG"; then
    break
  fi
  if [ "$attempt" = 3 ]; then
    echo "Error: could not create the disk image." >&2
    exit 1
  fi
  sleep 3
done

if [ "$IDENTITY" != "-" ]; then
  codesign --force --timestamp --sign "$IDENTITY" "$DMG"
fi
if [ "${#NOTARY_ARGS[@]}" -gt 0 ]; then
  notarize "$DMG"
  xcrun stapler staple "$DMG"
fi

hdiutil verify -quiet "$DMG"
(cd "$OUT_DIR" && shasum -a 256 "$(basename "$DMG")" > "$(basename "$DMG").sha256")

echo "✓ $DMG"
echo "✓ $DMG.sha256"
if [ "${#NOTARY_ARGS[@]}" -gt 0 ]; then
  echo "Signed and notarized: it opens normally on other Macs."
else
  echo "NOT notarized: macOS will block it on first open until the person clicks"
  echo "System Settings > Privacy & Security > Open Anyway. The DMG includes these steps."
  if [ "$IDENTITY" = "-" ]; then
    echo "Ad-hoc signed: people must also allow the macOS permissions again after each update."
  fi
fi
