"""Runs the Node unit tests for web/profiles.js (browser-only profile store). Skipped without Node."""
import os
import shutil
import subprocess

import pytest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = shutil.which('node')


@pytest.mark.skipif(NODE is None, reason='Node.js is not installed')
def test_profiles_js_unit_tests():
    result = subprocess.run([NODE, '--test', os.path.join('tests', 'web', 'profiles.test.js')],
                            cwd=REPO_ROOT, capture_output=True, text=True, encoding='utf-8', timeout=120)
    assert result.returncode == 0, result.stdout + result.stderr
