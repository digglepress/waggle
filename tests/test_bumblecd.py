"""Compatibility at the boundary between legacy installations and BumbleCD."""

import os
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import skipUnless
from unittest.mock import Mock, patch

from django.test import SimpleTestCase
from django.urls import resolve, reverse

from apps.deployments.database_templates import managed_environment
from apps.deployments.fleets import parse
from apps.deployments.management_api import editable_label
from apps.deployments.resources.runtime import runtime_spec
from config.environment import installation_namespace, setting, sqlite_path
from orchestrator.spec import ServiceSpec
from orchestrator.swarm import SwarmOrchestrator


class BumbleCDCompatibilityTests(SimpleTestCase):
    def test_new_settings_take_precedence_even_when_empty(self):
        with patch.dict(os.environ, {"WAGGLE_DATABASE_URL": "old"}, clear=True):
            self.assertEqual(setting("BUMBLECD_DATABASE_URL"), "old")
            os.environ["BUMBLECD_DATABASE_URL"] = ""
            self.assertEqual(setting("BUMBLECD_DATABASE_URL"), "")
            os.environ["BUMBLECD_DATABASE_URL"] = "new"
            self.assertEqual(setting("BUMBLECD_DATABASE_URL"), "new")

    def test_database_and_service_identity(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, {}, clear=True):
            root = Path(folder)
            self.assertEqual(installation_namespace(root), "bumblecd")
            self.assertEqual(sqlite_path(root), root / "bumblecd.sqlite3")
            previous = root / "waggle.sqlite3"
            previous.touch()
            self.assertEqual(installation_namespace(root), "waggle")
            self.assertEqual(sqlite_path(root), previous)
            self.assertFalse((root / "bumblecd.sqlite3").exists())
            # PostgreSQL deployments have no local database to identify them.
            os.environ["BUMBLECD_LEGACY_INSTALL"] = "1"
            self.assertEqual(installation_namespace(root / "other"), "waggle")

    def test_existing_service_labels_and_rollback(self):
        swarm = SwarmOrchestrator()
        swarm._client = Mock()
        old = {"waggle.managed": "true", "waggle.app-id": "7", "waggle.domains": "a.example.com"}
        spec = {"Name": "waggle-service-7-web", "Labels": old}
        service = Mock(attrs={"Spec": spec, "PreviousSpec": spec})
        swarm.client.services.get.return_value = service
        swarm.client.services.list.return_value = [service, Mock(attrs={"Spec": {"Name": "other"}})]
        live, = swarm.list_services()
        self.assertEqual(live.name, spec["Name"])
        self.assertEqual(live.labels["bumblecd.app-id"], "7")
        self.assertEqual(live.labels["bumblecd.domains"], "a.example.com")
        self.assertEqual(swarm.previous_service_labels(live.name), live.labels)
        self.assertIn("waggle.app-id", old)
        self.assertFalse(editable_label("waggle.managed", "true"))
        self.assertFalse(editable_label("bumblecd.managed", "true"))

    def test_existing_managed_credentials_stay_private(self):
        previous = {"WAGGLE_DB_PASSWORD": "example"}
        self.assertEqual(managed_environment(previous)["BUMBLECD_DB_PASSWORD"], "example")
        self.assertNotIn("BUMBLECD_DB_PASSWORD", previous)
        env = {"WAGGLE_RPC_SECRET": "rpc", "WAGGLE_ADMIN_TOKEN": "admin", "REGION": "region"}
        spec = ServiceSpec(name="store", image="garage", env=env)
        result = runtime_spec(Mock(template_key="garage", pk=1), spec, {})
        self.assertEqual(result.env, {"REGION": "region"})
        self.assertEqual(len(result.secrets), 1)

    def test_existing_manifests_and_certificate_endpoint(self):
        for product in ("waggle", "bumblecd"):
            doc = parse(f"apiVersion: {product}.io/v1\nkind: Stack\nmetadata: {{name: api}}\nservices: {{web: {{}}}}")
            self.assertEqual(doc["metadata"]["name"], "api")
        current = reverse("core:allow_certificate")
        self.assertEqual(current, "/_bumblecd/edge/certificate")
        self.assertIs(resolve("/_waggle/edge/certificate").func, resolve(current).func)

    @skipUnless(shutil.which("bash"), "Installer requires Bash")
    def test_installer_converts_names_once_preserving_values_and_volume(self):
        script = (Path(__file__).resolve().parents[1] / "deploy/install.sh").read_text(encoding="utf-8")
        start = script.index("migrate_legacy_env() {")
        function = script[start:script.index("\n}", start) + 2]
        original = (
            "WAGGLE_SECRET_KEY=sample-WAGGLE_string\n"
            "WAGGLE_OBJECT_PREFIX=custom\n"
            "WAGGLE_DATABASE_URL='postgresql://test:WAGGLE_@localhost/waggle'\n"
        )
        with TemporaryDirectory() as folder:
            env = Path(folder) / ".env"
            env.write_bytes(original.encode())
            # Execute the migration in isolation. No Docker or live installer actions.
            subprocess.run(
                ["bash", "-eu"], cwd=folder, text=True, check=True,
                input=f"{function}\nENV_FILE=.env\nSTAMP=test\nmigrate_legacy_env\nmigrate_legacy_env\n",
            )
            self.assertEqual((Path(folder) / ".env.pre-bumblecd-test").read_text(), original)
            result = env.read_text()
            self.assertIn("BUMBLECD_SECRET_KEY=sample-WAGGLE_string", result)
            self.assertIn("BUMBLECD_OBJECT_PREFIX=custom", result)
            self.assertIn("BUMBLECD_DATABASE_URL='postgresql://test:WAGGLE_@localhost/waggle'", result)
            self.assertEqual(result.count("BUMBLECD_COMPOSE_NAMESPACE=waggle"), 1)
            self.assertIn("BUMBLECD_DATA_VOLUME=waggle_waggle-data", result)
            self.assertIn("BUMBLECD_EXTERNAL_DATA=true", result)
