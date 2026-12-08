from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from django.urls import reverse

from apps.core import upgrades
from apps.core.models import AuditEvent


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
        self.assertContains(self.client.get(self.url), "Upgrade to v1.0.2")
        self.assertRedirects(self.client.post(self.url, {"version": "v1.0.2"}), self.url)
        self.assertContains(self.client.get(self.url), "Upgrade queued")
        self.client.post(self.url, {"version": "v1.0.2"})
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
        self.assertContains(self.client.get(self.url), "Host service unavailable")
        self.client.post(self.url, {"version": "v1.0.2"})
        self.assertFalse((self.bridge / "requests" / "pending").exists())

    def test_queue_is_exclusive_even_without_a_prior_status_check(self):
        upgrades.queue_upgrade("v1.0.2")
        with self.assertRaises(FileExistsError):
            upgrades.queue_upgrade("v1.0.3")
        self.assertEqual((self.bridge / "requests" / "pending").read_text(), "v1.0.2\n")


class ReleaseDiscoveryTests(TestCase):
    def test_metadata_must_publish_a_matching_image_digest(self):
        cache.delete("control-plane-release")
        self.addCleanup(cache.delete, "control-plane-release")
        digest = "sha256:" + "a" * 64
        for image in (f"ghcr.io/other/waggle@{digest}", f"ghcr.io/digglepress/waggle@{digest}"):
            cache.delete("control-plane-release")
            with patch.object(upgrades, "urlopen") as request:
                metadata = request.return_value.__enter__.return_value
                metadata.read.return_value = (
                    f"WAGGLE_VERSION=v1.0.2\nWAGGLE_IMAGE={image}\nWAGGLE_IMAGE_DIGEST={digest}\n"
                ).encode()
                expected = "v1.0.2" if "/digglepress/" in image else ""
                self.assertEqual(upgrades.latest_release(), expected)
