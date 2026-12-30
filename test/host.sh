#!/bin/bash
# Runs test/host.js inside a throwaway VS Code profile (macOS). Build first.
# The compiler is QB64PE, or ~/git/QB64pe/qb64pe_includes.
# To test a package, set EXTENSION to the "extension" folder of the unzipped .vsix.
cd "$(dirname "$0")/.." || exit 1
profile=$(mktemp -d)
mkdir -p "$profile/sample/.vscode"
cp sample/.vscode/launch.json "$profile/sample/.vscode"
printf '{ "qb64pe-debug.compilerPath": "%s" }' "${QB64PE:-$HOME/git/QB64pe/qb64pe_includes}" >"$profile/sample/.vscode/settings.json"
env -u ELECTRON_RUN_AS_NODE "${VSCODE:-/Applications/Visual Studio Code.app/Contents/MacOS/Code}" \
    --user-data-dir="$profile/data" --extensions-dir="$profile/extensions" \
    --disable-workspace-trust --skip-welcome --disable-updates \
    --extensionDevelopmentPath="${EXTENSION:-$PWD}" --extensionTestsPath="$PWD/test/host.js" "$profile/sample" >"$profile/log" 2>&1 &
pid=$!
for _ in $(seq 55); do kill -0 $pid 2>/dev/null || break; sleep 1; done
kill $pid 2>/dev/null && echo "Took too long"
wait $pid; status=$?
grep -A14 -E 'HOST TEST PASSED|^(Assertion)?Error' "$profile/log" | cut -c1-600
rm -rf "$profile"
exit $status
