#!/usr/bin/env bash
# Downloads an Android system image, makes a phone with it and waits until it has started.
# usage: emulator.sh "system-images;android-36;google_apis;x86_64"
set -eu
IMAGE="$1"
SDK="${ANDROID_HOME:-/usr/local/lib/android/sdk}"
TOOLS="$SDK/cmdline-tools/latest/bin"
# (avdmanager and the emulator each look somewhere else unless both are told where)
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
(yes || true) | "$TOOLS/sdkmanager" --licenses > /dev/null 2>&1 || true
(yes || true) | "$TOOLS/sdkmanager" --install "$IMAGE" emulator platform-tools > /dev/null
echo no | "$TOOLS/avdmanager" create avd --force -n launch -k "$IMAGE" -d pixel_7 > /dev/null
nohup "$SDK/emulator/emulator" -avd launch -no-window -no-snapshot -gpu swiftshader_indirect -noaudio -no-boot-anim -no-metrics > emulator.log 2>&1 &
export PATH="$SDK/platform-tools:$PATH"
timeout 240 adb wait-for-device || { echo "The emulator did not come up:"; tail -40 emulator.log; exit 1; }
for i in $(seq 1 120); do
  [ "$(adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ] && break
  sleep 5
done
[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ] || { echo "The phone did not start"; tail -30 emulator.log; exit 1; }
adb shell input keyevent 82 || true
sleep 45 # the home screen and Google's apps settle
echo "PHONE: Android $(adb shell getprop ro.build.version.release | tr -d '\r') (API $(adb shell getprop ro.build.version.sdk | tr -d '\r')), page size $(adb shell getconf PAGE_SIZE | tr -d '\r'), $(adb shell getprop ro.product.cpu.abi | tr -d '\r')"
