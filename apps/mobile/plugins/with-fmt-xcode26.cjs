const { withPodfile } = require("@expo/config-plugins");

// fmt 11.0.2 fails to compile with Apple Clang 21 (Xcode 26.4+).
module.exports = function withFmtXcode26(config) {
  return withPodfile(config, (config) => {
    const marker = "Xcode 26 fmt consteval compatibility";
    const anchor = "  post_install do |installer|\n";
    if (config.modResults.contents.includes(marker)) return config;
    if (!config.modResults.contents.includes(anchor)) {
      throw new Error("Cannot find CocoaPods post_install hook for fmt compatibility fix");
    }

    const fix = [
      `    # ${marker}`,
      "    fmt_base = File.join(installer.sandbox.pod_dir('fmt'), 'include', 'fmt', 'base.h')",
      "    if File.exist?(fmt_base)",
      "      source = File.read(fmt_base)",
      "      original = '#elif defined(__apple_build_version__) && __apple_build_version__ < 14000029L'",
      "      compatible = '#elif defined(__apple_build_version__) && (__apple_build_version__ < 14000029L || __apple_build_version__ >= 21000000L)'",
      "      patched = source.sub(original, compatible)",
      "      if patched != source",
      "        File.chmod(0644, fmt_base)",
      "        File.write(fmt_base, patched)",
      "      end",
      "    end",
      ""
    ].join("\n");
    config.modResults.contents = config.modResults.contents.replace(anchor, anchor + fix);
    return config;
  });
};
