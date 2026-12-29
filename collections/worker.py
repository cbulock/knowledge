"""Single on-host scheduler. Work yields at document boundaries, including map batches."""
import hashlib
import fcntl
import json
import os
import time
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup

from acquire import BATCH, collect, discovery, fetch, normal
from sources import INDEX
from store import CACHE, database, commit_batch, writer, prune_orphans


def claim():
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        auto = os.getenv('SHELF_AUTO', '1') == '1'
        row = db.execute(
            """SELECT j.*,g.days,g.states FROM jobs j JOIN groups g ON g.id=j.grp
           WHERE g.enabled AND j.enabled AND (j.status IN ('queued','pending') OR (? AND g.days>0 AND j.due<=?))
           ORDER BY j.status='queued' DESC, j.due, j.rowid LIMIT 1""",
            (auto, int(time.time())),
        ).fetchone()
        if row:
            db.execute(
                "UPDATE jobs SET status='working',progress='Checking source' WHERE id=?", (row['id'],)
            )
            return dict(row)


def run(job):
    key = job['id']
    source = INDEX[key]
    manifest = CACHE / (key + '.json')
    position = job['cursor']
    now = int(time.time())
    batch = 'sync-' + key

    def status(text):
        with database() as db:
            r = db.execute(
                'SELECT j.enabled,g.enabled,g.states,j.status FROM jobs j JOIN groups g ON g.id=j.grp WHERE j.id=?',
                (key,),
            ).fetchone()
            if not r[0] or not r[1] or (key == 'topo' and r[2] != job['states']) or r[3] != 'working':
                raise InterruptedError('Paused')
            db.execute('UPDATE jobs SET progress=? WHERE id=?', (text, key))

    def save(specs):
        pending = manifest.with_suffix('.new')
        pending.write_text(json.dumps(specs))
        pending.replace(manifest)

    try:
        if position and manifest.exists():
            specs = json.loads(manifest.read_text())
        else:
            position = 0
            specs = list(discovery(source, job['states']))
            minimum = {'canning': 8, 'bikes': 12, 'wellogic': 83, 'climate': 7}.get(key, 1)
            if len(specs) < minimum:
                raise ValueError('Publisher listing missing or incomplete')
            save(specs)
            with database() as db:
                db.execute('DELETE FROM prepared WHERE batch=?', (batch,))
        for _ in range(BATCH):
            if position >= len(specs):
                break
            item = specs[position]
            status(f'{position+1} of {len(specs)} · ' + item['title'])
            if item['kind'] == 'county':
                links = []
                for a in BeautifulSoup(fetch(item['url']), 'html.parser').select('a[href]'):
                    url = urljoin(item['url'], a['href'])
                    if (
                        urlsplit(url).hostname
                        in ('www.michigan.gov', 'www2.dnr.state.mi.us', 'www.dnr.state.mi.us')
                        and '.pdf' in url.lower()
                        and ('lake' in url.lower() or 'maps' in url.lower())
                    ):
                        links.append(
                            dict(
                                url=url,
                                kind='pdf',
                                key='lake-' + hashlib.sha256(urlsplit(url).path.encode()).hexdigest(),
                                title=item['title'] + ' · ' + normal(a.get_text(' ')),
                            )
                        )
                if not links:
                    raise ValueError('No lake maps returned for ' + item['title'])
                specs[position : position + 1] = links
                save(specs)
                continue
            collect(dict(item, source=key, grp=source[1], publisher=source[2]), status, batch)
            position += 1
            with database() as db:
                db.execute(
                    'UPDATE jobs SET cursor=? WHERE id=? AND status=?', (position, key, 'working')
                )
        more = position < len(specs)
        now = int(time.time())
        status('Finishing batch')
        with writer(), database() as db:
            db.execute('BEGIN IMMEDIATE')
            if db.execute('SELECT status FROM jobs WHERE id=?', (key,)).fetchone()[0] != 'working':
                return
            if not more:
                commit_batch(db, batch)
            days = db.execute("SELECT days FROM groups WHERE id=?", (source[1],)).fetchone()[0]
            db.execute(
                """UPDATE jobs SET status=?,cursor=?,checked=?,success=?,due=?,error='',failures=0,progress=?
                        WHERE id=? AND status='working'""",
                (
                    'pending' if more else 'current',
                    position if more else 0,
                    now,
                    job['success'] if more else now,
                    now if more else now + days * 86400,
                    f'{position} of {len(specs)}' if more else '',
                    key,
                ),
            )
    except Exception as exc:
        now = int(time.time())
        delay = min(24 * 3600, 300 * 2 ** min(9, job['failures']))
        # Concentrate retries on changed or missing files without deleting working copies.
        with database() as db:
            db.execute(
                """UPDATE jobs SET checked=?,due=?,error=?,progress='',status='retry',failures=failures+1,cursor=CASE WHEN failures>=3 THEN 0 ELSE cursor END
                      WHERE id=? AND status='working'""",
                (now, now + delay, str(exc)[:240], key),
            )


def loop():
    os.nice(10)
    cleanup_at = 0
    while True:
        try:
            with (CACHE / 'install.lock').open('a') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                if time.time() >= cleanup_at:
                    cleanup_at = time.time() + 86400
                    prune_orphans()
                job = claim()
                if job:
                    run(job)
            if not job:
                time.sleep(4)
        except Exception as e:
            print('Scheduler:', e, flush=True)
            time.sleep(8)


if __name__ == '__main__':
    loop()
