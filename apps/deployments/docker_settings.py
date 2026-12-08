"""Validate Docker build paths and runtime argument overrides."""

import json
import re
import shlex
from pathlib import PurePosixPath

from django import forms

BUILD_FIELDS = ("build_context", "dockerfile", "build_target", "submodule_connections")
RUNTIME_FIELDS = ("container_command", "container_entrypoint", "container_workdir",
                  "container_user", "container_init")
USER = re.compile(r"[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)?")


def relative_path(value):
    path = PurePosixPath(value)
    if (path.is_absolute() or ".." in path.parts or any(char in value for char in "\\:")
            or not value.isprintable()):
        raise ValueError("Enter a relative path inside the repository without parent-directory segments.")
    return str(path)


def runtime_directory(value):
    path = PurePosixPath(value)
    if not path.is_absolute() or path.anchor != "/" or ".." in path.parts or not value.isprintable():
        raise ValueError("Enter an absolute directory inside the container.")
    return str(path)


class ArgumentField(forms.Field):
    widget = forms.TextInput

    def prepare_value(self, value):
        return json.dumps(value, ensure_ascii=False) if isinstance(value, list) else value

    def to_python(self, value):
        if not value:
            return None
        try:
            if isinstance(value, list):
                args = value
            elif len(value) > 4096:
                raise ValueError
            else:
                args = json.loads(value) if value.lstrip().startswith("[") else shlex.split(value)
            if (not isinstance(args, list) or not all(isinstance(arg, str) and "\0" not in arg for arg in args)
                    or (args and not args[0].strip()) or sum(len(arg) for arg in args) > 4096):
                raise ValueError
            return args or None
        except ValueError:
            raise forms.ValidationError("Enter a quoted command or a JSON array of strings.") from None
