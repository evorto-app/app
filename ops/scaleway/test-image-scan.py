"""Run against a real --list-all-pkgs Trivy report, without contacting Debian."""
import hashlib
import json
import lzma
import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from importlib import import_module
from io import StringIO
from pathlib import Path
from unittest.mock import patch

policy = import_module("check-image-scan")
scan = Path(sys.argv.pop(1)).read_bytes()
dockerfile = (Path(__file__).resolve().parents[2] / "Dockerfile").read_text()


class ImageGate(unittest.TestCase):
    def setUp(self):
        self.release = {
            "status": "open", "urgency": "not yet assigned",
            "nodsa": "Minor issue", "nodsa_reason": "",
            "repositories": {"trixie": "2.41-12+deb13u5", "trixie-security": "2.41-12+deb13u6"},
        }
        self.entry = {"scope": "local", "releases": {"trixie": self.release}}
        self.tracker = {"glibc": {"CVE-2026-146838": self.entry}}
        self.now = datetime.now(timezone.utc)

    def test_real_image(self):
        policy.check_scan(json.loads(scan))
        self.check_at(self.now)

    def test_scan_changes(self):
        original = json.loads(scan)
        finding = next(r for r in original["Results"] if r["Class"] == "os-pkgs")["Vulnerabilities"][0]
        other = dict(finding, VulnerabilityID="other")
        for target, change in (
            ("os", {"Vulnerabilities": [finding, other]}),
            ("os", {"Vulnerabilities": []}),
            ("node", {"Vulnerabilities": [other]}),
            ("node", {"Secrets": [{"Severity": "HIGH"}]}),
            ("node", {"Packages": []}),
            ("os", {"Packages": []}),
            ("pkg", {"SrcName": "other"}),
            ("pkg", {"Release": "12+deb13u7"}),
            ("finding", {"InstalledVersion": "2.41-12+deb13u5"}),
            ("finding", {"PkgName": "other"}),
            ("finding", {"Severity": "CRITICAL"}),
            ("finding", {"Status": "fixed"}),
            ("finding", {"FixedVersion": "2.41-12+deb13u7"}),
            ("finding", {"VulnerabilityID": "other"}),
            ("meta", {"DiffIDs": []}),
            ("meta", {"OS": {"Family": "debian", "Name": "12"}}),
        ):
            report = json.loads(scan)
            os, node = sorted(report["Results"], key=lambda r: r["Class"], reverse=True)
            finding = os["Vulnerabilities"][0]
            parts = {
                "os": os, "node": node, "finding": finding, "meta": report["Metadata"],
                "pkg": next(p for p in os["Packages"] if p["Name"] == "libc6"),
            }
            parts[target].update(change)
            with self.subTest(target=target, change=change), redirect_stdout(StringIO()), self.assertRaises(ValueError):
                policy.check_scan(report)

    def test_dockerfile_base_and_inheritance(self):
        base_line = f"FROM {policy.BASE} AS distroless-runtime"
        prod_line = "FROM distroless-runtime AS production"
        # Comments inside distroless-runtime and normal app layers in production stay allowed.
        for valid in (
            dockerfile.replace(base_line, f"{base_line}\n# Pinned base comment\n"),
            dockerfile.replace(
                "COPY --from=runtime-artifacts /app/dist ./dist",
                "COPY --from=runtime-artifacts /app/dist ./dist\nCOPY --from=runtime-artifacts /app/public ./public\nENV APP_MODE=1",
            ),
        ):
            with self.subTest(valid=True), redirect_stdout(StringIO()):
                policy.check_scan(json.loads(scan), dockerfile_text=valid)
        for label, invalid in (
            ("copy-in-base", dockerfile.replace(base_line, f"{base_line}\nCOPY --from=base /etc/passwd /etc/passwd")),
            ("env-in-base", dockerfile.replace(base_line, f"{base_line}\nENV EXTRA=1")),
            ("run-in-base", dockerfile.replace(base_line, f"{base_line}\nRUN true")),
            ("user-in-base", dockerfile.replace(base_line, f"{base_line}\nUSER 0")),
            ("duplicate-base-alias", f"{dockerfile}\n{base_line}\n"),
            ("changed-inheritance", dockerfile.replace(prod_line, "FROM distroless-runtime AS intermediate\nCOPY --from=base /a /b\nFROM intermediate AS production")),
            ("direct-from-other-stage", dockerfile.replace(prod_line, "FROM base AS production")),
            ("trailing-stage", f"{dockerfile}\nFROM scratch AS extra\n"),
            ("changed-digest", dockerfile.replace(policy.BASE, policy.BASE[:-4] + "0000")),
            ("backtick-escape", f"# escape=`\n{dockerfile}"),
        ):
            with self.subTest(label=label), redirect_stdout(StringIO()), self.assertRaises(ValueError):
                policy.check_scan(json.loads(scan), dockerfile_text=invalid)

    def test_runtime_layer_boundary_and_app_layers(self):
        # Adding normal app layers (no hardcoded total layer count) is allowed.
        added = json.loads(scan)
        extra_diff = "sha256:" + "a" * 64
        added["Metadata"]["DiffIDs"].append(extra_diff)
        added["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff)
        added["Metadata"]["ImageConfig"]["history"].insert(
            21, {"created_by": "COPY --chown=65532:65532 /app/public ./public # buildkit"},
        )
        added["Metadata"]["ImageConfig"]["history"].insert(
            22, {"created_by": "ENV APP_FEATURE=1", "empty_layer": True},
        )
        added["Metadata"]["ImageConfig"]["history"].insert(
            23, {"created_by": "LABEL org.opencontainers.image.revision=abc", "empty_layer": True},
        )
        with redirect_stdout(StringIO()):
            policy.check_scan(added)

        # Removing an app COPY layer (fewer total layers) is also allowed.
        fewer = json.loads(scan)
        fewer["Metadata"]["DiffIDs"].pop()
        fewer["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].pop()
        fewer["Metadata"]["ImageConfig"]["history"].pop(20)
        with redirect_stdout(StringIO()):
            policy.check_scan(fewer)

        # Mismatched DiffIDs vs rootfs.diff_ids or unaccounted layers fail.
        for label, mutate in (
            ("diffids-mismatch", lambda r: r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff)),
            ("unaccounted-diffid", lambda r: (
                r["Metadata"]["DiffIDs"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff),
            )),
            ("copy-before-workdir", lambda r: (
                r["Metadata"]["DiffIDs"].insert(14, extra_diff),
                r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].insert(14, extra_diff),
                r["Metadata"]["ImageConfig"]["history"].insert(14, {"created_by": "COPY /app/a ./a # buildkit"}),
            )),
            ("env-before-workdir", lambda r: r["Metadata"]["ImageConfig"]["history"].insert(
                14, {"created_by": "ENV INJECTED=1", "empty_layer": True},
            )),
            ("run-after-workdir", lambda r: (
                r["Metadata"]["DiffIDs"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["history"].insert(17, {"created_by": 'RUN ["/usr/local/bin/bun", "-e", "1"]'}),
            )),
            ("add-after-workdir", lambda r: (
                r["Metadata"]["DiffIDs"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["history"].insert(17, {"created_by": "ADD /app/x ./x # buildkit"}),
            )),
            ("copy-outside-app-lib", lambda r: (
                r["Metadata"]["DiffIDs"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["history"].insert(17, {"created_by": "COPY /lib/evil.so /lib/evil.so # buildkit"}),
            )),
            ("copy-traversal", lambda r: (
                r["Metadata"]["DiffIDs"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["history"].insert(17, {"created_by": "COPY /app/x ./../etc/passwd # buildkit"}),
            )),
            ("copy-prefix-escape", lambda r: (
                r["Metadata"]["DiffIDs"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["history"].insert(17, {"created_by": "COPY /app/x /app2/x # buildkit"}),
            )),
            ("copy-wrong-bun-src", lambda r: (
                r["Metadata"]["DiffIDs"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["history"].insert(17, {"created_by": "COPY /evil/bun /usr/local/bin/bun # buildkit"}),
            )),
            ("duplicate-workdir", lambda r: (
                r["Metadata"]["DiffIDs"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["history"].insert(17, {"created_by": "WORKDIR /app"}),
            )),
            ("user-root-instruction", lambda r: r["Metadata"]["ImageConfig"]["history"].insert(
                17, {"created_by": "USER 0", "empty_layer": True},
            )),
            ("non-empty-env", lambda r: (
                r["Metadata"]["DiffIDs"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["rootfs"]["diff_ids"].append(extra_diff),
                r["Metadata"]["ImageConfig"]["history"].insert(17, {"created_by": "ENV FAKE=1"}),
            )),
            ("overridden-base-env", lambda r: r["Metadata"]["ImageConfig"]["config"]["Env"].__setitem__(0, "PATH=/evil")),
            ("changed-config-user", lambda r: r["Metadata"]["ImageConfig"]["config"].__setitem__("User", "0")),
            ("modified-base-history", lambda r: r["Metadata"]["ImageConfig"]["history"][13].__setitem__("created_by", "bazel build //other")),
        ):
            report = json.loads(scan)
            mutate(report)
            with self.subTest(label=label), redirect_stdout(StringIO()), self.assertRaises(ValueError):
                policy.check_scan(report)

    def test_post_base_package_and_finding_attribution(self):
        for label, mutate in (
            ("pkg-post-base-layer", lambda r, os_r: os_r["Packages"][0]["Layer"].__setitem__("DiffID", r["Metadata"]["DiffIDs"][15])),
            ("pkg-missing-layer", lambda r, os_r: os_r["Packages"][0].pop("Layer")),
            ("libc-wrong-base-layer", lambda r, os_r: next(p for p in os_r["Packages"] if p["Name"] == "libc6")["Layer"].__setitem__("DiffID", r["Metadata"]["DiffIDs"][0])),
            ("libc-post-base-layer", lambda r, os_r: next(p for p in os_r["Packages"] if p["Name"] == "libc6")["Layer"].__setitem__("DiffID", r["Metadata"]["DiffIDs"][15])),
            ("finding-post-base-layer", lambda r, os_r: os_r["Vulnerabilities"][0]["Layer"].__setitem__("DiffID", r["Metadata"]["DiffIDs"][15])),
            ("finding-wrong-base-layer", lambda r, os_r: os_r["Vulnerabilities"][0]["Layer"].__setitem__("DiffID", r["Metadata"]["DiffIDs"][0])),
            ("finding-missing-layer", lambda r, os_r: os_r["Vulnerabilities"][0].pop("Layer")),
        ):
            report = json.loads(scan)
            os_result = next(r for r in report["Results"] if r["Class"] == "os-pkgs")
            mutate(report, os_result)
            with self.subTest(label=label), redirect_stdout(StringIO()), self.assertRaises(ValueError):
                policy.check_scan(report)

    def test_scheduled_point_update(self):
        self.release["next_point_update"] = True
        self.check_at(self.now)
        for change in ({"fixed_version": "2.41-12+deb13u7"}, {"status": "resolved"},
                       {"nodsa": "postponed"}, {"unexpected": True},
                       {"repositories": {"trixie": "2.41-12+deb13u7"}}):
            with self.subTest(change=change), patch.dict(self.release, change), self.assertRaises(ValueError):
                self.check_at(self.now)

    def test_unexpected_point_update_metadata(self):
        for value in (False, None, 1, "true", {}, []):
            self.release["next_point_update"] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.check_at(self.now)

    def test_changed_or_missing_evidence(self):
        for change in ({"status": "resolved"}, {"nodsa": None}, {"nodsa": "Minor issue "},
                       {"nodsa_reason": "postponed"}, {"urgency": "high"},
                       {"fixed_version": "2.41-12+deb13u7"},
                       {"repositories": dict(self.release["repositories"], **{"trixie-security": "2.41-12+deb13u7"})}):
            with self.subTest(change=change), patch.dict(self.release, change), self.assertRaises(ValueError):
                self.check_at(self.now)
        del self.release["nodsa"]
        with self.assertRaises(ValueError):
            self.check_at(self.now)

    def check_at(self, modified):
        with (patch.object(policy, "fetch_tracker", return_value=(modified, self.tracker)),
              patch.object(policy, "check_packages") as packages, redirect_stdout(StringIO())):
            policy.check_debian()
            self.assertEqual([c.args for c in packages.call_args_list], [
                ("trixie", "2.41-12+deb13u5"), ("trixie-security", "2.41-12+deb13u6"),
                ("trixie-updates", None),
            ])

    def test_archive_ahead_of_tracker(self):
        for suite, version in (("trixie-security", "2.41-12+deb13u6"), ("trixie-updates", None)):
            for actual in ("2.41-12+deb13u7", version):
                package = "Package: another\n"
                if actual:
                    package = f"Package: libc6\nSource: glibc\nVersion: {actual}\nArchitecture: amd64\n"
                index = lzma.compress(package.encode())
                digest = hashlib.sha256(index).hexdigest()
                expires = format_datetime(self.now + timedelta(days=1))
                release = f"Codename: {suite}\nValid-Until: {expires}\n {digest}  123 main/binary-amd64/Packages.xz\n"
                with patch.object(policy, "fetch", side_effect=[({}, release.encode()), ({}, index)]):
                    if actual == version:
                        policy.check_packages(suite, version)
                    else:
                        with self.assertRaises(ValueError):
                            policy.check_packages(suite, version)

    def test_expired_or_unavailable(self):
        for hours in (-3, 1):
            with self.assertRaises(ValueError):
                self.check_at(self.now + timedelta(hours=hours))
        with patch.object(policy, "fetch_tracker", side_effect=TimeoutError), redirect_stdout(StringIO()), self.assertRaises(TimeoutError):
            policy.check_debian()
        with self.assertRaises(ValueError):
            json.loads('{"trixie": {}, "trixie": {}}', object_pairs_hook=policy.unique)


unittest.main()
