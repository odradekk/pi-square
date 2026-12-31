# Third-Party Notices

This package ships no prebuilt executable, no native addon, and no text-search or file-discovery tool: the retired `rg` and `fd` binaries were removed in 11.0, and Pi's built-in `grep` and `find` tools remain Pi-owned.

## Included Software

None. This package vendors no third-party code and declares no runtime dependencies. Its extension code runs against the Pi packages and TypeBox supplied by Pi, plus Node.js built-ins.

## Notes

- This package ships no vendored executable and no text-search or file-discovery tool. Pi's own built-in `grep` and `find` tools, when enabled by the user through Pi configuration, resolve their own ripgrep and fd executables from Pi's tools directory, `PATH`, or a GitHub release download, outside this package's control.
