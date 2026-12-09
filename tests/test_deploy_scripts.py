from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from django.test import SimpleTestCase

REPO_ROOT = Path(__file__).resolve().parent.parent
DEPLOY_DIR = REPO_ROOT / "deploy"


class DeployScriptsTests(SimpleTestCase):
    SCRIPTS = ("install.sh", "upgrade.sh", "upgrade-agent.sh", "control-plane-settings.sh", "node-memory.sh",
               "backup.sh", "lab.sh")

    def test_scripts_use_lf_line_endings(self):
        for name in self.SCRIPTS:
            raw = (DEPLOY_DIR / name).read_bytes()
            self.assertNotIn(b"\r\n", raw, f"deploy/{name} must use LF line endings")

    def test_scripts_pass_bash_syntax_check(self):
        bash = shutil.which("bash")
        if not bash:
            self.skipTest("bash not available on PATH")
        for name in self.SCRIPTS:
            result = subprocess.run(
                [bash, "-n", str(DEPLOY_DIR / name)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_install_and_upgrade_help_flags_succeed(self):
        bash = shutil.which("bash")
        if not bash:
            self.skipTest("bash not available on PATH")
        for name, expected in (
            ("install.sh", "prompts for a dashboard hostname"),
            ("upgrade.sh", "--latest"),
        ):
            result = subprocess.run(
                [bash, str(DEPLOY_DIR / name), "--help"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(expected, result.stdout)
