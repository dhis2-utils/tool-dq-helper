#!/usr/bin/env bash
# End-to-end suite entry point (reference-tool-conventions TESTING.md, contract 1).
# Changes and deletes data: run it only against a throwaway instance.
set -u

missing=""
for var in DHIS2_URL DHIS2_USER DHIS2_PASS APP_ZIP RESULTS_DIR; do
    [ -n "${!var:-}" ] || missing="$missing $var"
done
if [ -n "$missing" ]; then
    echo "Set these variables:$missing" >&2
    exit 2
fi
if [ ! -f "$APP_ZIP" ]; then
    echo "APP_ZIP not found: $APP_ZIP" >&2
    exit 2
fi
if [ ! -d "$RESULTS_DIR" ]; then
    echo "RESULTS_DIR does not exist: $RESULTS_DIR" >&2
    exit 2
fi

# Make both paths absolute: the suite runs from the e2e folder.
RESULTS_DIR=$(cd "$RESULTS_DIR" && pwd) || exit 2
APP_ZIP="$(cd "$(dirname "$APP_ZIP")" && pwd)/$(basename "$APP_ZIP")"
export RESULTS_DIR APP_ZIP

HERE=$(cd "$(dirname "$0")" && pwd)
cd "$HERE" || exit 2
python3 suite.py 2>&1 | tee "$RESULTS_DIR/suite.log"
exit "${PIPESTATUS[0]}"
