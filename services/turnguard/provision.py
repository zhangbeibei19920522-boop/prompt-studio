"""Build-time only: verify source, acquire fixed public models, seal the image."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile


def extract(archive: Path, lock: dict, root: Path):
    if lock['commit'] != '11b3a634d858ea3e4ae5453600b7463a9e5f793c':
        raise ValueError('source_commit_mismatch')
    if hashlib.sha256(archive.read_bytes()).hexdigest() != lock['archive_sha256']:
        raise ValueError('source_archive_mismatch')
    with tarfile.open(archive, 'r:gz') as source:
        for member in source.getmembers():
            target = (root / member.name).resolve()
            if not target.is_relative_to(root.resolve()) or not (member.isdir() or member.isfile()):
                raise ValueError('invalid_source_archive_member')
        source.extractall(root, filter='data')


def acquire(root):
    sys.path.insert(0, str(root / 'experiments/turnguard/src'))
    from turnguard_lab.model_bundle import load_liteguard_spec, fetch_model_bundle
    from turnguard_lab.efficientat_bundle import load_efficientat_spec, fetch_efficientat_bundle
    from turnguard_semantic_ack.bundle import acquire as semantic_acquire
    configs = root / 'experiments/turnguard/configs'
    cache = root / 'runtime/cache/turnguard/models'
    fetch_model_bundle(load_liteguard_spec(configs / 'liteguard-v0.1.yaml'), cache)
    fetch_efficientat_bundle(load_efficientat_spec(configs / 'efficientat-v0.1.yaml'), cache / 'efficientat-dymn04-as')
    semantic_acquire(root)


def seal(root, lock):
    files = {}
    for relative in ['experiments/turnguard/src', 'experiments/turnguard/configs', 'runtime/cache/turnguard/models']:
        for path in (root / relative).rglob('*'):
            if path.is_file() and '__pycache__' not in path.parts:
                if not path.resolve().is_relative_to(root.resolve()):
                    raise ValueError('bundle_path_escape')
                with path.open('rb') as stream:
                    files[path.relative_to(root).as_posix()] = hashlib.file_digest(stream, 'sha256').hexdigest()
    interpreters = {'acoustic': '/opt/acoustic/bin/python', 'semantic': '/opt/semantic/bin/python'}
    versions = {}
    for lane, python in interpreters.items():
        code = 'import importlib.metadata as m,json; print(json.dumps({d.metadata["Name"].lower():d.version for d in m.distributions()}))'
        versions[lane] = json.loads(subprocess.check_output([python, '-B', '-c', code], text=True))
    manifest = {'source_commit': lock['commit'], 'source_archive_sha256': lock['archive_sha256'],
                'variant': 'native_hybrid_nv3s_final_recovery_v01', 'files': files, 'worker_dependencies': versions}
    (root / 'turnguard-as-bundle.json').write_text(json.dumps(manifest, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['extract', 'acquire', 'seal'])
    parser.add_argument('--root', type=Path, default=Path('/opt/turnguard'))
    args = parser.parse_args()
    here = Path(__file__).parent
    lock = json.loads((here / 'upstream.lock.json').read_text())
    if args.action == 'extract':
        extract(here / 'upstream.tar.gz', lock, args.root)
    elif args.action == 'acquire':
        acquire(args.root)
    else:
        seal(args.root, lock)
