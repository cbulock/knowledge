"""Internal document service, with the Go reader as the only public API."""
import json
import re
import recognition
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlsplit, parse_qs, quote

from sources import GROUPS, INDEX, STATES, provenance
import wiki
from store import (
    CACHE,
    ROOT,
    LIMIT,
    automatic_downloads,
    database,
    init,
    catalog,
    document,
    display_title,
    filename,
    activate,
    location,
    search,
    free_check,
    rollback,
    label,
    neighbors,
)
from pathlib import Path

ROOT_APP = Path(__file__).resolve().parent
render_slots = threading.BoundedSemaphore(2)
ARCHIVE_PORT = int(os.environ.get('ARCHIVE_PUBLIC_PORT', '8081'))


def archives(group=''):
    group, _, source = group.partition(':')
    with database() as db:
        return list(
            db.execute(
                """SELECT d.* FROM docs d JOIN groups g ON g.id=d.grp
           WHERE kind='zim' AND g.enabled AND (?='' OR d.grp=?) AND (?='' OR d.source=?) ORDER BY d.id""",
                (group, group, source, source),
            )
        )


def archived(q, group, limit):
    from libzim import Query, Searcher, SuggestionSearcher

    hits = []
    for row in archives(group):
        if row['source'] == 'maps':
            continue
        try:
            book = wiki.archive(location(row))
            exact = wiki.exact(book, q) if wiki.is_wiki(row) else None
            if exact:
                hits.append(wiki.hit(row, exact))
            full = book.has_fulltext_index
            if full:
                found = Searcher(book).search(Query().set_query(q))
            elif book.has_title_index:
                found = SuggestionSearcher(book).suggest(q)
            else:
                continue
            for path in found.getResults(0, limit):
                entry = book.get_entry_by_path(path)
                if not exact or entry.path != exact.path:
                    hits.append(wiki.hit(row, entry, row['title'] + (' · Full text' if full else ' · Title only')))
        except Exception as e:
            print('Archive search unavailable', row['source'], e, flush=True)
    return hits


archive_slots = threading.BoundedSemaphore(2)


def archive_search(q, group, limit):
    # Slow or damaged indexes must not prevent the normal document results.
    if not archive_slots.acquire(blocking=False):
        return []
    done = threading.Event()
    hits = []

    def run():
        try:
            hits.extend(archived(q, group, limit))
        finally:
            archive_slots.release()
            done.set()

    threading.Thread(target=run, daemon=True).start()
    done.wait(2)
    return list(hits)


def configure(body):
    group = body['group']
    if group not in GROUPS:
        raise ValueError('Unknown collection')
    with database() as db:
        if 'source' in body:
            key = body['source']
            if key not in INDEX or INDEX[key][1] != group:
                raise ValueError('Unknown source')
            if 'enabled' in body:
                db.execute(
                    "UPDATE jobs SET enabled=?,status='waiting',due=0 WHERE id=?",
                    (bool(body['enabled']), key),
                )
            if body.get('refresh'):
                db.execute(
                    "UPDATE jobs SET status='queued',due=0 WHERE id=? AND status!='working'", (key,)
                )
            return
        if 'states' in body:
            states = sorted(set(body['states']))
            if not states or not set(states) <= set(STATES) or group != 'navigation':
                raise ValueError('Select at least one state')
            db.execute("UPDATE groups SET states=? WHERE id=?", (','.join(states), group))
            db.execute("UPDATE jobs SET status='waiting',cursor=0,due=0 WHERE id='topo'")
        if 'enabled' in body:
            db.execute('UPDATE groups SET enabled=? WHERE id=?', (int(bool(body['enabled'])), group))
            if not body['enabled']:
                db.execute(
                    "UPDATE jobs SET status='waiting' WHERE grp=? AND status IN ('working','pending','queued')",
                    (group,),
                )
        if 'days' in body:
            days = int(body['days'])
            if not 0 <= days <= 365 or group == 'personal':
                raise ValueError('Invalid frequency')
            db.execute('UPDATE groups SET days=? WHERE id=?', (days, group))
            db.execute(
                """UPDATE jobs SET due=CASE WHEN cursor>0 THEN 0 ELSE success+? END,
                       status=CASE WHEN ?=0 AND status IN ('working','pending','queued') THEN 'waiting' ELSE status END WHERE grp=?""",
                (86400 * days, days, group),
            )
        if body.get('refresh'):
            db.execute(
                "UPDATE jobs SET status='queued',due=0 WHERE grp=? AND enabled AND status!='working'",
                (group,),
            )


def info(inventory=False):
    return dict(
        ocr=recognition.progress(),
        groups=catalog(inventory),
        states=STATES,
        archivePort=ARCHIVE_PORT,
        auto=automatic_downloads(),
    )


def results(args):
    q = args.get('q', '').strip()[:300]
    grp = args.get('group', '')
    limit = max(1, min(1001, int(args.get('limit', '21'))))
    offset = max(0, int(args.get('offset', '0')))
    if not q and grp.partition(':')[2] in wiki.SOURCES:
        rows = archives(grp)
        return wiki.directory(rows[0], args.get('letter', ''), offset, limit) if rows else []
    hits = search(q, grp, args.get('letter', '')[:1], limit, offset)
    if q and not offset and grp.partition(':')[0] in ('', 'navigation', 'archives', 'reference'):
        hits.extend(archive_search(q, grp, limit))
    return hits


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, data, code=200, kind='application/json', name=None):
        if isinstance(data, Path):
            length = data.stat().st_size
        else:
            if kind == 'application/json':
                data = json.dumps(data).encode()
            length = len(data)
        self.send_response(code)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(length))
        self.send_header('Cache-Control', 'private, no-store')
        if name:
            self.send_header(
                'Content-Disposition', "attachment; filename*=UTF-8''" + quote(name, safe='')
            )
        self.end_headers()
        if isinstance(data, Path):
            import shutil

            with data.open('rb') as src:
                shutil.copyfileobj(src, self.wfile)
        else:
            self.wfile.write(data)

    def pdf_stream(self, path):
        with path.open('rb') as src:
            size = os.fstat(src.fileno()).st_size
            start, end = 0, size - 1
            requested = self.headers.get('Range')
            if requested is not None:
                match = re.fullmatch(r'bytes=(\d{0,18})-(\d{0,18})', requested)
                if match and match[1]:
                    start = int(match[1])
                    if match[2]:
                        end = min(end, int(match[2]))
                elif match and match[2]:
                    start = max(0, size - int(match[2]))
                else:
                    start = size
                if start > end:
                    self.send_response(416)
                    self.send_header('Content-Range', f'bytes */{size}')
                    self.send_header('Content-Length', '0')
                    self.end_headers()
                    return
            self.send_response(206 if requested else 200)
            self.send_header('Content-Type', 'application/pdf')
            self.send_header('Content-Disposition', 'attachment')
            self.send_header('Cache-Control', 'private, no-store')
            self.send_header('Accept-Ranges', 'bytes')
            if requested:
                self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
            remaining = end - start + 1
            self.send_header('Content-Length', str(remaining))
            self.end_headers()
            src.seek(start)
            while remaining:
                block = src.read(min(remaining, 65536))
                if not block:
                    break
                self.wfile.write(block)
                remaining -= len(block)

    def upload(self, n, args, backup=False):
        if n <= 0 or (not backup and n > LIMIT):
            raise ValueError('Choose a PDF or text file up to 256 MiB')
        free_check(n * 2)
        title = args.get('title', '').strip()[:260]
        kind = args.get('kind', '')
        if not backup and (not title or kind not in ('txt', 'pdf')):
            raise ValueError('Missing title or unsupported document')
        with tempfile.NamedTemporaryFile(dir=CACHE, delete=False) as f:
            path = Path(f.name)
            try:
                while n:
                    chunk = self.rfile.read(min(n, 1 << 20))
                    if not chunk:
                        raise ValueError('Incomplete upload')
                    f.write(chunk)
                    n -= len(chunk)
                f.flush()
                if backup:
                    from transfer import restore

                    return dict(count=restore(path, True))
                return dict(
                    id=activate(
                        path,
                        dict(
                            grp='personal',
                            source='personal',
                            title=title,
                            publisher='Personal library',
                            kind=kind,
                        ),
                    )
                )
            finally:
                path.unlink(missing_ok=True)

    def request_data(self):
        url = urlsplit(self.path)
        route = url.path.removeprefix('/api/shelf/')
        args = {k: v[0] for k, v in parse_qs(url.query).items()}
        if self.command == 'POST':
            n = int(self.headers.get('Content-Length', '0'))
            if route in ('upload', 'restore'):
                return self.reply(self.upload(n, args, route == 'restore'))
            if not 0 < n <= 65536:
                raise ValueError('Invalid request size')
            body = json.loads(self.rfile.read(n))
            if route == 'settings':
                configure(body)
            elif route == 'label':
                label(int(body['id']), body['title'], body.get('preferred'))
            elif route == 'rollback':
                rollback(int(body['id']))
            else:
                raise ValueError('Unsupported action')
            return self.reply(info(args.get('inventory') == '1'))
        if route == 'groups':
            return self.reply(info(args.get('inventory') == '1'))
        if route == 'search':
            return self.reply(results(args))
        if route == 'wiki-random':
            from random import choice

            books = [r for r in archives(args.get('group', 'reference')) if wiki.is_wiki(r)]
            if not books:
                raise ValueError('No Wikipedia or Wiktionary editions available.')
            return self.reply(wiki.directory(choice(books), '', 0, 1, random=True)[0])
        if route == 'wiki-image':
            data, kind = wiki.image(document(int(args['id'])), args)
            return self.reply(data, kind=kind)
        if route == 'backup':
            from transfer import export

            with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
                path = Path(tmp) / 'personal.zip'
                export(path, True)
                return self.reply(path, kind='application/zip', name='household-manuals.zip')
        if route in ('pdf', 'ocr'):
            with database() as db:
                row = db.execute("""SELECT d.* FROM docs d JOIN groups g ON d.grp=g.id
                            WHERE g.enabled AND d.kind='pdf' AND d.id=? AND d.digest=?""",
                            (int(args['id']), args.get('digest'))).fetchone()
            if not row:
                raise ValueError('Document unavailable or edition changed. Reload this document.')
            if route == 'pdf':
                return self.pdf_stream(location(row))
            first = max(1, int(args.get('page', '1')))
            last = first + max(1, min(16, int(args.get('limit', '1')))) - 1
            return self.reply(recognition.batch(row['id'], row['digest'], first, last, 'open' in args))
        if route not in ('document', 'file', 'page'):
            return self.reply({'error': 'Not found'}, 404)
        row = document(int(args['id']))
        path = location(row)
        if route == 'file' and row['kind'] in ['pdf', 'zip', 'txt']:
            suffix = '.' + row['kind']
            name = row['title']
            if name.lower().endswith(suffix):
                name = filename(name)
            else:
                name += suffix
            return self.reply(path, kind='application/octet-stream', name=name)
        page = max(1, min(int(args.get('page', '1')), row['pages']))
        if route == 'page' and row['kind'] == 'pdf':
            if args.get('digest') != row['digest']:
                raise ValueError('Edition changed. Reload this document.')
            width = 2000 if args.get('large') == '1' else 1100
            with render_slots:
                data = subprocess.run(
                    [
                        'pdftoppm',
                        '-singlefile',
                        '-f',
                        str(page),
                        '-l',
                        str(page),
                        '-scale-to',
                        str(width),
                        '-png',
                        str(path),
                    ],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    check=True,
                    timeout=40,
                ).stdout
            return self.reply(data, kind='image/png')
        if route == 'document':
            row['title'] = display_title(row['source'], row['title'])
            with database() as db:
                row['text'] = db.execute(
                    'SELECT body FROM pages WHERE doc=? AND page=?', (row['id'], page)
                ).fetchone()[0]
            row.update(provenance(row['source']))
            row['previous'] = bool(row['previous'])
            if row['kind'] == 'zim' and row['source'] == 'maps':
                row['text'] = 'Browse the local map or search for a place in the atlas.'
            if wiki.is_wiki(row):
                row['article'] = wiki.article(row, args.get('entry', ''))
            row['page'] = page
            if row['bounds']:
                row['neighbors'] = neighbors(row)
                with database() as db:
                    atlas = db.execute("SELECT digest FROM docs WHERE source='maps'").fetchone()
                    if atlas and row['source'] == 'topo':
                        west, south, east, north = json.loads(row['bounds'])
                        row['atlas'] = dict(
                            digest=atlas[0], lat=(south + north) / 2, lon=(west + east) / 2
                        )
            if row['kind'] == 'json':
                blocks = json.loads(path.read_text())
                row['blocks'] = (
                    blocks
                    if row['source'] not in ('nwr', 'codes')
                    else blocks[max(0, page - 1) : page + 19]
                )
            return self.reply(row)
        raise ValueError('Invalid format')

    def do_GET(self):
        try:
            self.request_data()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            self.reply({'error': str(e)[:200]}, 400)

    do_POST = do_GET


def main():
    init()
    server = ThreadingHTTPServer(('127.0.0.1', 8091), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    os.environ['SHELF_ENDPOINT'] = 'http://127.0.0.1:8091'
    reader = subprocess.Popen(['/reader'])
    worker = viewer = ocr = None
    previous = []

    def stop(*_):
        reader.terminate()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        while reader.poll() is None:
            if ocr is None or ocr.poll() is not None:
                ocr = subprocess.Popen([sys.executable, str(ROOT_APP / 'recognition.py')])
            if worker is None or worker.poll() is not None:
                with database() as db:
                    db.execute("UPDATE jobs SET status='queued' WHERE status='working'")
                worker = subprocess.Popen([sys.executable, str(ROOT_APP / 'worker.py')])
            active = [str(location(r)) for r in archives() if location(r).is_file()]
            if active != previous or (viewer and viewer.poll() is not None):
                if viewer:
                    viewer.terminate()
                    viewer.wait(timeout=10)
                viewer = (
                    subprocess.Popen(['kiwix-serve', '-p', '8081', '-b', '-t', '2', *active])
                    if active
                    else None
                )
                previous = active
            time.sleep(2)
    finally:
        for proc in [worker, viewer, reader, ocr]:
            if proc and proc.poll() is None:
                proc.terminate()
        server.shutdown()
    sys.exit(reader.returncode)


if __name__ == '__main__':
    main()
