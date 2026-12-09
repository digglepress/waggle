from __future__ import annotations

import re

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.core.models import AuditEvent

User = get_user_model()


class InitialSetupTests(TestCase):
    @override_settings(WEB_SETUP=False, SETUP_TOKEN="")
    def test_setup_returns_404_when_disabled(self):
        response = self.client.get(reverse("initial_setup"))
        self.assertEqual(response.status_code, 404)

    @override_settings(WEB_SETUP=True, SETUP_TOKEN="top-secret-token")
    def test_setup_requires_token_when_configured(self):
        self.assertContains(self.client.get(reverse("initial_setup")), 'name="token"')
        self.assertEqual(
            self.client.get(reverse("initial_setup"), {"token": "wrong"}).status_code,
            403,
        )
        ok = self.client.get(reverse("initial_setup"), {"token": "top-secret-token"})
        self.assertEqual(ok.status_code, 200)
        self.assertIn("no-store", ok["Cache-Control"])

    @override_settings(WEB_SETUP=True, SETUP_TOKEN="top-secret-token")
    def test_setup_creates_superuser_audits_and_locks_out(self):
        response = self.client.post(
            reverse("initial_setup"),
            {
                "token": "top-secret-token",
                "username": "founder",
                "email": "founder@example.org",
                "password": "correct-horse-battery-staple",
                "password_confirm": "correct-horse-battery-staple",
            },
        )
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], reverse("core:dashboard"))

        user = User.objects.get(username="founder")
        self.assertTrue(user.is_superuser)
        self.assertTrue(user.is_staff)
        self.assertEqual(user.email, "founder@example.org")
        self.assertTrue(AuditEvent.objects.filter(action="setup.create_admin", actor=user).exists())

        # Once a user exists, /setup/ permanently redirects to login.
        again = self.client.get(reverse("initial_setup"), {"token": "top-secret-token"})
        self.assertEqual(again.status_code, 302)
        self.assertEqual(again["Location"], reverse("login"))

    @override_settings(WEB_SETUP=True, SETUP_TOKEN="")
    def test_setup_rejects_mismatched_passwords(self):
        response = self.client.post(
            reverse("initial_setup"),
            {
                "username": "admin",
                "password": "correct-horse-battery-staple",
                "password_confirm": "different-password-123",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertFalse(User.objects.exists())

    @override_settings(WEB_SETUP=True, SETUP_TOKEN="")
    def test_login_redirects_to_setup_when_unprotected_and_empty(self):
        response = self.client.get(reverse("login"))
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], reverse("initial_setup"))

    @override_settings(WEB_SETUP=True, SETUP_TOKEN="token-required")
    def test_login_redirects_to_setup_when_setup_token_is_required(self):
        response = self.client.get(reverse("login"))
        self.assertRedirects(response, reverse("initial_setup"))

    @override_settings(WEB_SETUP=True, SETUP_TOKEN="")
    def test_setup_page_has_no_inline_scripts(self):
        response = self.client.get(reverse("initial_setup"))
        self.assertEqual(response.status_code, 200)
        self.assertIn("script-src 'self'", response["Content-Security-Policy"])
        body = response.content.decode()
        self.assertEqual(re.findall(r"<script(?![^>]*\bsrc=)[^>]*>", body), [])
