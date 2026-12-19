from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from django.urls import reverse

from apps.core import upgrades
from apps.core.models import AuditEvent, DeploymentPolicy


class ControlPlaneUpgradeTests(TestCase):
    def setUp(self):
        self.owner = get_user_model().objects.create_superuser("owner", password="test-password")
        self.url = reverse("core:upgrade")
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.bridge = Path(directory.name)
        (self.bridge / "status").mkdir()
        (self.bridge / "requests").mkdir()
        (self.bridge / "status" / "state").write_text("idle\n")
        for mock in (
            patch.object(upgrades, "BRIDGE", self.bridge),
            patch.object(upgrades, "BUILD_TAG", "v1.0.1"),
            patch.object(upgrades, "latest_release", return_value="v1.0.2"),
        ):
            mock.start()
            self.addCleanup(mock.stop)

    def test_owner_queues_the_displayed_version_once(self):
        self.client.force_login(self.owner)
        panel_url = "/api/ui/v1/panels/upgrade/"
        self.assertEqual(self.client.get(panel_url).json()["action"]["label"], "Upgrade to v1.0.2")
        response = self.client.post(panel_url, {"version": "v1.0.2"}, content_type="application/json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"url": self.url})
        self.assertEqual(self.client.get(panel_url).json()["rows"][0]["detail"], "queued")
        self.client.post(panel_url, {"version": "v1.0.2"}, content_type="application/json")
        self.assertEqual((self.bridge / "requests" / "pending").read_text(), "v1.0.2\n")
        self.assertEqual(AuditEvent.objects.filter(action="control_plane.upgrade_requested").count(), 1)

    def test_untrusted_or_stale_targets_cannot_be_submitted(self):
        self.client.force_login(self.owner)
        for tag in ("v1.0.0", "v1.0.3", "other/image:latest"):
            self.client.post(self.url, {"version": tag})
        self.assertFalse((self.bridge / "requests" / "pending").exists())

    def test_staff_member_cannot_read_or_start_an_upgrade(self):
        operator = get_user_model().objects.create_user("operator", is_staff=True)
        self.client.force_login(operator)
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.assertEqual(self.client.post(self.url, {"version": "v1.0.2"}).status_code, 403)

    def test_missing_host_service_disables_upgrade(self):
        self.client.force_login(self.owner)
        (self.bridge / "status" / "state").unlink()
        panel_url = "/api/ui/v1/panels/upgrade/"
        response = self.client.get(panel_url)
        self.assertEqual(response.json()["rows"][0]["detail"], "unavailable")
        self.assertIn("Host settings are unavailable", response.json()["note"])
        self.client.post(panel_url, {"version": "v1.0.2"}, content_type="application/json")
        self.assertFalse((self.bridge / "requests" / "pending").exists())

    def test_react_panel_keeps_dashboard_settings_visible_without_host_status(self):
        self.client.force_login(self.owner)
        response = self.client.get("/api/ui/v1/panels/upgrade/")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(len(payload["sections"]), 3)
        settings = payload["sections"][0]
        self.assertEqual(settings["submit"], "Save control-plane settings")
        self.assertEqual([field["name"] for field in settings["fields"]], ["domain", "public", "web_memory"])
        self.assertTrue(all(field["disabled"] for field in settings["fields"]))
        self.assertIn("Host settings are unavailable", payload["note"])

    def test_react_panel_exposes_editable_dashboard_settings_from_host_status(self):
        self.client.force_login(self.owner)
        (self.bridge / "status" / "settings").write_text("bumblecd.example.org 1 512m\n")
        response = self.client.get("/api/ui/v1/panels/upgrade/")
        self.assertEqual(response.status_code, 200)
        settings = response.json()["sections"][0]
        values = {field["name"]: field for field in settings["fields"]}
        self.assertEqual(values["domain"]["value"], "bumblecd.example.org")
        self.assertTrue(values["public"]["value"])
        self.assertEqual(values["web_memory"]["value"], "512")
        self.assertFalse(any(field["disabled"] for field in settings["fields"]))

    def test_invalid_database_backup_schedule_stays_on_react_panel(self):
        self.client.force_login(self.owner)
        response = self.client.post("/api/ui/v1/panels/upgrade/", {
            "action": "database_backup", "interval": "24", "storage_connection": "999",
        }, content_type="application/json")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["sections"][2]["fields"][1]["name"], "storage_connection")
        self.assertTrue(response.json()["sections"][2]["fields"][1]["errors"])

    def test_queue_is_exclusive_even_without_a_prior_status_check(self):
        upgrades.queue_upgrade("v1.0.2")
        with self.assertRaises(FileExistsError):
            upgrades.queue_upgrade("v1.0.3")
        self.assertEqual((self.bridge / "requests" / "pending").read_text(), "v1.0.2\n")

    def test_owner_can_queue_settings_but_cannot_inject_shell_arguments(self):
        self.client.force_login(self.owner)
        (self.bridge / "status" / "settings").write_text("bumblecd.example.org 0 384m\n")
        panel_url = "/api/ui/v1/panels/upgrade/"
        form = {"action": "settings", "domain": "new.example.org", "public": "on", "web_memory": "512"}
        response = self.client.post(panel_url, {**form, "domain": "new.example.org; echo test"}, content_type="application/json")
        self.assertIn("Enter DNS hostnames", response.content.decode())
        pending = self.bridge / "requests" / "pending"
        self.assertFalse(pending.exists())
        response = self.client.post(panel_url, form, content_type="application/json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"url": self.url})
        self.assertEqual(pending.read_text(), "settings new.example.org 1 512\n")
        self.assertEqual(self.client.get(panel_url).json()["rows"][0]["detail"], "queued")

    def test_deployment_policy_updates_without_queuing_a_host_restart(self):
        self.client.force_login(self.owner)
        self.assertRedirects(self.client.post(self.url, {
            "action": "deployment_policy", "convergence_timeout": 300,
            "pull_timeout": 900, "progress_interval": 15, "auto_rollback": "on",
        }), self.url)
        policy = DeploymentPolicy.current()
        self.assertEqual((policy.convergence_timeout, policy.pull_timeout, policy.progress_interval), (300, 900, 15))
        self.assertTrue(policy.auto_rollback)
        self.assertFalse((self.bridge / "requests" / "pending").exists())


class ReleaseDiscoveryTests(TestCase):
    def test_metadata_must_publish_a_matching_image_digest(self):
        cache.delete("control-plane-release")
        self.addCleanup(cache.delete, "control-plane-release")
        digest = "sha256:" + "a" * 64
        for image in (f"ghcr.io/other/bumblecd@{digest}", f"ghcr.io/digglepress/bumblecd@{digest}"):
            cache.delete("control-plane-release")
            with patch.object(upgrades, "urlopen") as request:
                metadata = request.return_value.__enter__.return_value
                metadata.read.return_value = (
                    f"BUMBLECD_VERSION=v1.0.2\nBUMBLECD_IMAGE={image}\nBUMBLECD_IMAGE_DIGEST={digest}\n"
                ).encode()
                expected = "v1.0.2" if "/digglepress/" in image else ""
                self.assertEqual(upgrades.latest_release(), expected)
