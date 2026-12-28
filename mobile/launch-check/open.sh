#!/usr/bin/env bash
# Installs an APK on the running emulator as a new install (no permission given yet), opens it and says whether
# it is still alive: after opening, after "Not now" (Pamina's screen) and after "Continue with Google".
# usage: open.sh <apk> <name>      (writes out/<name>-*; exit 1 when the app closed at any step)
set -u
APK="$1"; NAME="$2"; PKG=com.mindfultech.heyreminders
mkdir -p out
FAILED=0

# Where on the screen is the button with this text? ("x y", or nothing)
where() {
  # (a screen that keeps moving, like Pamina's sphere, cannot be read: then it says nothing rather than the screen before)
  rm -f out/ui.xml; adb shell rm -f /sdcard/ui.xml > /dev/null 2>&1
  adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1
  adb pull /sdcard/ui.xml out/ui.xml > /dev/null 2>&1
  # (a slow emulator says that its own home screen isn't responding, on top of the app: wait for it)
  if grep -q "isn't responding" out/ui.xml 2> /dev/null; then
    adb shell input keyevent 66 > /dev/null 2>&1; sleep 1
    adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null 2>&1; sleep 4
    adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1
    adb pull /sdcard/ui.xml out/ui.xml > /dev/null 2>&1
  fi
  [ -f out/ui.xml ] || return 0
  python3 - "$1" << 'PY'
import re, sys
xml = open('out/ui.xml', encoding='utf8', errors='replace').read()
m = re.search(r'(?:text|content-desc)="%s"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"' % re.escape(sys.argv[1]), xml)
if m:
    a = list(map(int, m.groups()))
    print((a[0] + a[2]) // 2, (a[1] + a[3]) // 2)
PY
}
texts() { [ -f out/ui.xml ] && python3 -c "import re;print(' | '.join(t for t in re.findall(r'text=\"([^\"]+)\"', open('out/ui.xml', encoding='utf8', errors='replace').read()))[:600])" || echo "(not readable: see the picture)"; }

# Is the app alive? Writes the screen, the crash log and what is on top.
check() {
  local step="$1"
  local pid; pid="$(adb shell pidof "$PKG" | tr -d '\r' || true)"
  adb exec-out screencap -p > "out/$NAME-$step.png" || true
  adb logcat -d -b crash > "out/$NAME-$step-crash.txt" || true
  adb logcat -d > "out/$NAME-$step-logcat.txt" || true
  local top; top="$(adb shell dumpsys activity activities | grep -E "topResumedActivity" | head -1 | tr -d '\r')"
  echo "top: $top"
  if [ -n "$pid" ] && ! grep -q "$PKG" "out/$NAME-$step-crash.txt"; then
    echo "RESULT $NAME · $step: ALIVE (pid $pid)"
  else
    echo "RESULT $NAME · $step: CLOSED (pid '${pid}')"
    echo "===== crash log"; head -120 "out/$NAME-$step-crash.txt"
    echo "===== errors"; grep -E "AndroidRuntime|FATAL EXCEPTION|ReactNativeJS|UnsatisfiedLinkError|NoSuchMethodError|libc    : Fatal|F DEBUG" "out/$NAME-$step-logcat.txt" | head -60
    FAILED=1
  fi
}

adb uninstall "$PKG" > /dev/null 2>&1 || true
adb install -r "$APK" || { echo "RESULT $NAME: could not be installed"; exit 1; }

echo "##### 1. open"
adb logcat -c || true
adb shell am start -W -n "$PKG/.MainActivity" | grep -E "Status|TotalTime"
sleep 25
check open

echo "##### 2. Not now (Pamina's screen)"
XY="$(where 'Not now')"; echo "Not now at: $XY · on screen: $(texts)"
if [ -n "$XY" ]; then
  adb shell input tap $XY
  sleep 15
  check not-now
  where nothing > /dev/null; echo "on screen: $(texts)"
else
  echo "RESULT $NAME · not-now: the button was not found"; FAILED=1
fi

echo "##### 3. Continue with Google (new install again)"
adb shell pm clear "$PKG" > /dev/null
adb logcat -c || true
adb shell am start -W -n "$PKG/.MainActivity" | grep -E "Status|TotalTime"
sleep 20
XY="$(where 'Continue with Google')"; echo "Continue with Google at: $XY"
if [ -n "$XY" ]; then
  adb shell input tap $XY
  sleep 20
  check google
  where nothing > /dev/null; echo "on screen: $(texts)"
  grep -E "ReactNativeJS|ActivityTaskManager: START.*(VIEW|customtabs|chrome)|WebBrowser|CustomTabs" "out/$NAME-google-logcat.txt" | tail -15 | cut -c1-260
  echo "##### 4. back from Google's page"
  adb shell input keyevent 4; sleep 2; adb shell input keyevent 4; sleep 2
  adb shell am start -n "$PKG/.MainActivity" > /dev/null; sleep 8
  check back
  where nothing > /dev/null; echo "on screen: $(texts)"
else
  echo "RESULT $NAME · google: the button was not found"; FAILED=1
fi
exit $FAILED
