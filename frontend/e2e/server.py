import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
os.chdir(ROOT)


def main():
    with TemporaryDirectory(prefix="waggle-browser-") as directory:
        os.environ.pop("WAGGLE_REACT_DASHBOARD", None)
        os.environ.update(
            DJANGO_SETTINGS_MODULE="config.settings.dev",
            WAGGLE_DATA_DIR=directory,
            WAGGLE_DATABASE_URL="",
            WAGGLE_ORCHESTRATOR="orchestrator.fake:FakeOrchestrator",
            WAGGLE_ALLOWED_HOSTS="127.0.0.1",
        )
        import django

        django.setup()
        from django.contrib.auth import get_user_model
        from django.core.management import call_command

        from apps.deployments.models import Application, Environment, Project, SourceConnection

        call_command("migrate", verbosity=0, interactive=False)
        get_user_model().objects.create_user("browser-operator", password="local-browser-test-password", is_staff=True, is_superuser=True)
        project = Project.objects.create(name="Example project", slug="example")
        scope = Environment.objects.create(name="Staging", project=project, slug="staging")
        registry = SourceConnection.objects.create(name="Docker Hub", kind="registry", host="docker.io")
        for provider, name, host in (
            ("github", "Example GitHub", "github.com"), ("gitlab", "Example GitLab", "gitlab.com"),
        ):
            SourceConnection.objects.create(
                name=name, kind="git", host=host, oauth_provider=provider, oauth_account="browser-fixture",
                credential="browser-fixture",
            )
        Application.objects.create(scope=scope, slug="demo-service", image="nginx:alpine", connection=registry)
        Application.objects.create(scope=scope, slug="demo-database", image="postgres:17", database_engine="postgres")
        from django.conf import settings
        from django.test import override_settings

        storages = {**settings.STORAGES, "staticfiles": {
            "BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage",
        }}
        with override_settings(DEBUG=False, STORAGES=storages):
            call_command("collectstatic", verbosity=0, interactive=False)
            call_command("runserver", "127.0.0.1:8768", use_reloader=False, use_static_handler=False)


if __name__ == "__main__":
    main()
