"""Edit the mounts attached to a service without exposing its stored JSON."""

import re
from pathlib import PurePosixPath

from django import forms

from apps.deployments.forms import StyledForm

MAX_MOUNTS = 16
MOUNT_TYPES = (("volume", "Named volume"), ("bind", "Host bind mount"), ("tmpfs", "Temporary memory"))
NAME = re.compile(r"[a-z0-9][a-z0-9-]{0,35}")
DRIVER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}")


def absolute_path(value):
    path = PurePosixPath(value)
    return path.anchor == "/" and ".." not in path.parts and str(path) == value and value.isprintable()


class MountForm(StyledForm, forms.Form):
    type = forms.ChoiceField(label="Mount type", choices=MOUNT_TYPES, initial="volume",
                             help_text="Use a named volume, host path, or temporary memory.")
    target = forms.CharField(label="Container path", max_length=300, help_text="Absolute path, such as /data.")
    name = forms.CharField(label="Volume name", max_length=36, required=False,
                           help_text="BumbleCD prefixes this name with the service name.")
    driver = forms.CharField(label="Volume driver", max_length=100, required=False,
                             help_text="Leave blank to use Docker’s default driver.")
    source = forms.CharField(label="Host path", max_length=300, required=False,
                             help_text="This path must exist on each eligible Swarm node.")
    size_mb = forms.IntegerField(label="Size (MiB)", required=False, min_value=1, max_value=1048576,
                                 help_text="Optional size limit for the in-memory filesystem.")
    read_only = forms.BooleanField(label="Read-only", required=False,
                                   help_text="Prevent the container from writing to this mount.")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields["read_only"].widget.attrs.pop("class", None)

    def clean_target(self):
        value = self.cleaned_data["target"]
        if not absolute_path(value) or value == "/" or value.startswith("/run/secrets"):
            raise forms.ValidationError("Use an absolute container path outside reserved runtime paths and /.")
        return value

    def clean(self):
        values = super().clean()
        mount_type = values.get("type")
        if mount_type == "volume":
            if not NAME.fullmatch(values.get("name", "")):
                self.add_error("name", "Enter a lowercase volume name, such as app-data.")
            driver = values.get("driver", "")
            if driver and not DRIVER.fullmatch(driver):
                self.add_error("driver", "Enter a Docker volume driver name.")
        elif mount_type == "bind" and not absolute_path(values.get("source", "")):
            self.add_error("source", "Enter an absolute path on the host.")
        return values

    def mount(self):
        values = self.cleaned_data
        mount_type = values["type"]
        mount = {key: values[key] for key in ("type", "target", "read_only")}
        mount["schema"] = 1
        if mount_type == "volume":
            mount["name"] = values["name"]
            if values["driver"]:
                mount["driver"] = values["driver"]
        elif mount_type == "bind":
            mount["source"] = values["source"]
        elif values["size_mb"]:
            mount["size_mb"] = values["size_mb"]
        return mount


class BaseMountFormSet(forms.BaseFormSet):
    deletion_widget = forms.HiddenInput

    def clean(self):
        super().clean()
        if any(self.errors):
            return
        mounts, targets = [], set()
        for form in self.forms:
            if not form.cleaned_data or form.cleaned_data.get("DELETE"):
                continue
            mount = form.mount()
            if mount["target"] in targets:
                form.add_error("target", "Each mount needs a unique container path.")
                continue
            targets.add(mount["target"])
            mounts.append(mount)
        self.mounts = mounts


MountFormSet = forms.formset_factory(
    MountForm, formset=BaseMountFormSet, extra=0, can_delete=True,
    max_num=MAX_MOUNTS, validate_max=True, absolute_max=MAX_MOUNTS * 2,
)


def mount_initial(volumes):
    return [volume if volume.get("schema") == 1 else {
        "type": "volume", "name": volume["name"], "target": volume["target"],
        "read_only": volume.get("read_only", False),
    } for volume in volumes]
