"""Run against a real --list-all-pkgs Trivy report, without contacting Debian."""
import json
import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from importlib import import_module
from io import StringIO
from pathlib import Path
from unittest.mock import patch

policy = import_module("check-image-scan")
scan = Path(sys.argv.pop(1)).read_bytes()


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
        with patch.object(policy, "fetch_tracker", return_value=(modified, self.tracker)), redirect_stdout(StringIO()):
            policy.check_debian()

    def test_expired_or_unavailable(self):
        for hours in (-3, 1):
            with self.assertRaises(ValueError):
                self.check_at(self.now + timedelta(hours=hours))
        with patch.object(policy, "fetch_tracker", side_effect=TimeoutError), redirect_stdout(StringIO()), self.assertRaises(TimeoutError):
            policy.check_debian()
        with self.assertRaises(ValueError):
            json.loads('{"trixie": {}, "trixie": {}}', object_pairs_hook=policy.unique)


unittest.main()
