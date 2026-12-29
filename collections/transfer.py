"""Export signed managed collections, or explicitly back up personal files separately."""
import argparse
import hashlib
import fcntl
import uuid
import json
import os
import shutil
import tempfile
import time
from pathlib import Path
from zipfile import ZipFile, ZIP_STORED
from nacl.signing import SigningKey, VerifyKey

from sources import INDEX, GROUPS, provenance
from store import (
    writer,
    CACHE,
    database,
    location,
    activate,
    commit_batch,
    bounds_text,
    digest_file,
    free_check,
)


def export(dest, personal=False, key=None, groups=()):
    with database() as db:
        selected = [
            dict(r)
            for r in db.execute('SELECT * FROM docs ORDER BY id')
            if (r['grp'] == 'personal') == personal and (not groups or r['grp'] in groups)
        ]
    rows = [{k: v for k, v in row.items() if k not in ('id', 'previous')} for row in selected]
    for r in rows:
        r.update(provenance(r['source']))
    requested = list(groups or ()) or (
        ['personal'] if personal else [g for g in GROUPS if g != 'personal']
    )
    manifest = json.dumps(
        {
            'format': 1,
            'requested': requested,
            'supplied': sorted({r['grp'] for r in rows}),
            'bytes': sum({r['digest']: r['size'] for r in rows}.values()),
            'personal': personal,
            'created': int(time.time()),
            'entries': rows,
        },
        ensure_ascii=False,
    ).encode()
    if not personal and key is None:
        raise ValueError('Export requires a signing key')
    with ZipFile(dest, 'x', compression=ZIP_STORED, allowZip64=True) as z:
        z.writestr('manifest.json', manifest)
        if not personal:
            z.writestr('manifest.sig', key.sign(manifest).signature)
        seen = set()
        for r in rows:
            if r['digest'] in seen:
                continue
            seen.add(r['digest'])
            z.write(location(r), r['digest'])


def restore(src, personal=False, verify=None):
    batch = 'transfer-' + uuid.uuid4().hex
    with (CACHE / 'install.lock').open('a') as lock:
        if not personal:
            fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            return install(src, personal, verify, batch)
        finally:
            with database() as db:
                db.execute('DELETE FROM prepared WHERE batch=?', (batch,))


def install(src, personal, verify, batch):
    with ZipFile(src) as z:
        if z.getinfo('manifest.json').file_size > 32 << 20:
            raise ValueError('Oversized manifest')
        data = z.read('manifest.json')
        if not personal:
            if not verify or z.getinfo('manifest.sig').file_size != 64:
                raise ValueError('Expected a signed collection')
            verify.verify(data, z.read('manifest.sig'))
        m = json.loads(data)
        if m['format'] != 1 or m['personal'] is not personal:
            raise ValueError('Incompatible backup type')
        entries = m['entries']
        if len({r['key'] for r in entries}) != len(entries):
            raise ValueError('Repeated document key')
        for r in entries:
            if not isinstance(r['title'], str) or not r['title'].strip():
                raise ValueError('Missing document title')
            if personal:
                r.update(source='personal', url='', publisher='Personal library', bounds='')
                if (
                    r['grp'] != 'personal'
                    or r['kind'] not in ('pdf', 'txt')
                    or r['key'] != 'private-' + r['digest']
                ):
                    raise ValueError('Not a personal file')
            elif (
                r['source'] not in INDEX
                or INDEX[r['source']][1] != r['grp']
                or r['key'].startswith('private-')
            ):
                raise ValueError('Unexpected shared source')
            location(r)
            if z.getinfo(r['digest']).file_size != r['size']:
                raise ValueError('Incorrect file size')
            with z.open(r['digest']) as f:
                if hashlib.file_digest(f, 'sha256').hexdigest() != r['digest']:
                    raise ValueError('Corrupt transfer')
        with database() as db:
            active = {r['key']: r for r in db.execute('SELECT * FROM docs')}
        for r in entries:
            old = active.get(r['key'])
            if old and not personal and old['digest'] != r['digest']:
                if (not r['version'] or r['version'] == old['version']) and r['added'] < old['added']:
                    raise ValueError('Older copy skipped')
        pending = [
            r
            for r in entries
            if r['key'] not in active
            or active[r['key']]['digest'] != r['digest']
            or not location(active[r['key']]).is_file()
        ]
        free_check(sum(r['size'] for r in pending))
        for r in pending:
            with tempfile.NamedTemporaryFile(dir=CACHE, delete=False) as f:
                path = Path(f.name)
                with z.open(r['digest']) as stream:
                    shutil.copyfileobj(stream, f)
            try:
                activate(path, r, expected=r['digest'], batch=batch)
            finally:
                path.unlink(missing_ok=True)
        with writer(), database() as db:
            db.execute('BEGIN IMMEDIATE')
            commit_batch(db, batch)
            for r in entries:
                if r['source'] == 'topo' and r.get('bounds'):
                    db.execute(
                        """UPDATE docs SET bounds=? WHERE key=? AND digest=?
                       AND source='topo' AND bounds=''""",
                        (bounds_text(r), r['key'], r['digest']),
                    )
            for r in pending:
                db.execute("DELETE FROM prepared WHERE batch=?", ('sync-' + r['source'],))
                db.execute("UPDATE jobs SET cursor=0,status='waiting',due=0 WHERE id=?", (r['source'],))
        return len(pending)


def split(src, parts, limit):
    parts.mkdir()
    index = []
    with src.open('rb') as f:
        while f.tell() < src.stat().st_size:
            part = parts / f'{len(index):06d}.part'
            with part.open('xb') as out:
                while out.tell() < limit:
                    data = f.read(min(limit - out.tell(), 1 << 20))
                    if not data:
                        break
                    out.write(data)
            index.append([part.stat().st_size, digest_file(part)])
    (parts / 'parts.json').write_text(json.dumps(index))


def join(parts, dest):
    index = json.loads((parts / 'parts.json').read_text())
    free_check(sum(n for n, _ in index))
    with dest.open('xb') as target:
        for i, (size, digest) in enumerate(index):
            p = parts / f'{i:06d}.part'
            if p.stat().st_size != size or digest_file(p) != digest:
                raise ValueError('Missing, mixed or damaged parts')
            with p.open('rb') as f:
                shutil.copyfileobj(f, target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['keygen', 'export', 'import', 'backup', 'restore'])
    parser.add_argument('path', type=Path)
    parser.add_argument('--key', type=Path)
    parser.add_argument('--group', action='append', choices=[g for g in GROUPS if g != 'personal'])
    parser.add_argument('--split-mib', type=int, default=0)
    args = parser.parse_args()
    if args.command == 'keygen':
        k = SigningKey.generate()
        with os.fdopen(os.open(args.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as keyfile:
            keyfile.write(bytes(k))
        with args.path.with_suffix('.pub').open('xb') as pub:
            pub.write(bytes(k.verify_key))
    else:
        with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
            p = args.path
            temp = Path(tmp) / 'combined.zip'
            if args.command in ('export', 'backup'):
                key = SigningKey(args.key.read_bytes()) if args.command == 'export' else None
                if args.split_mib < 0:
                    parser.error('Invalid part size')
                export(temp if args.split_mib else p, args.command == 'backup', key, args.group)
                if args.split_mib:
                    split(temp, p, args.split_mib << 20)
            else:
                if p.is_dir():
                    join(p, temp)
                    p = temp
                verify = VerifyKey(args.key.read_bytes()) if args.command == 'import' else None
                print(restore(p, args.command == 'restore', verify), 'documents installed')
