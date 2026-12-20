"""Write web/engine_files.json: the repo files the web worker loads into Pyodide.

Run it after adding or renaming an engine, asset or fighters_data file:
    python web/build_manifest.py
tests/test_web_api.py fails when the manifest is out of date.
"""
import glob
import json
import os

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFEST = os.path.join(REPO_ROOT, 'web', 'engine_files.json')
PATTERNS = ['web_api.py', 'Base_classes/*.py', 'assets/*.json', 'assets/hero_skills/*.json', 'fighters_data/*.json']


def engine_files():
    files = []
    for pattern in PATTERNS:
        files += [os.path.relpath(p, REPO_ROOT).replace(os.sep, '/') for p in glob.glob(os.path.join(REPO_ROOT, pattern))]
    return sorted(files)


if __name__ == '__main__':
    with open(MANIFEST, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(engine_files(), f, indent=1)
        f.write('\n')
    print(f'{len(engine_files())} files -> {os.path.relpath(MANIFEST, REPO_ROOT)}')
