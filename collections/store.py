"""Persistent searchable documents. Only a completed revision can become active."""
import fcntl
import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import subprocess
import tempfile
import time
import zlib
from contextlib import contextmanager
from pathlib import Path

from sources import GROUPS, INDEX

ROOT = Path(os.environ.get('LIBRARY_DIR', '/library')).resolve() / 'shelf'
CACHE = ROOT / 'stage'
OBJECTS = ROOT / 'objects'
PRIVATE = ROOT / 'personal'
LIMIT = 256 << 20


def automatic_downloads():
    return os.getenv('SHELF_AUTO') == '1'


@contextmanager
def database():
    db = sqlite3.connect(ROOT / 'shelf.sqlite', timeout=45)
    db.row_factory = sqlite3.Row
    db.execute('pragma foreign_keys=on')
    db.execute('pragma cache_size=-8192')
    try:
        with db:
            yield db
    finally:
        db.close()


@contextmanager
def writer():
    # A single library can accept an OKP or a new document index at a time.
    with (CACHE / 'publish.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def init():
    for folder in [ROOT, CACHE, OBJECTS, PRIVATE]:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with database() as db:
        db.executescript(
            """
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS groups(id TEXT PRIMARY KEY,enabled INTEGER DEFAULT 1,days INTEGER,states TEXT DEFAULT 'MI');
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,grp TEXT,enabled INTEGER DEFAULT 1,
            due INTEGER DEFAULT 0,checked INTEGER DEFAULT 0,success INTEGER DEFAULT 0,
            status TEXT DEFAULT 'waiting',error TEXT DEFAULT '',progress TEXT DEFAULT '',cursor INTEGER DEFAULT 0);
        CREATE TABLE IF NOT EXISTS docs(id INTEGER PRIMARY KEY,grp TEXT NOT NULL,source TEXT NOT NULL,
            key TEXT UNIQUE NOT NULL,title TEXT NOT NULL,publisher TEXT,url TEXT,kind TEXT,digest TEXT,
            size INTEGER,version TEXT,added INTEGER,etag TEXT,modified TEXT,previous TEXT,preferred INTEGER DEFAULT 0);
        CREATE INDEX IF NOT EXISTS doc_group ON docs(grp,source);
        CREATE TABLE IF NOT EXISTS pages(id INTEGER PRIMARY KEY,doc INTEGER REFERENCES docs ON DELETE CASCADE,
            page INTEGER,body TEXT);
        CREATE INDEX IF NOT EXISTS by_doc ON pages(doc,page);
        CREATE TABLE IF NOT EXISTS recognition(
            doc INTEGER PRIMARY KEY REFERENCES docs ON DELETE CASCADE,
            digest TEXT NOT NULL, version INTEGER NOT NULL, next INTEGER DEFAULT 0,
            total INTEGER DEFAULT 0, priority INTEGER DEFAULT 0, touched INTEGER DEFAULT 0,
            attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0, error TEXT DEFAULT '');
        CREATE TABLE IF NOT EXISTS recognized(
            doc INTEGER REFERENCES recognition ON DELETE CASCADE, page INTEGER,
            words BLOB, error TEXT DEFAULT '', PRIMARY KEY(doc,page));
        CREATE INDEX IF NOT EXISTS recognition_failures ON recognized(doc,page) WHERE error<>'';
        CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(title,body,tokenize='unicode61 remove_diacritics 2');
        CREATE TRIGGER IF NOT EXISTS unindex_page BEFORE DELETE ON pages BEGIN
            DELETE FROM terms WHERE rowid=OLD.id;
        END;
        CREATE TABLE IF NOT EXISTS prepared(batch TEXT,key TEXT,meta TEXT,body BLOB,PRIMARY KEY(batch,key));
        """
        )
        for table, column, definition in [
            ('docs', 'bounds', "TEXT DEFAULT ''"),
            ('jobs', 'failures', 'INTEGER DEFAULT 0'),
        ]:
            if column not in {r['name'] for r in db.execute('pragma table_info(' + table + ')')}:
                db.execute(f'ALTER TABLE {table} ADD COLUMN {column} {definition}')
        db.executemany(
            'INSERT OR IGNORE INTO groups(id,days) VALUES(?,?)', [(k, v[1]) for k, v in GROUPS.items()]
        )
        db.executemany(
            'INSERT OR IGNORE INTO jobs(id,grp) VALUES(?,?)', [(k, v[1]) for k, v in INDEX.items()]
        )
        db.execute("UPDATE jobs SET status='queued' WHERE status='working'")
        for row in db.execute('SELECT id FROM jobs').fetchall():
            if row[0] not in INDEX:
                db.execute('UPDATE jobs SET enabled=0 WHERE id=?', (row[0],))
        db.execute("DELETE FROM prepared WHERE batch LIKE 'transfer-%'")
        # Do not let an old OCR index outlive the word positions used to highlight it.
        db.execute("""UPDATE terms SET body=(SELECT body FROM pages WHERE id=terms.rowid)
                    WHERE rowid IN (SELECT p.id FROM pages p JOIN recognized w
                    ON w.doc=p.doc AND w.page=p.page JOIN recognition r ON r.doc=w.doc
                    WHERE r.version<>?)""", (OCR_VERSION,))
        db.execute("DELETE FROM recognition WHERE version<>?", (OCR_VERSION,))
        db.execute("""INSERT OR IGNORE INTO recognition(doc,digest,version,priority)
                      SELECT id,digest,?,CASE WHEN source='topo' THEN -1 ELSE 0 END
                      FROM docs WHERE kind='pdf'""", (OCR_VERSION,))


def free_check(size):
    reserve = max(64 << 20, int(os.environ.get('SHELF_RESERVE_BYTES', 1 << 30)))
    missing = size + reserve - shutil.disk_usage(ROOT).free
    if size < 0 or missing > 0:
        raise ValueError(
            f'Need {max(1, -(-missing // 1048576))} MiB more free. Previous edition retained.'
        )


def location(row):
    digest = row['digest']
    if row['kind'] not in ('json', 'pdf', 'txt', 'zim', 'zip') or not re.fullmatch(
        '[a-f0-9]{64}', digest
    ):
        raise ValueError('Invalid file identity')
    return (PRIVATE if row['grp'] == 'personal' else OBJECTS) / (digest + '.' + row['kind'])


def digest_file(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


OCR_VERSION = 1


def pdf_count(path):
    info = subprocess.check_output(['pdfinfo', str(path)], stderr=subprocess.DEVNULL, timeout=30)
    count = re.search(rb'^Pages:\s+(\d+)', info, re.M)
    if not count or not 1 <= int(count[1]) <= 25000:
        raise ValueError('Invalid PDF page count')
    return int(count[1])


def pdf_pages(path):
    with path.open('rb') as f:
        if not f.read(1024).lstrip().startswith(b'%PDF-'):
            raise ValueError('Publisher did not return a PDF')
    with tempfile.TemporaryFile(dir=CACHE) as output:
        subprocess.run(
            ['pdftotext', '-layout', '-enc', 'UTF-8', str(path), '-'],
            stdout=output,
            stderr=subprocess.DEVNULL,
            timeout=150,
            check=True,
        )
        if output.tell() > 64 << 20:
            raise ValueError('Extracted text exceeds the page index limit')
        output.seek(0)
        # Only the final delimiter is structural. Earlier empty pages are real.
        parts = output.read().decode('utf-8', 'replace').removesuffix('\f').split('\f')
        for i in range(pdf_count(path)):
            yield parts[i].strip() if i < len(parts) else ''


def read_pages(path, kind):
    if kind == 'pdf':
        return list(pdf_pages(path))
    if kind == 'zim':
        from libzim.reader import Archive

        book = Archive(str(path))
        if not book.has_main_entry or not book.entry_count or not book.has_checksum or not book.check():
            raise ValueError('Invalid or incomplete ZIM archive')
        return [
            'Full text'
            if book.has_fulltext_index
            else 'Title search'
            if book.has_title_index
            else 'Browse only'
        ]
    if kind == 'zip':
        from zipfile import ZipFile

        with ZipFile(path) as z:
            if sum(i.file_size for i in z.infolist()) > 2 << 30 or z.testzip():
                raise ValueError('Invalid county data archive')
            return ['\n'.join(z.namelist())]
    if kind not in ('txt', 'json') or path.stat().st_size > 32 << 20:
        raise ValueError('Unsupported document')
    text = path.read_text('utf-8-sig')
    if kind == 'json':
        parts = json.loads(text)
        return [p['text'] for p in parts]
    if not text.strip() or '\x00' in text:
        raise ValueError('No readable text')
    return [text]


def activate(path, meta, *, restore=False, expected=None, batch=None):
    """Never mutate a live file. Switch its page index and pointer in one transaction."""
    digest = digest_file(path)
    if expected and expected != digest:
        raise ValueError('File checksum mismatch')
    key = meta['key'] if meta['grp'] != 'personal' or restore else 'private-' + digest
    with database() as db:
        existing = db.execute('SELECT * FROM docs WHERE key=?', (key,)).fetchone()
        if existing and existing['digest'] == digest and location(existing).is_file():
            if meta.get('bounds'):
                db.execute('UPDATE docs SET bounds=? WHERE key=?', (bounds_text(meta), key))
            return existing['id']
    pages = read_pages(path, meta['kind'])
    if not pages or len(pages) > 25000:
        raise ValueError('Invalid page count')
    item = {
        k: meta.get(k, '')
        for k in ('grp', 'source', 'title', 'publisher', 'url', 'kind', 'version', 'etag', 'modified')
    }
    item.update(
        bounds=bounds_text(meta),
        key=key,
        digest=digest,
        size=path.stat().st_size,
        added=int(time.time()),
    )
    if item['grp'] == 'personal':
        item.update(
            preferred=int(bool(meta.get('preferred'))),
            source='personal',
            publisher='Personal library',
            url='',
        )
    target = location(item)
    if not target.exists() or digest_file(target) != digest:
        with path.open('rb') as f:
            os.fsync(f.fileno())
        os.replace(path, target)
    with writer(), database() as db:
        db.execute('BEGIN IMMEDIATE')
        if batch:
            body = zlib.compress(json.dumps(pages, ensure_ascii=False).encode())
            db.execute(
                'INSERT OR REPLACE INTO prepared VALUES(?,?,?,?)', (batch, key, json.dumps(item), body)
            )
            return None
        return publish(db, item, pages, restore)


def bounds_text(meta):
    bounds = meta.get('bounds', '')
    if not bounds:
        return ''
    if isinstance(bounds, str):
        bounds = json.loads(bounds)
    if len(bounds) != 4 or any(not -180 <= float(v) <= 180 for v in bounds):
        raise ValueError('Invalid map extent')
    return json.dumps(list(map(float, bounds)))


def publish(db, item, pages, restore=False):
    key, digest = item['key'], item['digest']
    old = db.execute('SELECT * FROM docs WHERE key=?', (key,)).fetchone()
    if old and old['source'] != item['source']:
        raise ValueError('Source identity conflict')
    if old and not restore and item['version'] and old['version'] and old['version'] > item['version']:
        raise ValueError('Older edition skipped')
    if old and old['digest'] == digest:
        if item['bounds']:
            db.execute('UPDATE docs SET bounds=? WHERE id=?', (item['bounds'], old['id']))
        return old['id']
    if old and old['grp'] == 'personal':
        raise ValueError('Personal document conflict')
    if old:
        item['previous'] = json.dumps({k: v for k, v in dict(old).items() if k != 'previous'})
    fields = list(item)
    sql = (
        'INSERT INTO docs ('
        + ','.join(fields)
        + ') VALUES ('
        + ','.join(':' + k for k in fields)
        + ') ON CONFLICT(key) DO UPDATE SET '
        + ','.join(k + '=excluded.' + k for k in fields)
        + ' RETURNING id'
    )
    doc = db.execute(sql, item).fetchone()[0]
    db.execute('DELETE FROM pages WHERE doc=?', (doc,))
    db.execute('DELETE FROM recognition WHERE doc=?', (doc,))
    if item['kind'] == 'pdf':
        db.execute("""INSERT INTO recognition(doc,digest,version,next,total,priority)
                      VALUES(?,?,?,1,?,?)""",
                   (doc, digest, OCR_VERSION, len(pages), -1 if item['source'] == 'topo' else 1))
    for n, body in enumerate(pages, 1):
        row = db.execute('INSERT INTO pages(doc,page,body) VALUES(?,?,?)', (doc, n, body)).lastrowid
        db.execute(
            'INSERT INTO terms(rowid,title,body) VALUES(?,?,?)',
            (row, item['title'] + ' ' + item['publisher'], body),
        )
    if not db.execute('SELECT rowid FROM terms WHERE rowid=?', (row,)).fetchone():
        raise ValueError('Index verification failed')
    return doc


def commit_batch(db, batch):
    # Stage across worker restarts. Only one page set is expanded in memory at a time.
    for row in db.execute('SELECT meta,body FROM prepared WHERE batch=? ORDER BY rowid', (batch,)):
        item = json.loads(row['meta'])
        if location(item).stat().st_size != item['size']:
            raise ValueError('Incomplete staged file')
        doc = publish(db, item, json.loads(zlib.decompress(row['body'])))
        if item['grp'] == 'personal':
            db.execute('UPDATE docs SET preferred=? WHERE id=?', (item.get('preferred', 0), doc))
    db.execute('DELETE FROM prepared WHERE batch=?', (batch,))


def neighbors(doc):
    west, south, east, north = json.loads(doc['bounds'])
    with database() as db:
        return [
            dict(r)
            for r in db.execute(
                """
          SELECT id,title FROM docs WHERE source='topo' AND id<>? AND bounds<>''
          AND json_extract(nullif(bounds,''),'$[0]')<=? AND json_extract(nullif(bounds,''),'$[2]')>=?
          AND json_extract(nullif(bounds,''),'$[1]')<=? AND json_extract(nullif(bounds,''),'$[3]')>=?
          ORDER BY title LIMIT 16""",
                (doc['id'], east, west, north, south),
            )
        ]


def rollback(doc):
    with database() as db:
        row = db.execute('SELECT previous FROM docs WHERE id=?', (doc,)).fetchone()
        if not row or not row[0]:
            raise ValueError('No previous edition available')
        meta = json.loads(row[0])
    return activate(location(meta), meta, restore=True, expected=meta['digest'])


def prune_orphans():
    """Under the install lock, reclaim only superseded public files after a grace period."""
    with writer(), database() as db:
        keep = set()
        for row in db.execute("SELECT * FROM docs WHERE grp!='personal'"):
            keep.add(location(row))
            if row['previous']:
                keep.add(location(json.loads(row['previous'])))
        for row in db.execute('SELECT meta FROM prepared'):
            keep.add(location(json.loads(row['meta'])))
        before = time.time() - 7 * 86400
        for path in OBJECTS.iterdir():
            if path in keep or not re.fullmatch(r'[0-9a-f]{64}\.(pdf|txt|json|zip|zim)', path.name):
                continue
            if path.is_file() and path.stat().st_mtime < before:
                path.unlink()


def document(doc):
    with database() as db:
        row = db.execute(
            """SELECT d.*,count(p.id) pages, max(length(trim(p.body))) AS searchable
            FROM docs d JOIN groups g ON g.id=d.grp JOIN pages p ON p.doc=d.id
            WHERE d.id=? AND g.enabled GROUP BY d.id""",
            (doc,),
        ).fetchone()
        if not row:
            raise ValueError('Document unavailable')
        return dict(row)


def label(doc, title, preferred):
    title = title.strip()
    if not 0 < len(title) <= 260:
        raise ValueError('Provide a title or model number')
    with database() as db:
        if not db.execute(
            "UPDATE docs SET title=?,preferred=? WHERE id=? AND grp='personal'",
            (title, int(bool(preferred)), doc),
        ).rowcount:
            raise ValueError('Personal document not found')
        db.execute(
            'UPDATE terms SET title=? WHERE rowid IN (SELECT id FROM pages WHERE doc=?)', (title, doc)
        )


def catalog(inventory=False):
    with database() as db:
        groups = {
            r['id']: dict(r, name=GROUPS[r['id']][0], jobs=[], books=[], count=0, size=0)
            for r in db.execute('SELECT * FROM groups')
            if r['id'] in GROUPS
        }
        for r in db.execute('SELECT grp,COUNT(*) n,SUM(size) size FROM docs GROUP BY grp'):
            groups[r['grp']].update(count=r['n'], size=r['size'])
        for r in db.execute("SELECT id,grp,source,title,version FROM docs WHERE kind='zim' ORDER BY title"):
            groups[r['grp']]['books'].append(dict(r))
        for r in db.execute(
            """SELECT j.*,coalesce(s.n,0) AS installed FROM jobs j
             LEFT JOIN (SELECT source,COUNT(*) n FROM docs GROUP BY source) s ON j.id=s.source"""
        ):
            if r['id'] in INDEX:
                src = INDEX[r['id']]
                groups[r['grp']]['jobs'].append(dict(r, title=src[3], publisher=src[2], url=src[5]))
        # Only management needs a per-document disk check. Keep normal browsing
        # and progress polls independent of the number of files on the server.
        if inventory:
            for group in groups.values():
                group['files'] = []
            for r in db.execute(
                'SELECT id,grp,source,title,kind,digest,size FROM docs ORDER BY title COLLATE NOCASE,id'
            ):
                try:
                    info = location(r).stat()
                    available = stat.S_ISREG(info.st_mode) and info.st_size == r['size']
                except (OSError, ValueError):
                    available = False
                groups[r['grp']]['files'].append(dict(
                    id=r['id'], source=r['source'], kind=r['kind'], size=r['size'],
                    title=display_title(r['source'], r['title']), available=available,
                ))
        return list(groups.values())


def filename(title):
    # A publisher's link label can be followed by a path inside a ZIP.
    return title.rsplit(' · ', 1)[-1].replace('\\', '/').rsplit('/', 1)[-1]


def display_title(source, title):
    """Keep publisher metadata searchable without showing release paths as headings."""
    if source == 'personal' or not title.lower().endswith(('.pdf', '.txt', '.zip')):
        return title
    stem = filename(title).rsplit('.', 1)[0]
    if source == 'bleeding':
        # These print files encode the trim size and bleed option in the release name.
        match = re.fullmatch(
            r'(?:\d+_TR_)?STB_(Handout|Poster)_(\d+)x(\d+)(?:_ACSlogo)?'
            r'(?:_v\d+[a-z]?)?_Release(?:_(Crops_Bleeds|withbleeds|NoCrops_NoBleed))?',
            stem, re.I,
        )
        if match:
            kind, width, height, variant = match.groups()
            bleed = ' (with bleed)' if (variant or '').lower() in ('crops_bleeds', 'withbleeds') else ''
            return f'Stop the Bleed {kind.lower()} · {width} × {height} in{bleed}'

    # Preserve unfamiliar filenames' model numbers, language, and edition details.
    label = re.sub(r'[_\s]+', ' ', stem).strip()
    if not label:
        return title
    parts = title.split(' · ')[:-1]
    parts = [p for p in parts if not p.lower().startswith('download ')]
    if not parts or parts[-1].casefold() != label.casefold():
        parts.append(label)
    return ' · '.join(parts)


def search(q, group='', letter='', limit=21, offset=0):
    values = []
    group, _, source = group.partition(':')
    columns = (
        "d.id,display_title(d.source,d.title) AS title,d.grp,d.kind,d.publisher,"
        "d.added,d.size,d.version,d.preferred,d.digest,"
        "CASE WHEN d.kind='pdf' THEN (SELECT max(page) FROM pages WHERE doc=d.id) END AS pages"
    )
    scope = ' FROM docs d JOIN groups g ON d.grp=g.id WHERE g.enabled'
    if group:
        scope += ' AND d.grp=?'
        values.append(group)
    if source:
        scope += ' AND d.source=?'
        values.append(source)
    with database() as db:
        db.create_function('display_title', 2, display_title, deterministic=True)
        if not q:
            # The combined Directory is a title index. Wikipedia has its own
            # shortcut and index, and stays searchable from the global search.
            if not group:
                scope += " AND d.source NOT IN ('simple-archive','wikipedia')"
            if letter:
                scope += " AND display_title(d.source,d.title) LIKE ?"
                values.append(letter + '%')
            return [
                dict(r, page=None if r['kind'] == 'pdf' else 1, snippet='', rank=0)
                for r in db.execute(
                    "SELECT "
                    + columns
                    + scope
                    + " ORDER BY title COLLATE NOCASE,d.id LIMIT ? OFFSET ?",
                    [*values, limit, offset],
                )
            ]
        serial = re.fullmatch(r'(?:EU2200i\s+)?EAMT[\s-]*(\d{7})', q, re.I)
        if serial:
            candidates = db.execute(
                'SELECT ' + columns + scope + " AND d.source LIKE 'generator-%'", values
            )
            matches = []
            for row in candidates:
                numbers = re.search(r'EAMT (\d+)–(\d+)', row['title'])
                if numbers and int(numbers[1]) <= int(serial[1]) <= int(numbers[2]):
                    matches.append(
                        dict(
                            row,
                            page=1,
                            rank=0,
                            snippet='Confirm the model type and manufacturing date on the equipment.',
                        )
                    )
            return matches[offset : offset + limit]
        coords = re.fullmatch(r'([+-]?\d{1,2}(?:\.\d+)?)\s*,\s*([+-]?\d{1,3}(?:\.\d+)?)', q)
        if coords:
            lat, lon = map(float, coords.groups())
            return [
                dict(r, page=1, snippet='US Topo · ' + q, rank=0)
                for r in db.execute(
                    'SELECT '
                    + columns
                    + scope
                    + """ AND source='topo' AND bounds<>''
                AND ? BETWEEN json_extract(nullif(bounds,''),'$[0]') AND json_extract(nullif(bounds,''),'$[2]')
                AND ? BETWEEN json_extract(nullif(bounds,''),'$[1]') AND json_extract(nullif(bounds,''),'$[3]')
                ORDER BY d.title LIMIT ? OFFSET ?""",
                    [*values, lon, lat, limit, offset],
                )
            ]
        tokens = re.findall(r'\w+', q)[:12]
        if not tokens:
            return []
        # Take the best matching page for each document, retaining its exact page number.
        sql = (
            """WITH matches AS MATERIALIZED (
          SELECT rowid,rank,snippet(terms,1,'','','…',22) snippet FROM terms
          WHERE terms MATCH ? ORDER BY rank)
          SELECT """
            + columns
            + """,p.page,m.snippet,min(m.rank) rank FROM docs d
          JOIN groups g ON g.id=d.grp JOIN pages p ON p.doc=d.id JOIN matches m ON m.rowid=p.id
          WHERE g.enabled """
            + (' AND d.grp=?' if group else '')
            + (' AND d.source=?' if source else '')
            + """
          GROUP BY d.id ORDER BY d.preferred DESC,rank,d.title LIMIT ? OFFSET ?"""
        )
        return [
            dict(r)
            for r in db.execute(
                sql, [' AND '.join('"' + t + '"' for t in tokens), *values, limit, offset]
            )
        ]
