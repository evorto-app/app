"""EVO-170. Remove with the first fixed Distroless pin. See QUALITY.md."""
import gzip
import hashlib
import json
import sys
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from http.client import HTTPSConnection
from pathlib import Path

CVE = "CVE-2026-146838"
VERSION = "2.41-12+deb13u6"
HOST = "security-tracker.debian.org"
FEED = "/tracker/data/json"
BASE = "gcr.io/distroless/base-nossl-debian13:nonroot@sha256:a6d287ece9070d33e24682f426e24c95f3ee30ca5a5ffc0826d6be87aba0441b"
# SHA-256 of the pinned amd64 config's rootfs.diff_ids, one per line including LF.
BASE_HASH = "218fae6eace5a9145b491e5bc121a42fb5b5d390d8455b73bc8588635ac0ea2d"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(pairs):
    obj = dict(pairs)
    require(len(pairs) == len(obj), "Ambiguous JSON with duplicate keys")
    return obj


def fetch_tracker():
    connection = HTTPSConnection(HOST, timeout=30)
    try:
        connection.request("GET", FEED, headers={"Accept-Encoding": "gzip"})
        response = connection.getresponse()
        require(response.status == 200, f"Debian tracker HTTP {response.status}")
        modified, = response.headers.get_all("Last-Modified", [])
        limit = 150 * 1024 * 1024
        stream = gzip.GzipFile(fileobj=response) if response.getheader("Content-Encoding") == "gzip" else response
        data = stream.read(limit + 1)
        require(len(data) <= limit, "Oversized Debian tracker response")
        return parsedate_to_datetime(modified), json.loads(data, object_pairs_hook=unique)
    finally:
        connection.close()


def check_debian():
    print(f"Checking https://{HOST}{FEED} for https://{HOST}/tracker/{CVE}", flush=True)
    modified, tracker = fetch_tracker()
    age = datetime.now(timezone.utc) - modified
    require(timedelta(0) <= age <= timedelta(hours=2), "Stale or future Debian tracker")
    entry = tracker["glibc"][CVE]
    # Exact equality rejects fixed_version, repository changes and new fields.
    require(entry["scope"] == "local" and entry["releases"]["trixie"] == {
        "status": "open",
        "urgency": "not yet assigned",
        "nodsa": "Minor issue",
        "nodsa_reason": "",
        "repositories": {"trixie": "2.41-12+deb13u5", "trixie-security": VERSION},
    }, "Debian's trixie assessment or available glibc versions changed")
    print(f"EVO-170 accepted HIGH {CVE} libc6 {VERSION} for this scan only. "
          f"Still vulnerable. [trixie] - glibc <no-dsa> (Minor issue). Feed {modified.isoformat()}")


def check_scan(report):
    require(set(report) == {"ArtifactID", "ArtifactName", "ArtifactType", "CreatedAt", "Metadata",
                            "ReportID", "Results", "SchemaVersion", "Trivy"}, "Unexpected report fields")
    results = report["Results"]
    for result in results:
        for finding in result.get("Vulnerabilities", []):
            print(result["Target"], finding["Severity"], finding["VulnerabilityID"],
                  finding["PkgName"], finding["InstalledVersion"], finding["Status"],
                  "fix", finding.get("FixedVersion", "none reported"), flush=True)
        # Fail on secrets without printing matched values, and on any new finding class.
        extra = result.keys() - {"Class", "Type", "Target", "Packages", "Vulnerabilities"}
        require(not extra, f"Unexpected scan results in {result['Target']}: {sorted(extra)}")

    meta = report["Metadata"]
    require(report["SchemaVersion"] == 2 and report["ArtifactType"] == "container_image"
            and report["Trivy"]["Version"] in ("0.70.0", "0.74.0")
            and meta["OS"] == {"Family": "debian", "Name": "13.8"}
            and meta["ImageConfig"]["architecture"] == "amd64", "Unexpected scan or OS")
    layers = "".join(layer + "\n" for layer in meta["DiffIDs"][:14])
    dockerfile = Path(__file__).resolve().parents[2] / "Dockerfile"
    require(f"FROM {BASE} AS distroless-runtime" in dockerfile.read_text().splitlines()
            and hashlib.sha256(layers.encode()).hexdigest() == BASE_HASH, "Unreviewed base")

    require(sorted((r["Class"], r["Type"]) for r in results) ==
            [("lang-pkgs", "node-pkg"), ("os-pkgs", "debian")], "Unexpected scan coverage")
    os_result = next(r for r in results if r["Class"] == "os-pkgs")
    node = next(r for r in results if r["Class"] == "lang-pkgs")
    require({"parse5", "domutils"} <= {p["Name"] for p in node["Packages"]}
            and node.get("Vulnerabilities", []) == [], "Check Node coverage and findings")
    packages = os_result["Packages"]
    require(sorted(p["Name"] for p in packages) == [
        "base-files", "ca-certificates", "libc6", "media-types", "netbase", "tzdata", "tzdata-legacy"
    ], "Unexpected Debian inventory")
    libc = next(p for p in packages if p["Name"] == "libc6")
    require(libc["ID"] == f"libc6@{VERSION}" and libc["Arch"] == "amd64"
            and libc["SrcName"] == "glibc" and not libc.get("Epoch") and not libc.get("SrcEpoch")
            and f"{libc['Version']}-{libc['Release']}" == VERSION
            and f"{libc['SrcVersion']}-{libc['SrcRelease']}" == VERSION, "Unexpected glibc")
    finding, = os_result["Vulnerabilities"]
    require(finding["VulnerabilityID"] == CVE and finding["Severity"] == "HIGH"
            and finding["PkgName"] == "libc6" and finding["PkgID"] == libc["ID"]
            and finding["InstalledVersion"] == VERSION and finding["Status"] == "affected"
            and finding["DataSource"]["ID"] == "debian" and "FixedVersion" not in finding,
            "Finding outside EVO-170 acceptance")


if __name__ == "__main__":
    check_scan(json.loads(Path(sys.argv[1]).read_bytes(), object_pairs_hook=unique))
    check_debian()
