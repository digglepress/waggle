import json
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from django.contrib.auth import get_user_model
from django.db import connection
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone

from apps.deployments import git_oauth
from apps.deployments.models import (
    Application,
    Deployment,
    Environment,
    GitOAuthClient,
    Project,
    SourceConnection,
)
from apps.deployments.queueing import queue_deployment
from apps.deployments.services import build_image


@override_settings(GIT_OAUTH_CLIENTS={"github": ("client", "client-secret")}, REGISTRY_HOST="registry.example.org")
class GitOAuthTests(TestCase):
    def setUp(self):
        user = get_user_model().objects.create_user("operator", is_staff=True)
        self.client.force_login(user)
        project = Project.objects.create(name="Git project", slug="git-project")
        self.environment = Environment.objects.create(project=project, name="Staging", slug="staging")
        self.repo = "https://github.com/team/product.git"

    def start(self):
        response = self.client.post(reverse("deployments:git_connect", args=["github"]),
                                    {"environment": self.environment.pk})
        arguments = parse_qs(urlsplit(response["Location"]).query)
        self.assertEqual(arguments["code_challenge_method"], ["S256"])
        self.assertEqual(arguments["prompt"], ["select_account"])
        return arguments["state"][0]

    def test_callback_is_bound_to_session_and_connects_account_once(self):
        state = self.start()
        url = reverse("deployments:git_callback", args=["github"])
        with patch.object(git_oauth, "exchange", return_value={"credential": "private-token"}) as exchange, \
                patch.object(git_oauth, "account", return_value=("7", "octocat")):
            self.client.get(url, {"state": "invalid", "code": "code"})
            exchange.assert_not_called()
            response = self.client.get(url, {"state": state, "code": "code"})
            item = SourceConnection.objects.get()
            self.assertEqual(item.credential, "private-token")
            self.assertEqual(item.oauth_provider, "github")
            self.assertIn(f"?connection={item.pk}", response["Location"])
            self.client.get(url, {"state": state, "code": "code"})
            exchange.assert_called_once()
            page = self.client.get(response["Location"])
            self.assertContains(page, "git-repository-picker")
            self.assertNotContains(page, "private-token")

    def connection(self):
        return SourceConnection.objects.create(
            name="GitHub · octocat", kind="git", host="github.com", credential="private-token",
            oauth_provider="github", oauth_account="7",
        )

    @override_settings(GIT_OAUTH_CLIENTS={
        "github": ("github-client", "github-secret"),
        "gitlab": ("gitlab-client", "gitlab-secret"),
    })
    def test_connecting_multiple_accounts_preserves_other_provider_identities(self):
        for provider, identity in [("github", "7"), ("github", "8"), ("gitlab", "7"), ("github", "7")]:
            response = self.client.post(reverse("deployments:git_connect", args=[provider]))
            state = parse_qs(urlsplit(response["Location"]).query)["state"][0]
            url = reverse("deployments:git_callback", args=[provider])
            with patch.object(git_oauth, "exchange", return_value={"credential": "token"}), \
                    patch.object(git_oauth, "account", return_value=(identity, f"account-{identity}")):
                self.assertEqual(self.client.get(url, {"state": state, "code": "code"}).status_code, 302)
        page = self.client.get(reverse("deployments:git_integrations"))
        self.assertContains(page, "Refreshed the connection for account-7 on GitHub.")
        self.assertNotContains(page, "Manual connections")
        self.assertCountEqual(
            SourceConnection.objects.values_list("oauth_provider", "oauth_account"),
            [("github", "7"), ("github", "8"), ("gitlab", "7")],
        )

    def test_picker_data_and_signed_pagination_are_scoped_to_the_connection(self):
        item = self.connection()
        rows = [{"name": "team/product", "url": self.repo, "default_branch": "main"}]
        with patch.object(git_oauth, "repositories", return_value=(rows, "next")) as repositories:
            url = reverse("deployments:git_picker", args=[item.pk, "repositories"])
            data = self.client.get(url).json()
            self.assertEqual(data["items"], rows)
            self.assertEqual(self.client.get(url, {"cursor": data["next"]}).status_code, 200)
            repositories.assert_called_with(item, "next")
        branches = reverse("deployments:git_picker", args=[item.pk, "branches"])
        self.assertEqual(self.client.get(branches, {"cursor": data["next"]}).status_code, 400)

    def test_github_picker_includes_private_repositories_and_marks_their_visibility(self):
        item = self.connection()
        rows = [
            {"full_name": "team/public", "default_branch": "main", "private": False},
            {"full_name": "team/private", "default_branch": "main", "private": True},
        ]
        with patch.object(git_oauth, "_api", return_value=(rows, "")):
            url = reverse("deployments:git_picker", args=[item.pk, "repositories"])
            repositories = self.client.get(url).json()["items"]
        self.assertEqual(
            [(repo["url"], repo["private"]) for repo in repositories],
            [("https://github.com/team/public.git", False), ("https://github.com/team/private.git", True)],
        )

    def test_service_save_and_each_deploy_resolve_the_branch(self):
        source = self.connection()
        url = reverse("deployments:new", args=[self.environment.pk, "git"])
        with patch.object(git_oauth, "resolve_branch", return_value="a" * 40) as resolve:
            response = self.client.post(url, {
                "slug": "product", "connection": source.pk, "repository": self.repo,
                "git_branch": "release/new", "port": 8080, "replicas": 1,
            })
            self.assertEqual(response.status_code, 302)
            resolve.assert_called_once_with(source, self.repo, "release/new")
        app = Application.objects.get()
        self.assertEqual(app.revision, "a" * 40)
        with patch("apps.deployments.queueing.resolve_branch", return_value="b" * 40), \
                patch("apps.deployments.queueing.deploy_application"):
            deployment = queue_deployment(app, Deployment.Operation.DEPLOY)
        self.assertEqual(deployment.spec["revision"], "b" * 40)

    def test_expired_access_token_is_rotated(self):
        item = self.connection()
        item.oauth_expires_at = timezone.now() - timedelta(minutes=1)
        item.oauth_refresh_token = "old-refresh"
        item.save()
        with patch.object(git_oauth, "_token", return_value={
            "credential": "fresh-access", "oauth_refresh_token": "new-refresh",
            "oauth_expires_at": timezone.now() + timedelta(hours=1),
        }):
            self.assertEqual(git_oauth.access_token(item), "fresh-access")
        item.refresh_from_db()
        self.assertEqual(item.oauth_refresh_token, "new-refresh")
        self.assertIsNone(item.oauth_refresh_lease)

    def test_bitbucket_lists_repositories_across_accessible_workspaces(self):
        item = SourceConnection.objects.create(
            name="Bitbucket", kind="git", host="bitbucket.org", credential="private-token",
            oauth_provider="bitbucket", oauth_account="{7}",
        )
        responses = [
            ({"values": [{"workspace": {"slug": "one"}}, {"workspace": {"slug": "two"}}]}, ""),
            ({"values": [{"full_name": "one/app", "mainbranch": {"name": "main"}}]}, ""),
            ({"values": [{"full_name": "two/app"}]}, ""),
        ]
        with patch.object(git_oauth, "_api", side_effect=responses) as api:
            first, cursor = git_oauth.repositories(item)
            second, end = git_oauth.repositories(item, cursor)
        self.assertEqual(first[0]["default_branch"], "main")
        self.assertEqual(second[0]["url"], "https://bitbucket.org/two/app.git")
        self.assertEqual(end, "")
        self.assertEqual(api.call_args_list[-1].args[2], "/repositories/two?pagelen=50")

    def test_oauth_credentials_do_not_enter_the_build_session(self):
        source = self.connection()
        app = Application.objects.create(scope=self.environment, slug="product", connection=source)
        deployment = Deployment.objects.create(application=app, spec={
            "repository": self.repo, "revision": "a" * 40,
        }, operation=Deployment.Operation.DEPLOY)

        def fake_build(command, *, env, log_path, timeout):
            self.assertIsNone(env)
            self.assertNotIn("--secret", command)
            self.assertTrue(command[-1].endswith("source"))
            metadata = Path(command[command.index("--metadata-file") + 1])
            metadata.write_text(json.dumps({"containerimage.digest": "sha256:" + "a" * 64}))

        with patch("apps.deployments.services.checkout") as checkout, \
                patch("apps.deployments.services.run_build", side_effect=fake_build):
            build_image(deployment, source)
        self.assertEqual(checkout.call_args.args[1:4], (self.repo, "a" * 40, [source]))

    @override_settings(GIT_OAUTH_CLIENTS={})
    def test_owner_can_configure_a_provider_without_environment_credentials(self):
        owner = get_user_model().objects.create_superuser("owner")
        self.client.force_login(owner)
        page = reverse("deployments:git_integrations")
        self.assertContains(self.client.get(page), "Add GitHub")
        connect = reverse("deployments:git_connect", args=["github"])
        setup = reverse("deployments:git_setup", args=["github"])
        self.assertRedirects(self.client.post(connect), setup)
        setup_page = self.client.get(setup)
        self.assertContains(setup_page, "/apps/connections/git/github/callback/")
        self.assertIn("form-action 'self' https://github.com;", setup_page["Content-Security-Policy"])

        response = self.client.post(setup, {"client_id": "database-id", "client_secret": "database-secret"})
        query = parse_qs(urlsplit(response["Location"]).query)
        self.assertEqual(query["client_id"], ["database-id"])
        self.assertEqual(GitOAuthClient.objects.get(provider="github").client_secret, "database-secret")
        with connection.cursor() as cursor:
            cursor.execute("SELECT client_secret FROM deployments_gitoauthclient")
            self.assertTrue(cursor.fetchone()[0].startswith("enc:v1:"))
        self.assertNotContains(self.client.get(setup), "database-secret")
        self.assertIn("form-action 'self' https://github.com;", self.client.get(page)["Content-Security-Policy"])
        self.assertIn("github.com/login/oauth/authorize", self.client.post(connect)["Location"])

    def test_operator_cannot_manage_oauth_client_secrets(self):
        url = reverse("deployments:git_setup", args=["github"])
        self.assertEqual(self.client.get(url).status_code, 403)
        self.assertEqual(self.client.post(url, {"client_id": "id", "client_secret": "secret"}).status_code, 403)
        self.assertFalse(GitOAuthClient.objects.exists())

    def test_removal_clears_one_accounts_tokens_and_preserves_other_accounts(self):
        first = self.connection()
        first.oauth_refresh_token = "refresh-token"
        first.save()
        other = SourceConnection.objects.create(
            name="GitLab · other", kind="git", host="gitlab.com", oauth_provider="gitlab",
            oauth_account="123", credential="other-token",
        )
        app = Application.objects.create(scope=self.environment, slug="product", connection=first)
        page = reverse("deployments:git_integrations")
        self.assertContains(self.client.get(page), first.name)
        remove = reverse("deployments:git_disconnect", args=[first.pk])
        self.assertRedirects(self.client.post(remove), page)
        self.assertNotContains(self.client.get(page), first.name)
        self.assertContains(self.client.get(page), other.name)
        first.refresh_from_db()
        app.refresh_from_db()
        self.assertEqual((first.credential, first.oauth_refresh_token), ("", ""))
        self.assertEqual(app.connection_id, first.pk)
