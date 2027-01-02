"""EVO-170. Remove with the first fixed Distroless pin. See QUALITY.md."""
import gzip
import hashlib
import json
import lzma
import posixpath
import re
import shlex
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
# SHA-256 of the pinned amd64 config's rootfs.diff_ids and history.created_by, one per line including LF.
BASE_HASH = "218fae6eace5a9145b491e5bc121a42fb5b5d390d8455b73bc8588635ac0ea2d"
BASE_HISTORY_HASH = "e91eacb41366ee63eee32fe303e600225ef75370c1d2b3ed696741c2fa658bc6"
COPY_FLAG = re.compile(r"^--(?:chown=.+|chmod=.+|exclude=.+|from=.+|link|parents)$")
BASE_ENV = [
    "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    "SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt",
]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(pairs):
    obj = dict(pairs)
    require(len(pairs) == len(obj), "Ambiguous JSON with duplicate keys")
    return obj


def fetch(host, path, limit):
    print(f"Checking https://{host}{path}", flush=True)
    connection = HTTPSConnection(host, timeout=30)
    try:
        connection.request("GET", path, headers={"Accept-Encoding": "gzip"})
        response = connection.getresponse()
        require(response.status == 200, f"Debian HTTP {response.status}")
        date, = response.headers.get_all("Date", [])
        age, = response.headers.get_all("Age", ["0"])
        elapsed = datetime.now(timezone.utc) - parsedate_to_datetime(date)
        require(abs(elapsed.total_seconds()) <= 300 and 0 <= int(age) <= (3660 if host == HOST else 300),
                "Stale Debian HTTP response")
        stream = gzip.GzipFile(fileobj=response) if response.getheader("Content-Encoding") == "gzip" else response
        data = stream.read(limit + 1)
        require(len(data) <= limit, "Oversized Debian response")
        return response.headers, data
    finally:
        connection.close()


def fetch_tracker():
    headers, data = fetch(HOST, FEED, 150 * 1024 * 1024)
    modified, = headers.get_all("Last-Modified", [])
    return parsedate_to_datetime(modified), json.loads(data, object_pairs_hook=unique)


def check_packages(suite, version):
    # The tracker can lag package publication and omits trixie-updates.
    archive = "debian-security" if suite == "trixie-security" else "debian"
    root = f"/{archive}/dists/{suite}"
    host = "deb.debian.org"
    _, release = fetch(host, f"{root}/InRelease", 1024 * 1024)
    text = release.decode()
    require(re.findall(r"^Codename: (.+)$", text, re.M) == [suite], "Unexpected Debian suite")
    if suite != "trixie":  # Stable itself has no Valid-Until field.
        expires, = re.findall(r"^Valid-Until: (.+)$", text, re.M)
        require(datetime.now(timezone.utc) < parsedate_to_datetime(expires), "Expired Debian index")
    index = "main/binary-amd64/Packages.xz"
    digest, = re.findall(r"^ ([0-9a-f]{64}) +[0-9]+ " + re.escape(index) + "$", text, re.M)
    _, compressed = fetch(host, f"{root}/{index}", 20 * 1024 * 1024)
    require(hashlib.sha256(compressed).hexdigest() == digest, "Debian index changed during lookup")
    packages = lzma.decompress(compressed).decode().split("\n\n")
    matches = [p.splitlines() for p in packages if re.search(r"(?im)^package:[ \t]*libc6[ \t]*$", p)]
    require(all(p.startswith("Package: ") for p in packages if p), "Malformed package index")
    require(len(matches) == (0 if version is None else 1), f"Unexpected libc6 coverage in {suite}")
    if version is not None:
        fields = [line for line in matches[0] if line.startswith(("Source:", "Version:", "Architecture:"))]
        require(fields == ["Source: glibc", f"Version: {version}", "Architecture: amd64"],
                f"Debian {suite} libc6 changed, check for a fix")
    print(suite, "amd64 libc6", version or "absent")


def check_debian():
    print(f"https://{HOST}/tracker/{CVE}", flush=True)
    modified, tracker = fetch_tracker()
    age = datetime.now(timezone.utc) - modified
    require(timedelta(0) <= age <= timedelta(hours=2), "Stale or future Debian tracker")
    entry = tracker["glibc"][CVE]
    release = entry["releases"]["trixie"].copy()
    # Debian emits true for a scheduled point update and omits the key otherwise.
    if release.get("next_point_update") is True:
        del release["next_point_update"]
        print("Debian schedules a point update. Checking for publication.")
    # Exact equality rejects fixed_version, repository changes and new fields.
    require(entry["scope"] == "local" and release == {
        "status": "open",
        "urgency": "not yet assigned",
        "nodsa": "Minor issue",
        "nodsa_reason": "",
        "repositories": {"trixie": "2.41-12+deb13u5", "trixie-security": VERSION},
    }, "Debian's trixie assessment or available glibc versions changed")
    del tracker  # Release the full feed before expanding the package indexes.
    for suite, version in release["repositories"].items():
        check_packages(suite, version)
    check_packages("trixie-updates", None)
    print(f"EVO-170 accepted HIGH {CVE} libc6 {VERSION} for this scan only. "
          f"Still vulnerable. [trixie] - glibc <no-dsa> (Minor issue). Feed {modified.isoformat()}")


def parse_dockerfile_stages(text):
    stages = []
    current = []
    in_preamble = True
    for raw in text.splitlines():
        stripped = raw.strip()
        if not stripped:
            continue
        if stripped.startswith("#"):
            if in_preamble:
                match = re.match(r"(?i)^#\s*escape\s*=\s*(.+)$", stripped)
                require(not match or match.group(1).strip() == "\\", "Unsupported Dockerfile escape directive")
            continue
        in_preamble = False
        if stripped.endswith("\\"):
            current.append(stripped[:-1].rstrip())
            continue
        current.append(stripped)
        stmt = " ".join(part for part in current if part)
        current = []
        if re.match(r"(?i)^FROM\s+", stmt):
            stages.append([stmt])
        elif stages:
            stages[-1].append(stmt)
        else:
            require(bool(re.match(r"(?i)^ARG\s+", stmt)), "Unexpected Dockerfile instruction before FROM")
    require(not current and bool(stages), "Malformed Dockerfile")
    return stages


def check_dockerfile(text):
    stages = parse_dockerfile_stages(text)
    base_stages = [s for s in stages if re.search(r"(?i)\s+AS\s+distroless-runtime(?:\s|$)", s[0])]
    prod_stages = [s for s in stages if re.search(r"(?i)\s+AS\s+production(?:\s|$)", s[0])]
    require(
        len(base_stages) == 1
        and base_stages[0] == [f"FROM {BASE} AS distroless-runtime"]
        and len(prod_stages) == 1
        and stages[-1] is prod_stages[0]
        and stages[-1][0] == "FROM distroless-runtime AS production",
        "Unreviewed base",
    )


def parse_app_copy(cmd):
    body = cmd[:-11] if cmd.endswith(" # buildkit") else cmd
    try:
        tokens = shlex.split(body)
    except ValueError:
        return None
    if not tokens or tokens[0] != "COPY":
        return None
    i = 1
    while i < len(tokens) and tokens[i].startswith("--"):
        if not COPY_FLAG.match(tokens[i]):
            return None
        i += 1
    args = tokens[i:]
    if len(args) < 2 or any(not arg or arg.startswith(("-", "[")) or "\x00" in arg for arg in args):
        return None
    return args


def check_base_and_runtime(meta, dockerfile_text):
    check_dockerfile(dockerfile_text)
    diffs = meta.get("DiffIDs")
    ic = meta.get("ImageConfig")
    rootfs = ic.get("rootfs") if isinstance(ic, dict) else None
    history = ic.get("history") if isinstance(ic, dict) else None
    cfg = ic.get("config") if isinstance(ic, dict) else None
    require(
        isinstance(diffs, list) and all(isinstance(d, str) for d in diffs)
        and isinstance(rootfs, dict) and isinstance(history, list) and isinstance(cfg, dict)
        and rootfs.get("type") == "layers" and diffs == rootfs.get("diff_ids")
        and len(diffs) >= 14 and len(history) > 14
        and all(isinstance(h, dict) for h in history),
        "Unreviewed base",
    )
    base_layers = diffs[:14]
    require(
        all(isinstance(h.get("created_by"), str) and not h.get("empty_layer") for h in history[:14]),
        "Unreviewed base",
    )
    base_diff_text = "".join(layer + "\n" for layer in base_layers)
    base_history_text = "".join(h["created_by"] + "\n" for h in history[:14])
    require(
        hashlib.sha256(base_diff_text.encode()).hexdigest() == BASE_HASH
        and hashlib.sha256(base_history_text.encode()).hexdigest() == BASE_HISTORY_HASH
        and sum(1 for h in history if not h.get("empty_layer")) == len(diffs)
        and history[14].get("created_by") == "WORKDIR /app",
        "Unreviewed base",
    )
    bun_copies = 0
    for entry in history[15:]:
        cmd = entry.get("created_by", "")
        require(isinstance(cmd, str), "Unreviewed runtime layer")
        if entry.get("empty_layer"):
            require(
                cmd.startswith(("ENV ", "LABEL ", "EXPOSE "))
                or cmd in (
                    "USER 65532:65532",
                    'ENTRYPOINT ["/usr/local/bin/bun"]',
                    'CMD ["dist/evorto/server/server.mjs"]',
                ),
                f"Unreviewed runtime instruction: {cmd}",
            )
        else:
            args = parse_app_copy(cmd)
            require(args is not None, f"Unreviewed runtime layer: {cmd}")
            if cmd.removesuffix(" # buildkit") == "COPY /usr/local/bin/bun /usr/local/bin/bun":
                bun_copies += 1
            else:
                norm = posixpath.normpath(posixpath.join("/app", args[-1]))
                require(norm == "/app" or norm.startswith("/app/"), f"Unreviewed runtime layer: {cmd}")
    require(
        bun_copies == 1
        and cfg.get("User") == "65532:65532"
        and cfg.get("WorkingDir") == "/app"
        and cfg.get("Entrypoint") == ["/usr/local/bin/bun"]
        and cfg.get("Cmd") == ["dist/evorto/server/server.mjs"]
        and cfg.get("Env", [])[:2] == BASE_ENV,
        "Unreviewed runtime config",
    )
    return base_layers


def check_scan(report, dockerfile_text=None):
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
            and meta["ImageConfig"]["os"] == "linux"
            and meta["ImageConfig"]["architecture"] == "amd64", "Unexpected scan or OS")
    if dockerfile_text is None:
        dockerfile_text = (Path(__file__).resolve().parents[2] / "Dockerfile").read_text()
    base_layers = check_base_and_runtime(meta, dockerfile_text)
    base_layer_set = set(base_layers)
    libc_layer = base_layers[13]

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
    require(
        all(isinstance(p.get("Layer"), dict) and p["Layer"].get("DiffID") in base_layer_set for p in packages),
        "Debian package outside pinned base",
    )
    libc = next(p for p in packages if p["Name"] == "libc6")
    require(libc["ID"] == f"libc6@{VERSION}" and libc["Arch"] == "amd64"
            and libc["SrcName"] == "glibc" and not libc.get("Epoch") and not libc.get("SrcEpoch")
            and f"{libc['Version']}-{libc['Release']}" == VERSION
            and f"{libc['SrcVersion']}-{libc['SrcRelease']}" == VERSION
            and libc["Layer"]["DiffID"] == libc_layer, "Unexpected glibc")
    finding, = os_result["Vulnerabilities"]
    require(finding["VulnerabilityID"] == CVE and finding["Severity"] == "HIGH"
            and finding["PkgName"] == "libc6" and finding["PkgID"] == libc["ID"]
            and finding["InstalledVersion"] == VERSION and finding["Status"] == "affected"
            and finding["DataSource"]["ID"] == "debian" and "FixedVersion" not in finding
            and isinstance(finding.get("Layer"), dict) and finding["Layer"].get("DiffID") == libc_layer,
            "Finding outside EVO-170 acceptance")


if __name__ == "__main__":
    check_scan(json.loads(Path(sys.argv[1]).read_bytes(), object_pairs_hook=unique))
    check_debian()
