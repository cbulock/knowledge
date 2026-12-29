"""Read individual entries from installed Wikimedia ZIMs, without extracting a book."""
from functools import lru_cache
from random import randrange
from threading import BoundedSemaphore

from store import location

SOURCES = {'simple-archive', 'wikipedia', 'wiktionary'}
IMAGES = {'image/webp', 'image/jpeg', 'image/png', 'image/gif', 'image/svg+xml', 'image/avif'}
slots = BoundedSemaphore(2)


@lru_cache(maxsize=2)
def archive(path):
    # Object paths contain the edition digest. An update opens a new handle.
    from libzim import Archive

    return Archive(str(path))


def is_wiki(row):
    return row['kind'] == 'zim' and row['source'] in SOURCES


def resolve(book, path):
    if len(path) > 4096 or '\x00' in path or (path and not book.has_entry_by_path(path)):
        raise ValueError('This article is not available in this offline edition.')
    entry = book.get_entry_by_path(path) if path else book.main_entry
    for _ in range(12):
        if not entry.is_redirect:
            return entry
        entry = entry.get_redirect_entry()
    raise ValueError('Unable to resolve this article redirect.')


def article(row, path):
    with slots:
        entry = resolve(archive(location(row)), path)
        item = entry.get_item()
        if item.mimetype != 'text/html' or item.size > 12 << 20:
            raise ValueError('This entry cannot be displayed as an article.')
        # JSON only. The reader strips active content and rewrites links before display.
        return dict(title=entry.title, entry=entry.path, html=bytes(item.content).decode('utf8', 'replace'))


def image(row, args):
    if not is_wiki(row) or args.get('digest') != row['digest']:
        raise ValueError('Edition changed. Reload this article.')
    with slots:
        item = resolve(archive(location(row)), args['entry']).get_item()
        if item.mimetype not in IMAGES or item.size > 16 << 20:
            raise ValueError('Invalid archive image.')
        return bytes(item.content), item.mimetype


def hit(row, entry, snippet=''):
    return dict(id=row['id'], grp=row['grp'], title=entry.title, kind='zim',
                publisher=row['publisher'], digest=row['digest'], entry=entry.path,
                version=row['version'], snippet=snippet or row['title'], page=1)


def exact(book, query):
    name = query.replace(' ', '_')
    for path in dict.fromkeys([name, name[:1].upper() + name[1:]]):
        if book.has_entry_by_path(path):
            entry = resolve(book, path)
            if entry.get_item().mimetype == 'text/html':
                return entry


def directory(row, letter, offset, limit, random=False):
    """Seek the sorted ZIM path index. Keep aliases as browsable entries."""
    if letter and (len(letter) != 1 or letter not in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'):
        raise ValueError('Invalid letter')
    book = archive(location(row))

    def lower_bound(key):
        lo, hi = 0, book.entry_count
        while lo < hi:
            mid = (lo + hi) // 2
            if book._get_entry_by_id(mid).path < key:
                lo = mid + 1
            else:
                hi = mid
        return lo

    # Wikimedia places its media and scripts under _assets_/ and _mw_/.
    # Skip those entire ranges, including on very large editions.
    if letter:
        ranges = [(lower_bound(c), lower_bound(chr(ord(c) + 1))) for c in (letter, letter.lower())]
    else:
        ranges = [(0, lower_bound('_')), (lower_bound('`'), book.entry_count)]
    if random:
        offset = randrange(sum(end - start for start, end in ranges))
    hits = []
    for start, end in ranges:
        if offset >= end - start:
            offset -= end - start
            continue
        for idx in range(start + offset, min(end, start + offset + limit - len(hits))):
            entry = book._get_entry_by_id(idx)
            hits.append(hit(row, entry))
        offset = 0
        if len(hits) == limit:
            break
    return hits
