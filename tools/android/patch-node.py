"""Patches a Node source tree for the Android build (run from the tree's root). Safe to rerun."""
import re


def trap_handler():
    """V8's WebAssembly trap handler goes off. It's off on Android anyway, but the build also
    compiles V8 for the build computer (mksnapshot runs there) using Android's source list, which
    leaves the handler's sources out, so that copy mustn't expect the handler either. This is what
    Node's own android-patches/trap-handler.h.patch does; that patch no longer applies to this V8."""
    p = "deps/v8/src/trap-handler/trap-handler.h"
    s = open(p).read()
    mark = "// Moodix: off for the Android build (host and target)"
    if mark in s:
        return
    start = s.index("// X64 on Linux, Windows, MacOS, FreeBSD.")
    end_text = "#else\n#define V8_TRAP_HANDLER_SUPPORTED false\n#endif\n"
    end = s.index(end_text, start) + len(end_text)
    open(p, "w").write(s[:start] + "#define V8_TRAP_HANDLER_SUPPORTED false  " + mark + "\n" + s[end:])
    print("patched", p)


def zlib_cpu_features():
    """zlib (Node's and V8's copies) asks Android's cpufeatures library which ARM extensions the
    CPU has; that library isn't part of this build. On 64-bit ARM, getauxval (Android 4.3+)
    answers the same question, exactly as zlib already does on Linux."""
    for z in ("deps/zlib/cpu_features.c", "deps/v8/third_party/zlib/cpu_features.c"):
        try:
            s = open(z).read()
        except FileNotFoundError:
            continue
        if "Moodix: getauxval on Android" in s:
            continue
        s = s.replace("#if defined(ARMV8_OS_ANDROID)\n#include <cpu-features.h>\n#elif defined(ARMV8_OS_LINUX)\n",
                      "#if defined(ARMV8_OS_ANDROID) || defined(ARMV8_OS_LINUX) /* Moodix: getauxval on Android */\n")
        s = re.sub(r"#if defined\(ARMV8_OS_ANDROID\) && defined\(__aarch64__\)\n.*?#elif defined\(ARMV8_OS_LINUX\) && defined\(__aarch64__\)\n",
                   "#if (defined(ARMV8_OS_ANDROID) || defined(ARMV8_OS_LINUX)) && defined(__aarch64__)\n", s, flags=re.S)
        if "Moodix: getauxval on Android" not in s:
            raise SystemExit(f"{z}: zlib's CPU detection changed; update tools/android/patch-node.py")
        open(z, "w").write(s)
        print("patched", z)


trap_handler()
zlib_cpu_features()
