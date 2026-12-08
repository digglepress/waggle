"""Single source of truth for the running Waggle version."""

import os
import re

RELEASE_TAG = re.compile(r"v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})")
BUILD_TAG = os.environ.get("WAGGLE_BUILD_VERSION", "")
VERSION = BUILD_TAG[1:] if RELEASE_TAG.fullmatch(BUILD_TAG) else "0.2.0"
