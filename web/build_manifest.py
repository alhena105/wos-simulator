"""Write web/engine_files.json: a content hash for every file the web page loads from this repo.

    {"web":    {"app.js": "<hash>", "profiles.js": "<hash>", "style.css": "<hash>", "worker.js": "<hash>"},
     "engine": {"Base_classes/Fight.py": "<hash>", ...}}   # the files worker.js loads into Pyodide

The page fetches this manifest with cache: 'no-cache' and every other file as `<file>?v=<hash>`,
so after an update the browser cannot mix a cached old file with new ones (static hosts and
`python -m http.server` send no Cache-Control).

Run it after changing, adding or renaming any of these files:
    python web/build_manifest.py
tests/test_web_api.py fails when the manifest is out of date.
"""
import glob
import hashlib
import json
import os

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFEST = os.path.join(REPO_ROOT, 'web', 'engine_files.json')
WEB_FILES = ['app.js', 'profiles.js', 'style.css', 'worker.js']   # relative to web/
ENGINE_PATTERNS = ['web_api.py', 'Base_classes/*.py', 'assets/*.json', 'assets/hero_skills/*.json', 'fighters_data/*.json']


def engine_files(root=REPO_ROOT):
    files = []
    for pattern in ENGINE_PATTERNS:
        files += [os.path.relpath(p, root).replace(os.sep, '/') for p in glob.glob(os.path.join(root, pattern))]
    return sorted(files)


def file_hash(path):
    with open(path, 'rb') as f:
        data = f.read().replace(b'\r\n', b'\n')   # same hash for LF and CRLF (git autocrlf) checkouts
    return hashlib.sha256(data).hexdigest()[:12]


def build(root=REPO_ROOT):
    return {
        'web': {name: file_hash(os.path.join(root, 'web', name)) for name in WEB_FILES},
        'engine': {path: file_hash(os.path.join(root, path)) for path in engine_files(root)},
    }


if __name__ == '__main__':
    manifest = build()
    with open(MANIFEST, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(manifest, f, indent=1)
        f.write('\n')
    print(f"{len(manifest['web'])} web + {len(manifest['engine'])} engine files -> {os.path.relpath(MANIFEST, REPO_ROOT)}")
