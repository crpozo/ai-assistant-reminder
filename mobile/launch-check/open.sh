#!/usr/bin/env bash
# Installs an APK on the running emulator as a new install (no permission given yet), opens it and says whether
# it is still alive half a minute later.
# usage: open.sh <apk> <name>      (writes out/<name>-*.txt and out/<name>.png; exit 1 when the app closed)
set -u
APK="$1"; NAME="$2"; PKG=com.mindfultech.heyreminders
mkdir -p out
adb uninstall "$PKG" > /dev/null 2>&1 || true
adb install -r "$APK" || { echo "RESULT $NAME: could not be installed"; exit 1; }
adb logcat -c || true
adb shell am start -W -n "$PKG/.MainActivity" | tee "out/$NAME-start.txt"
sleep 30
PID="$(adb shell pidof "$PKG" | tr -d '\r' || true)"
adb exec-out screencap -p > "out/$NAME.png" || true
adb logcat -d -b crash > "out/$NAME-crash.txt" || true
adb logcat -d > "out/$NAME-logcat.txt" || true
adb shell dumpsys activity activities | grep -E "ResumedActivity" | head -3 | tee "out/$NAME-top.txt" || true
echo "===== crash buffer ($NAME)"
head -150 "out/$NAME-crash.txt"
echo "===== errors ($NAME)"
grep -E "AndroidRuntime|FATAL EXCEPTION|ReactNativeJS|UnsatisfiedLinkError|ClassNotFoundException: (com\.mindfultech|expo|com\.facebook|com\.swmansion)|NoSuchMethodError|NoSuchFieldError|libc    : Fatal|F DEBUG|$PKG.*(died|crash|kill)" "out/$NAME-logcat.txt" | head -80
if [ -n "$PID" ] && ! grep -q "$PKG" "out/$NAME-crash.txt"; then
  echo "RESULT $NAME: OPEN after 30 s (pid $PID)"
else
  echo "RESULT $NAME: CLOSED (pid '${PID}')"
  exit 1
fi
