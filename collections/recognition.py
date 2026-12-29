"""Local, resumable PDF recognition. Only the supervisor starts this worker."""
import json
import os
import subprocess
import time
import traceback
import zlib
from collections import Counter

from store import OCR_VERSION, database, free_check, location, pdf_count


def progress():
    with database() as db:
        row = db.execute("""SELECT count(*) AS documents,
            coalesce(sum(r.total),0) AS total,
            coalesce(sum(max(0,r.next-1)),0) AS done,
            coalesce(sum(r.next=0),0) AS checking,
            coalesce(sum(r.error='space'),0) AS paused
            FROM recognition r JOIN docs d ON d.id=r.doc JOIN groups g ON d.grp=g.id
            WHERE g.enabled""").fetchone()
        failed = db.execute("""SELECT d.title,w.page FROM recognized w
            JOIN docs d ON w.doc=d.id JOIN groups g ON d.grp=g.id
            WHERE g.enabled AND w.error<>'' ORDER BY w.doc,w.page LIMIT 6""")
        return dict(row, failed=[dict(x) for x in failed])


def batch(doc, digest, first, last, promote=False):
    with database() as db:
        if promote:
            db.execute("""UPDATE recognition SET priority=2 WHERE doc=? AND digest=?
                       AND next<=total AND priority<2""", (doc, digest))
        job = db.execute('SELECT * FROM recognition WHERE doc=? AND digest=?', (doc, digest)).fetchone()
        if not job:
            raise ValueError('Edition changed. Reload this document.')
        rows = db.execute("""SELECT page,words,error FROM recognized
                             WHERE doc=? AND page BETWEEN ? AND ?""", (doc, first, last))
        pages = {r['page']: json.loads(zlib.decompress(r['words'])) for r in rows if r['words']}
        failed = db.execute("SELECT count(*) FROM recognized WHERE doc=? AND error<>''", (doc,)).fetchone()[0]
        return dict(done=max(0, job['next']-1), total=job['total'], failed=failed,
                    paused=job['error'] == 'space', pages=pages)


def recognize(path, page, body):
    # A page number or short running header is not evidence of a full text layer.
    if sum(c.isalnum() for c in body) >= 80:
        return []
    image = subprocess.check_output(
        ['pdftoppm', '-singlefile', '-f', str(page), '-l', str(page),
         '-scale-to', '2800', '-gray', str(path)], timeout=40, stderr=subprocess.DEVNULL)
    result = subprocess.run(
        ['tesseract', 'stdin', 'stdout', '-l', 'eng', '--dpi', '250', '--psm', '1', 'tsv'],
        input=image, timeout=75, check=True, env={**os.environ, 'OMP_THREAD_LIMIT': '1'},
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    words = []
    existing = Counter(s.casefold() for s in body.split())
    width = height = 0
    for line in result.stdout.decode('utf-8', 'replace').splitlines()[1:]:
        fields = line.split('\t', 11)
        if len(fields) != 12:
            continue
        x, y, w, h = map(int, fields[6:10])
        if fields[0] == '1':
            width, height = w, h
        text = fields[-1].strip()
        if fields[0] != '5' or not text or float(fields[10]) < 30 or not width or not height:
            continue
        if existing[text.casefold()]:
            existing[text.casefold()] -= 1
            continue
        words.append([text, round(x/width, 6), round(y/height, 6), round(w/width, 6), round(h/height, 6)])
    return words


def choose(oldest=False):
    with database() as db:
        # Occasionally pick the oldest job even with a steady stream of arrivals.
        order = '' if oldest else 'r.priority DESC,'
        return db.execute(f"""SELECT d.*,r.next,r.total,r.attempts,r.version,
            (SELECT body FROM pages WHERE doc=d.id AND page=r.next) AS body
            FROM recognition r JOIN docs d ON d.id=r.doc AND r.digest=d.digest
            JOIN groups g ON d.grp=g.id
            WHERE g.enabled AND r.next<=r.total AND r.due<=?
            ORDER BY {order} r.touched, d.id LIMIT 1""", (int(time.time()),)).fetchone()


def process(job):
    doc, number = job['id'], job['next']
    path = location(job)
    words, count, error = [], job['total'], ''
    try:
        free_check(16 << 20)
    except ValueError:
        error = 'space'
    if not error:
        try:
            if number == 0:
                count = pdf_count(path)
            else:
                words = recognize(path, number, job['body'] or '')
        except (OSError, subprocess.SubprocessError, ValueError):
            error = 'failed'

    # Never hold a write transaction during rendering. A new publication, rollback
    # or disabled group may have invalidated this unit of work in the meantime.
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        current = db.execute("""SELECT r.doc FROM recognition r JOIN docs d ON r.doc=d.id
            JOIN groups g ON d.grp=g.id WHERE g.enabled AND r.doc=? AND r.next=?
            AND r.digest=? AND d.digest=r.digest AND r.version=?""",
            (doc, number, job['digest'], OCR_VERSION)).fetchone()
        if not current:
            return
        if error == 'space' or (error and job['attempts'] < 2):
            db.execute("""UPDATE recognition SET error=?,attempts=attempts+?,due=? WHERE doc=?""",
                       (error, int(error != 'space'), int(time.time()) + (60 if error == 'space' else 10), doc))
            return
        if number == 0:
            # Migrate older indexes without changing original files or their IDs.
            known = db.execute('SELECT count(*) FROM pages WHERE doc=?', (doc,)).fetchone()[0]
            if error:
                count = known
            for n in range(known + 1, count + 1):
                row = db.execute("INSERT INTO pages(doc,page,body) VALUES(?,?,'')", (doc, n)).lastrowid
                db.execute("""INSERT INTO terms(rowid,title,body)
                            SELECT ?,title||' '||publisher,'' FROM docs WHERE id=?""", (row, doc))
        if words or error:
            data = zlib.compress(json.dumps(words, ensure_ascii=False).encode()) if words else None
            db.execute('INSERT OR REPLACE INTO recognized VALUES(?,?,?,?)', (doc, number, data, error))
        if words:
            # Keep the original page body separate for future reprocessing.
            merged = (job['body'] or '') + '\n' + ' '.join(word[0] for word in words)
            db.execute("""UPDATE terms SET body=? WHERE rowid=(
                       SELECT id FROM pages WHERE doc=? AND page=?)""", (merged, doc, number))
        db.execute("""UPDATE recognition SET next=?,total=?,touched=?,attempts=0,due=0,error=''
                      WHERE doc=?""", (number+1, count, time.time_ns(), doc))


def run():
    import resource
    os.nice(10)
    resource.setrlimit(resource.RLIMIT_AS, (640 << 20, 640 << 20))
    completed = 0
    while True:
        try:
            job = choose(oldest=completed % 10 == 9)
            if job:
                process(job)
                completed += 1
                continue
        except Exception:
            traceback.print_exc()
        time.sleep(3)


if __name__ == '__main__':
    run()
