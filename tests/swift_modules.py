"""One cache of compiled system modules for all the Swift checks of a test run.

With an empty one each compilation builds Foundation, SwiftUI and AppKit again: about 45 seconds of processor and 130 MB.
MYNOTES_TEST_SWIFT_MODULES names a folder to keep instead, for example to share it among the parts of a divided run.
"""
import atexit
from functools import lru_cache
import os
import shutil
import tempfile

KEPT = os.environ.get('MYNOTES_TEST_SWIFT_MODULES')


@lru_cache
def module_cache() -> str:
    if KEPT:
        return KEPT
    folder = tempfile.mkdtemp(prefix='mynotes-swift-modules-')
    atexit.register(shutil.rmtree, folder, ignore_errors=True)
    return folder
