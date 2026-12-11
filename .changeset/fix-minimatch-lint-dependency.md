---
default: patch
---

# Update the lint toolchain's minimatch dependency

Resolve Angular ESLint's TypeScript ESLint utility to 8.73.0 and deduplicate
minimatch at 11.0.10. This removes the versions affected by
GHSA-g3hv-75wg-m249 and GHSA-3924-r96c-gp9w from the lint toolchain.
