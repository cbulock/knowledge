"""Source-specific discovery, portable document extraction and resumable downloads."""
import base64
import csv
import hashlib
import io
import json
import os
import re
import shutil
import tempfile
import time
import xml.etree.ElementTree as ET
from collections import defaultdict
from email.utils import parsedate_to_datetime
from urllib.parse import urljoin, urlsplit, unquote
from zipfile import ZipFile

import requests
from bs4 import BeautifulSoup

from store import CACHE, ROOT, database, activate, location, free_check, digest_file
from sources import INDEX

AGENT = 'Mozilla/5.0 (compatible; Knowledge/1.0)'
BATCH = 8


class TransferError(ValueError):
    """A remote transfer failed before we could validate the downloaded file."""

    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


def get(url, headers=None):
    if urlsplit(url).scheme != 'https':
        raise ValueError('Expected a secure source URL')
    r = requests.get(
        url,
        headers={'User-Agent': AGENT, 'Accept-Encoding': 'identity', **(headers or {})},
        stream=True,
        timeout=(12, 60),
    )
    if urlsplit(r.url).scheme != 'https' or r.status_code not in (200, 206, 304):
        r.close()
        raise TransferError(f'Publisher returned HTTP {r.status_code}', r.status_code)
    return r


def fetch(url, limit=12 << 20):
    with get(url) as r:
        result = bytearray()
        for piece in r.iter_content(65536):
            result.extend(piece)
            if len(result) > limit:
                raise ValueError('Source listing too large')
        return bytes(result)


def normal(s):
    return ' '.join(s.split())


def html_parts(data, url):
    """Only plain text and bounded embedded raster images are sent to the client."""
    soup = BeautifulSoup(data, 'html.parser')
    content = soup.find('article') or soup.find('main') or soup.find(id='content') or soup.body
    if not content:
        raise ValueError('No article returned')
    for tag in content.select('form,script,noscript,style,nav,footer,aside'):
        tag.decompose()
    blocks = []
    for tag in content.select('h1,h2,h3,h4,p,ul,ol,table,img,pre'):
        if tag.find_parent(['table', 'ol', 'ul']) and tag.name != 'img':
            continue
        if tag.name == 'img':
            src = urljoin(url, tag.get('src', ''))
            if urlsplit(src).hostname != urlsplit(url).hostname or not tag.get('src'):
                continue
            try:
                pic = fetch(src, 3 << 20)
                mime = (
                    'png'
                    if pic.startswith(b'\x89PNG')
                    else 'jpeg'
                    if pic.startswith(b'\xff\xd8')
                    else None
                )
                if mime:
                    blocks.append(
                        {
                            'type': 'img',
                            'text': tag.get('alt', ''),
                            'data': 'data:image/' + mime + ';base64,' + base64.b64encode(pic).decode(),
                        }
                    )
            except (ValueError, requests.RequestException):
                raise ValueError('A referenced illustration is unavailable')
            continue
        if tag.name == 'table':
            text = '\n'.join(
                ' | '.join(normal(cell.get_text(' ')) for cell in row.select('th,td'))
                for row in tag.select('tr')
            )
        elif tag.name in ('ol', 'ul'):
            text = '\n'.join('• ' + normal(li.get_text(' ')) for li in tag.select('li'))
        else:
            text = normal(tag.get_text(' '))
        if text:
            blocks.append({'type': tag.name, 'text': text})
    if sum(len(b['text']) for b in blocks) < 250 or re.search(
        'access denied|enable javascript|verify you are human', str(blocks[:2]), re.I
    ):
        raise ValueError('Incomplete article or access page')
    return blocks


def radio_parts(data):
    # The NWS county selector is populated from indexed assignments. Never execute provider JS.
    rows = defaultdict(dict)
    for field, seq, value in re.findall(
        r'^(ST|STATE|COUNTY|SAME|SITELOC|FREQ|CALLSIGN)\[(\d+)\]\s*=\s*"([^"]*)";',
        data.decode('utf-8', 'replace'),
        re.M,
    ):
        rows[seq][field] = value
    counties = defaultdict(set)
    for r in rows.values():
        if re.fullmatch(r'\d{6}', r.get('SAME', '')) and re.fullmatch(r'162\.\d+', r.get('FREQ', '')):
            key = f"{r['COUNTY']}, {r['STATE']} ({r['ST']}) · SAME {r['SAME']}"
            counties[key].add(f"{r['CALLSIGN']} · {r['SITELOC']} · {r['FREQ']} MHz")
    if len(counties) < 100:
        raise ValueError('Incomplete station listing')
    return [
        {'type': 'pre', 'text': key + '\n' + '\n'.join(sorted(val))}
        for key, val in sorted(counties.items())
    ]


def topo_entries(path, states):
    with ZipFile(path) as outer, outer.open('ustopo_current.zip') as stream, tempfile.TemporaryFile(
        dir=CACHE
    ) as tmp:
        shutil.copyfileobj(stream, tmp)
        with ZipFile(tmp) as current, current.open('ustopo_current.csv') as src:
            seen = set()
            for row in csv.DictReader(io.TextIOWrapper(src, encoding='utf-8-sig')):
                regions = {s.strip() for s in row['state_list'].split(',')}
                url = row['product_url']
                if not regions.intersection(states) or url in seen:
                    continue
                if not url.startswith('https://prd-tnm.s3.amazonaws.com/') or not url.lower().endswith(
                    '.pdf'
                ):
                    raise ValueError('Unexpected topographic map URL')
                seen.add(url)
                label = f"{row['map_name']} · {row['state_list']} · {row['county_list']} · 1:{row['map_scale']}"
                yield {
                    'url': url,
                    'title': label,
                    'kind': 'pdf',
                    'version': row['publication_date'],
                    'key': 'topo-' + row['gnis_cell_id'],
                    'expected': int(row['product_filesize']),
                    'bounds': [float(row[k]) for k in ('westbc', 'southbc', 'eastbc', 'northbc')],
                }


def discovery(src, states):
    key, grp, credit, title, kind, url = src
    if kind == 'climate':
        for station in '94860 94850 94847 14847 14836 14850 94815'.split():
            yield dict(
                kind=kind, url=url + 'USW000' + station + '.csv', title=title, key=key + '-' + station
            )
        return
    if kind == 'topo':
        with tempfile.NamedTemporaryFile(dir=CACHE) as tmp, get(url) as response:
            for chunk in response.iter_content(1 << 20):
                tmp.write(chunk)
                if tmp.tell() > 300 << 20:
                    raise ValueError('Map inventory too large')
            tmp.flush()
            yield from topo_entries(tmp.name, set(states.split(',')))
        return
    if kind == 'zim':
        root, prefix = url.split('#')
        names = re.findall('href="(' + re.escape(prefix) + r'_\d{4}-\d{2}\.zim)"', fetch(root).decode())
        if not names:
            raise ValueError('No matching archive published')
        name = max(names)
        yield {
            'kind': 'zim',
            'url': urljoin(root, name),
            'version': name[-11:-4],
            'title': title,
            'key': key,
        }
        return
    if kind not in ('links', 'lakes', 'wells'):
        yield {'kind': kind, 'url': url, 'title': title, 'key': key}
        return
    filters = {
        'roads': r'/DNRRoads/.*\.pdf',
        'bikes': r'/Bicycle-Maps/.*\.pdf',
        'bleeding': r'/stb-handout.*\.zip',
        'fish': r'eat.safe.fish.*\.pdf',
        'wellogic': r'/waterwells/.*\.zip',
        'lakes': r'inland-lake-maps/counties/',
        'canning': r'/papers/guide/.*\.pdf',
    }
    seen = set()
    for tag in BeautifulSoup(fetch(url), 'html.parser').select('a[href]'):
        dest = urljoin(url, tag['href'])
        path = urlsplit(dest).path
        host = urlsplit(dest).hostname
        if host not in (
            urlsplit(url).hostname,
            'www2.dnr.state.mi.us',
            'www.deq.state.mi.us',
            'cdn.powerequipment.honda.com',
        ):
            continue
        if not re.search(filters[key], path, re.I) or path.lower() in seen:
            continue
        seen.add(path.lower())
        desc = normal(tag.get_text(' ')) or unquote(path.split('/')[-1])
        if key == 'fish':
            desc = path.split('/')[-1].replace('_', ' ').split('.')[0]
        fmt = {'lakes': 'county', 'wellogic': 'zip', 'bleeding': 'posters'}.get(key, 'pdf')
        yield {
            'url': dest,
            'kind': fmt,
            'title': title + ' · ' + desc,
            'key': key + '-' + hashlib.sha256(path.encode()).hexdigest()[:20],
        }


def kiwix_mirrors(url, checksum):
    """Use only HTTPS mirrors listed by Kiwix for this exact archive."""
    path = urlsplit(url).path
    if not url.startswith('https://download.kiwix.org/zim/'):
        return []
    try:
        record = ET.fromstring(fetch(url + '.meta4')).find('{*}file')
    except ET.ParseError as exc:
        raise TransferError('Invalid Kiwix mirror list') from exc
    if (record is None or record.get('name') != path.rsplit('/', 1)[-1]
            or record.findtext("{*}hash[@type='sha-256']") != checksum):
        raise TransferError('Kiwix mirror list does not match this edition')
    mirrors = []
    for entry in record.findall('{*}url'):
        mirror = (entry.text or '').strip()
        parts = urlsplit(mirror)
        if (parts.scheme == 'https' and parts.hostname and parts.path.endswith(path)
                and mirror != url and mirror not in mirrors):
            mirrors.append(mirror)
    return mirrors[:3]


def download(spec, target, old, progress, checksum=None):
    try:
        return transfer_file(spec['url'], spec, target, old, progress)
    except (requests.RequestException, TransferError) as exc:
        if not checksum or spec['kind'] != 'zim':
            raise
        last = exc
    # Keep the canonical URL, staging path and publisher checksum across retries.
    for mirror in kiwix_mirrors(spec['url'], checksum):
        progress('Retrying via ' + urlsplit(mirror).hostname)
        try:
            return transfer_file(mirror, spec, target, old, progress)
        except (requests.RequestException, TransferError) as exc:
            last = exc
    raise last


def transfer_file(url, spec, target, old, progress):
    tag = target.with_suffix('.etag')
    headers = {}
    offset = 0
    if target.exists() and tag.exists():
        offset = target.stat().st_size
        headers = {'Range': f'bytes={offset}-', 'If-Range': tag.read_text()}
    elif old and location(old).is_file() and old['url'] == url:
        if old['etag']:
            headers['If-None-Match'] = old['etag']
        if old['modified']:
            headers['If-Modified-Since'] = old['modified']
    try:
        response = get(url, headers)
    except TransferError as exc:
        if exc.status == 416:
            tag.unlink(missing_ok=True)
        raise
    with response as r:
        if r.status_code == 304:
            if not ('If-None-Match' in headers or 'If-Modified-Since' in headers):
                raise TransferError('Unexpected not-modified response')
            return False
        if spec['kind'] == 'pdf' and r.headers.get('Content-Type', '').lower().startswith('text/html'):
            raise TransferError('Publisher sent a web page instead of a PDF')
        if r.status_code == 206:
            if not offset or not r.headers.get('Content-Range', '').startswith(f'bytes {offset}-'):
                tag.unlink(missing_ok=True)
                raise TransferError('Unexpected partial response')
        else:
            offset = 0
        size = int(r.headers.get('Content-Length') or 0)
        total = size + offset if size else spec.get('expected', 0)
        if spec.get('expected') and total != spec['expected']:
            raise ValueError('File size differs from inventory')
        free_check(max(0, total - offset))
        spec.update(etag=r.headers.get('ETag', ''), modified=r.headers.get('Last-Modified', ''))
        validator = spec['etag'] or spec['modified']
        tag.unlink(missing_ok=True)
        last = 0
        with target.open('ab' if offset else 'wb') as f:
            if validator:
                tag.write_text(validator)
            for chunk in r.iter_content(1 << 20):
                free_check(len(chunk))
                f.write(chunk)
                if time.monotonic() - last > 3:
                    progress(f"{f.tell()//1048576} / {total//1048576 or '?'} MiB")
                    last = time.monotonic()
                if spec['kind'] != 'zim' and f.tell() > 512 << 20:
                    raise ValueError('Unexpectedly large document')
            if total and total != f.tell():
                raise TransferError('Incomplete download')
        tag.unlink(missing_ok=True)
        if not spec.get('version') and spec['modified']:
            spec['version'] = parsedate_to_datetime(spec['modified']).date().isoformat()
        return True


def collect(spec, progress, batch=None):
    with database() as db:
        old = db.execute('SELECT * FROM docs WHERE key=?', (spec['key'],)).fetchone()
        if old and spec.get('bounds') and not old['bounds'] and old['url'] == spec['url']:
            db.execute('UPDATE docs SET bounds=? WHERE id=?', (json.dumps(spec['bounds']), old['id']))
    if (
        old
        and spec.get('version')
        and old['version'] == spec['version']
        and location(old).exists()
        and spec['url'] == old['url']
    ):
        return
    path = CACHE / (hashlib.sha256(spec['url'].encode()).hexdigest() + '.part')
    checksum = None
    if spec['kind'] == 'zim':
        checksum = fetch(spec['url'] + '.sha256', 4096).decode().split()[0]
        if not re.fullmatch('[a-f0-9]{64}', checksum):
            raise ValueError('Missing archive checksum')
    complete = path.with_suffix('.complete')
    cached = checksum and path.is_file() and complete.is_file() and complete.read_text() == checksum
    if not cached and not download(spec, path, old, progress, checksum):
        return
    try:
        kind = spec['kind']
        if kind in ('html', 'codes', 'stations', 'climate'):
            data = path.read_bytes()
            if kind == 'html':
                parts = html_parts(data, spec['url'])
            elif kind == 'climate':
                row = next(csv.DictReader(io.StringIO(data.decode('utf-8-sig'))))
                if (
                    not row['NAME'].endswith(', MI US')
                    or row['STATION'] + '.csv' != spec['url'].split('/')[-1]
                ):
                    raise ValueError('Unexpected station')
                spec['title'] += ' · ' + row['NAME']
                parts = [
                    {
                        'type': 'p',
                        'text': row['STATION']
                        + ' · Historical observations only. Local conditions vary.',
                    }
                ]
                for field, title in [('LST', 'Last spring freeze'), ('FST', 'First fall freeze')]:
                    value = row.get(f'ANN-TMIN-PRB{field}-T32FP50', '').strip()
                    if not re.fullmatch(r'\d\d/\d\d', value):
                        raise ValueError('Missing freeze dates')
                    parts.append(
                        {
                            'type': 'table',
                            'text': title + ' (32°F, 50th percentile, month/day) · ' + value,
                        }
                    )
            elif kind == 'codes':
                parts = [
                    {'type': 'pre', 'text': line}
                    for line in data.decode().splitlines()
                    if re.match(r'^\d{6},', line)
                ]
                if len(parts) < 100:
                    raise ValueError('No county codes')
            else:
                parts = radio_parts(data)
            path.write_text(json.dumps(parts, ensure_ascii=False), encoding='utf-8')
            spec['kind'] = 'json'
        if kind == 'posters':
            with ZipFile(path) as z:
                files = [
                    i
                    for i in z.infolist()
                    if i.filename.lower().endswith('.pdf') and not i.filename.startswith('__')
                ]
                if not files:
                    raise ValueError('No printable posters')
                for i in files:
                    if i.file_size > 128 << 20:
                        raise ValueError('Oversized poster')
                    with tempfile.NamedTemporaryFile(dir=CACHE, delete=False) as f:
                        f.write(z.read(i))
                    tmp = type(path)(f.name)
                    try:
                        activate(
                            tmp,
                            dict(
                                spec,
                                kind='pdf',
                                key=spec['key'] + i.filename,
                                title=spec['title'] + ' · ' + i.filename,
                            ),
                            batch=batch,
                        )
                    finally:
                        tmp.unlink(missing_ok=True)
            return
        if kind == 'zim':
            complete.write_text(checksum)
            progress('Verifying archive')
        activate(path, spec, expected=checksum, batch=batch)
    finally:
        complete.unlink(missing_ok=True)
        path.unlink(missing_ok=True)
