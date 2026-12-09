package trivy

default ignore = false

# Lukas approved this exception while distroless publishes the Debian fix.
# EVO-142 tracks the patched pin and removal.
ignore {
  input.VulnerabilityID == "CVE-2026-136270"
  input.PkgName == "libc6"
  startswith(input.PkgIdentifier.PURL, "pkg:deb/debian/libc6@")
  time.now_ns() < time.parse_rfc3339_ns("2026-12-16T00:00:00Z")
}
