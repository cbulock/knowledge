"""Run in the runtime image with collections/ on PYTHONPATH."""
import hashlib
import os
import tempfile
import unittest
import zipfile
from unittest.mock import MagicMock, patch
from pathlib import Path

tmp = tempfile.TemporaryDirectory()
os.environ['LIBRARY_DIR'] = tmp.name

from nacl.signing import SigningKey
import store, serve, worker, transfer, acquire
from sources import GROUPS, INDEX


class LibraryTest(unittest.TestCase):
    def setUp(self):
        store.init()
        with store.database() as db:
            db.execute('delete from docs')
            db.execute('delete from prepared')
            db.execute("update groups set enabled=1,states='MI'")
            db.execute("update jobs set enabled=1,due=0,cursor=0,status='waiting'")

    def add(self, text, group='food', edition='2026-01', key='outage-guide'):
        path = store.CACHE / 'test.txt'
        path.write_text(text)
        meta = dict(
            title='Field manual',
            publisher='Fixture',
            kind='txt',
            grp=group,
            version=edition,
            key=key,
            source='personal' if group == 'personal' else key,
        )
        return store.activate(path, meta)

    def pdf(self, version='A', group='food', pages=None):
        path = store.CACHE / 'scan.pdf'
        path.write_bytes(b'%PDF-' + version.encode())
        with patch.object(store, 'read_pages', return_value=pages or ['', '']):
            return store.activate(path, dict(grp=group, kind='pdf', key='eggs',
                title='Field manual', publisher='Fixture', version=version,
                source='personal' if group=='personal' else 'eggs'))

    def test_directory_reports_length_and_search_reports_destination(self):
        doc = self.pdf(pages=['Cover', 'Needle', ''])
        listing, = store.search('', 'food')
        self.assertIsNone(listing['page'])
        self.assertEqual(3, listing['pages'])
        self.assertEqual(store.document(doc)['digest'], listing['digest'])
        result, = store.search('Needle')
        self.assertEqual((2, 3), (result['page'], result['pages']))

    def test_scan_migration_restart_and_privacy(self):
        import recognition
        doc = self.pdf(group='personal', pages=['Cover'])
        with store.database() as db:
            db.execute('DELETE FROM recognition')
        store.init()
        with patch.object(recognition, 'pdf_count', return_value=3):
            recognition.process(recognition.choose())
        self.assertEqual(3, store.document(doc)['pages'])
        words = [['reminder', 0.1, 0.3, 0.5, 0.1]]
        with patch.object(recognition, 'recognize', return_value=words):
            recognition.process(recognition.choose())
            store.init()
            self.assertEqual(2, recognition.choose()['next'])
            recognition.process(recognition.choose())
        self.assertEqual(2, recognition.progress()['done'])
        digest = store.document(doc)['digest']
        self.assertEqual({1:words, 2:words}, recognition.batch(doc,digest,1,3)['pages'])
        store.label(doc, 'Revised title', True)
        self.assertEqual(doc, store.search('revised reminder')[0]['id'])
        backup = store.CACHE / 'scans.zip'
        transfer.export(backup, True)
        with zipfile.ZipFile(backup) as z:
            self.assertNotIn(b'reminder', z.read('manifest.json'))
        with store.database() as db:
            db.execute('delete from docs')
        with patch.object(store,'read_pages',return_value=['Cover','','']):
            self.assertEqual(1,transfer.restore(backup,True))
        self.assertFalse(store.search('reminder'))
        self.assertEqual(1,recognition.choose()['next'])

    def test_stale_recognition_and_rollback(self):
        import recognition
        doc = self.pdf()
        stale = recognition.choose()
        self.assertEqual(doc, self.pdf('B'))
        current = recognition.choose()
        with patch.object(recognition,'recognize',return_value=[['wrong',0,0,1,1]]):
            recognition.process(stale)
            self.assertFalse(store.search('wrong'))
            with patch.object(store,'read_pages',return_value=['','']):
                store.rollback(doc)
            recognition.process(current)
            self.assertFalse(store.search('wrong'))
        self.assertEqual(stale['digest'],store.document(doc)['digest'])
        self.assertEqual(0,recognition.progress()['done'])

    def test_recognition_priorities_and_version_change(self):
        import recognition
        older = self.pdf(pages=['Original text'])
        personal = self.pdf(version='P', group='personal')
        with store.database() as db:
            db.execute('UPDATE recognition SET priority=0 WHERE doc=?', (older,))
        self.assertEqual(personal, recognition.choose()['id'])
        recognition.batch(older, store.document(older)['digest'], 1, 1, promote=True)
        self.assertEqual(older, recognition.choose()['id'])
        with patch.object(recognition,'recognize',return_value=[['obsolete',0,0,1,1]]):
            recognition.process(recognition.choose())
        self.assertTrue(store.search('obsolete'))
        with store.database() as db:
            db.execute('UPDATE recognition SET version=0')
        store.init()
        self.assertFalse(store.search('obsolete'))
        self.assertEqual(older, store.search('Original')[0]['id'])

    def test_recognition_pauses_and_isolates_errors(self):
        import recognition
        doc = self.pdf()
        serve.configure(dict(group='food', enabled=False))
        self.assertIsNone(recognition.choose())
        serve.configure(dict(group='food', enabled=True))
        with patch.object(recognition,'free_check',side_effect=ValueError('low disk')):
            recognition.process(recognition.choose())
        self.assertEqual(1,recognition.progress()['paused'])
        self.assertIsNone(recognition.choose())
        with patch.object(recognition,'recognize',side_effect=ValueError()):
            for _ in range(3):
                with store.database() as db:
                    db.execute('UPDATE recognition SET due=0')
                recognition.process(recognition.choose())
        self.assertEqual(1, recognition.progress()['failed'][0]['page'])
        self.assertEqual(2, recognition.choose()['next'])
        with patch.object(recognition,'recognize',return_value=[['survivor',0,0,1,1]]):
            recognition.process(recognition.choose())
        self.assertEqual(2,store.search('survivor')[0]['page'])
        self.assertEqual(2,store.document(doc)['pages'])
        self.assertIsNone(recognition.choose())

    def test_controls_and_search(self):
        self.assertEqual(14, len(store.catalog()))
        self.assertTrue(all(g['enabled'] for g in store.catalog()))
        self.assertEqual(set(GROUPS) - {'personal'}, {v[1] for v in INDEX.values()})
        self.add('Emergency light batteries')
        serve.configure(dict(group='food', enabled=False))
        self.assertEqual([], store.search('batteries'))
        serve.configure(dict(group='food', enabled=True, days=0))
        self.assertEqual(1, len(store.search('batteries')))
        serve.configure(dict(group='navigation', states=['MI', 'WI']))
        self.assertEqual('MI,WI', next(g for g in store.catalog() if g['id'] == 'navigation')['states'])
        with self.assertRaises(ValueError):
            serve.configure(dict(group='navigation', states=['UNKNOWN']))

    def test_management_inventory_checks_files_independently_of_job_status(self):
        first = self.add('installed from transfer', key='eggs')
        short = self.add('interrupted copy', key='second')
        missing = self.add('lost file', key='third')
        store.location(store.document(short)).write_bytes(b'x')
        store.location(store.document(missing)).unlink()
        serve.configure(dict(group='food', enabled=False))
        self.assertTrue(all('files' not in g for g in serve.info()['groups']))
        group = next(g for g in serve.info(inventory=True)['groups'] if g['id'] == 'food')
        self.assertFalse(group['enabled'])
        self.assertEqual({first: True, short: False, missing: False},
                         {f['id']: f['available'] for f in group['files']})
        self.assertTrue(all('digest' not in f for f in group['files']))

    def test_wiki_articles_and_group_visibility(self):
        from fixtures.wiki import install
        import wiki

        doc = install()
        row = store.document(doc)
        reference = next(g for g in store.catalog() if g['id'] == 'reference')
        self.assertEqual(doc, reference['books'][0]['id'])
        self.assertEqual([], serve.results({}))
        self.assertEqual('Earth', wiki.article(row, 'World')['entry'])
        self.assertEqual('Earth', wiki.article(row, '')['entry'])
        scope = 'reference:simple-archive'
        hits = serve.results(dict(q='planet', group=scope))
        self.assertIn('Earth', [h['entry'] for h in hits])
        self.assertEqual(['Café'], [h['entry'] for h in serve.results(dict(group=scope, letter='C'))])
        self.assertEqual([], serve.results(dict(group=scope, offset='500')))
        with self.assertRaises(ValueError):
            wiki.article(row, '_assets_/Globe%2C.svg')
        serve.configure(dict(group='reference', enabled=False))
        with self.assertRaises(ValueError):
            store.document(doc)
        self.assertEqual([], serve.results(dict(q='Earth', group=scope)))
        self.assertEqual([], serve.results(dict(group=scope)))

    def test_combined_directory_orders_before_paging(self):
        for key, group, title in [
            ('a', 'nature', 'Acorn'),
            ('b', 'food', 'apple'),
            ('c', 'personal', 'Zebra'),
            ('d', 'navigation', 'apple'),
        ]:
            path = store.CACHE / 'sample.txt'
            path.write_text(key)
            store.activate(path, dict(kind='txt', grp=group, key=key, source=key,
                                      title=title, preferred=True))

        def page(offset):
            return serve.results(dict(limit='2', offset=str(offset)))

        self.assertEqual(['Acorn', 'apple', 'apple', 'Zebra'],
                         [r['title'] for r in page(0) + page(2)])
        self.assertEqual(['food', 'navigation'],
                         [r['grp'] for r in serve.results(dict(letter='A', offset='1'))])
        serve.configure(dict(group='food', enabled=False))
        self.assertEqual(['nature', 'navigation'], [r['grp'] for r in page(0)])

    def test_print_titles_keep_size_and_bleed_options(self):
        prefix = ('Stop the Bleed posters · Download poster and handout files. · '
                  'STB Handout and Poster Release files/25_TR_STB_')
        files = [
            ('Handout_4x6_ACSlogo_v01_RELEASE_Crops_Bleeds', 'handout · 4 × 6 in (with bleed)'),
            ('Handout_4x6_ACSlogo_v01_RELEASE_NoCrops_NoBleed', 'handout · 4 × 6 in'),
            ('Poster_20x30_v03a_Release', 'poster · 20 × 30 in'),
            ('Poster_20x30_v03a_Release_withbleeds', 'poster · 20 × 30 in (with bleed)'),
        ]
        for stem, label in files:
            title = prefix + stem + '.pdf'
            self.assertEqual('Stop the Bleed ' + label, store.display_title('bleeding', title))
            self.assertEqual('25_TR_STB_' + stem + '.pdf', store.filename(title))
            path = store.CACHE / 'sample.pdf'
            path.write_text(stem)
            with patch.object(store, 'read_pages', return_value=['Sample']):
                doc = store.activate(path, dict(kind='pdf', grp='medical', key=stem,
                                                title=title, source='bleeding'))
            self.assertEqual(title, store.document(doc)['title'])
        rows = serve.results(dict(group='medical', letter='S', limit='2'))
        self.assertEqual(['Stop the Bleed ' + files[i][1] for i in (1, 0)],
                         [row['title'] for row in rows])
        hits = serve.results(dict(group='medical', q='ACSlogo'))
        self.assertEqual({r['title'] for r in rows}, {r['title'] for r in hits})

    def test_file_title_fallback_preserves_useful_details(self):
        raw = r'Road maps · Download files · 2026\Grand_Rapids_M-6_East.PDF'
        self.assertEqual('Road maps · Grand Rapids M-6 East', store.display_title('roads', raw))
        self.assertEqual('Field guide · Spanish', store.display_title('guide', 'Field_guide_·_Spanish.pdf'))
        self.assertEqual('Pump_A123.pdf', store.display_title('personal', 'Pump_A123.pdf'))
        self.assertEqual('CPR guide · 2025', store.display_title('cpr', 'CPR guide · 2025'))

    def test_versions_and_backup(self):
        a = self.add('walnut', 'personal')
        self.assertEqual(a, self.add('walnut', 'personal'))
        b = self.add('apple', 'personal')
        self.assertNotEqual(a, b)
        store.label(a, 'ABC432 handbook', True)
        self.assertEqual(a, store.search('ABC432')[0]['id'])
        p = self.add('draft')
        self.add('current', edition='2026-03')
        self.assertFalse(store.search('draft'))
        with self.assertRaises(ValueError):
            self.add('downgrade', edition='2026-02')
        self.assertEqual(p, store.search('current')[0]['id'])
        store.rollback(p)
        self.assertEqual(p, store.search('draft')[0]['id'])
        key = SigningKey.generate()
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'public.zip'
            transfer.export(path, key=key, groups=None)
            with zipfile.ZipFile(path) as z:
                self.assertNotIn(b'ABC432', z.read('manifest.json'))
                self.assertEqual(3, len(z.namelist()))
            backup = path.with_name('personal.zip')
            transfer.export(backup, True)
            with store.database() as db:
                db.execute('delete from docs')
            with self.assertRaises(Exception):
                transfer.restore(path, verify=SigningKey.generate().verify_key)
            self.assertEqual(1, transfer.restore(path, verify=key.verify_key))
            self.assertFalse(store.search('ABC432'))
            self.assertEqual(2, transfer.restore(backup, True))
            self.assertEqual(1, store.search('ABC432')[0]['preferred'])
            parts = path.with_name('parts')
            transfer.split(path, parts, 256)
            transfer.join(parts, path.with_name('restored.zip'))
            (parts / '000000.part').write_text('bad')
            with self.assertRaises(ValueError):
                transfer.join(parts, path.with_name('broken.zip'))

    def test_crash_recovery(self):
        self.add('last working edition')
        serve.configure(dict(group='food', source='outage-guide', refresh=True))
        self.assertEqual('outage-guide', worker.claim()['id'])
        store.init()
        job = worker.claim()
        with patch.object(worker, 'collect', side_effect=ValueError('bad file')):
            worker.run(job)
        self.assertTrue(store.search('working'))
        with store.database() as db:
            self.assertEqual(
                'retry', db.execute('select status from jobs where id=?', (job['id'],)).fetchone()[0]
            )
        bad = store.CACHE / 'bad.pdf'
        bad.write_bytes(b'<html>Access denied</html>')
        with self.assertRaises(ValueError):
            store.read_pages(bad, 'pdf')

    def test_archive_resumes_from_another_mirror_after_timeout(self):
        url = 'https://download.kiwix.org/zim/ifixit/example.zim'
        mirror = 'https://mirror.download.kiwix.org/zim/ifixit/example.zim'
        body = b'0123456789'
        digest = hashlib.sha256(body).hexdigest()
        metalink = f"""<metalink xmlns="urn:ietf:params:xml:ns:metalink">
            <file name="example.zim"><hash type="sha-256">{digest}</hash>
            <url>http://insecure.example/zim/ifixit/example.zim</url>
            <url>https://wrong.example/zim/other/example.zim</url>
            <url>{mirror}</url></file></metalink>""".encode()
        spec = dict(kind='zim', url=url, version='2026-12')
        target = store.CACHE / 'resume.part'
        first, second = MagicMock(), MagicMock()
        first.__enter__.return_value = first
        first.status_code = 200
        first.headers = {'Content-Length': '10', 'ETag': '"edition"'}

        def interrupted(_):
            yield body[:4]
            raise acquire.requests.ConnectionError('Read timed out')

        first.iter_content.side_effect = interrupted
        second.__enter__.return_value = second
        second.status_code = 206
        second.headers = {'Content-Length': '6', 'Content-Range': 'bytes 4-9/10'}
        second.iter_content.return_value = [body[4:]]
        with patch.object(acquire, 'fetch', return_value=metalink) as metadata, patch.object(
            acquire, 'get', side_effect=[first, second]
        ) as get:
            self.assertTrue(acquire.download(spec, target, None, lambda _: None, digest))
            metadata.assert_called_once_with(url + '.meta4')
            get.assert_called_with(mirror, {'Range': 'bytes=4-', 'If-Range': '"edition"'})
            self.assertEqual(body, target.read_bytes())
            self.assertEqual(url, spec['url'])
            self.assertFalse(target.with_suffix('.etag').exists())
            with self.assertRaisesRegex(ValueError, 'does not match'):
                acquire.kiwix_mirrors(url, '0' * 64)

    def test_pdf_error_page_is_rejected_before_writing(self):
        spec = next(acquire.discovery(INDEX['produce'], 'MI'))
        target = store.CACHE / 'produce.part'
        response = MagicMock()
        response.__enter__.return_value = response
        response.status_code = 200
        response.headers = {'Content-Type': 'text/html; charset=utf-8'}
        with patch.object(acquire, 'get', return_value=response):
            with self.assertRaisesRegex(ValueError, 'web page instead of a PDF'):
                acquire.download(spec, target, None, lambda _: None)
        self.assertFalse(target.exists())

    def test_downloads_require_explicit_opt_in(self):
        with patch.dict(os.environ):
            os.environ.pop('SHELF_AUTO', None)
            self.assertFalse(serve.info()['auto'])
            self.assertIsNone(worker.claim())

            serve.configure(dict(group='food', source='outage-guide', refresh=True))
            self.assertEqual('outage-guide', worker.claim()['id'])
            self.assertIsNone(worker.claim())

            for value in ('0', '', 'true'):
                os.environ['SHELF_AUTO'] = value
                self.assertFalse(serve.info()['auto'])
                self.assertIsNone(worker.claim())

            os.environ['SHELF_AUTO'] = '1'
            self.assertTrue(serve.info()['auto'])
            self.assertIsNotNone(worker.claim())

    def test_manual_batch_publishes_together(self):
        self.add('previous oats')
        source = 'outage-guide'
        serve.configure(dict(group='food', days=0))
        serve.configure(dict(group='food', source=source, refresh=True))
        specs = [dict(kind='txt', key=k, title='Chapter ' + k) for k in [source, 'second']]

        def collect(spec, progress, batch):
            path = store.CACHE / 'chapter.txt'
            path.write_text('updated ' + spec['key'])
            store.activate(path, dict(spec, version='2027-01'), batch=batch)

        with patch.dict(os.environ, {'SHELF_AUTO': '0'}), patch.object(worker, 'BATCH', 1), patch.object(
            worker, 'discovery', return_value=specs
        ), patch.object(worker, 'collect', collect):
            worker.run(worker.claim())
            self.assertTrue(store.search('previous'))
            self.assertFalse(store.search('updated'))
            store.init()
            worker.run(worker.claim())
            self.assertFalse(store.search('previous'))
            self.assertEqual(2, len(store.search('updated')))
            self.assertIsNone(worker.claim())

    def test_disk_space_and_coordinates(self):
        with patch.dict(os.environ, {'SHELF_RESERVE_BYTES': str(1 << 60)}):
            with self.assertRaisesRegex(ValueError, 'MiB more'):
                store.free_check(100)
        for number in range(3):
            path = store.CACHE / 'map.txt'
            path.write_text('Sheet ' + str(number))
            store.activate(
                path,
                dict(
                    grp='navigation',
                    kind='txt',
                    key='sheet-' + str(number),
                    source='topo',
                    title='US Topo',
                    bounds=[-89 + number, 45, -88 + number, 46],
                ),
            )
        matches = store.search('45.5, -88.5')
        self.assertEqual(1, len(matches))
        self.assertEqual(1, len(store.neighbors(store.document(matches[0]['id']))))
        self.assertFalse(store.search('45.5, -88.5', 'water'))

    def test_signed_transfer_rehydrates_missing_extent(self):
        path = store.CACHE / 'sheet.txt'
        path.write_text('Sample')
        doc = store.activate(
            path,
            dict(
                kind='txt',
                title='Map',
                grp='navigation',
                key='topo-1',
                source='topo',
                bounds=[-89, 45, -88, 46],
            ),
        )
        key = SigningKey.generate()
        with tempfile.TemporaryDirectory() as root:
            package = Path(root) / 'set.zip'
            transfer.export(package, key=key)
            with store.database() as db:
                db.execute("UPDATE docs SET bounds='' WHERE id=?", (doc,))
            self.assertFalse(store.search('45.5,-88.5'))
            self.assertEqual(0, transfer.restore(package, verify=key.verify_key))
            self.assertEqual(doc, store.search('45.5,-88.5')[0]['id'])

    def test_transfer_downgrade_is_atomic(self):
        self.add('one', key='outage-guide')
        self.add('two', key='outage')
        key = SigningKey.generate()
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'public.zip'
            transfer.export(path, key=key)
            with store.database() as db:
                db.execute("DELETE FROM docs WHERE key='outage-guide'")
            self.add('newer', key='outage', edition='2027-01')
            with self.assertRaisesRegex(ValueError, 'Older edition'):
                transfer.restore(path, verify=key.verify_key)
            self.assertFalse(store.search('one'))
            self.assertTrue(store.search('newer'))

    def test_cleanup_preserves_recovery_and_personal_files(self):
        self.add('old copy')
        self.add('current copy', edition='2026-03')
        personal = self.add('family files', 'personal')
        stale = store.OBJECTS / ('b' * 64 + '.pdf')
        stale.write_bytes(b'orphan')
        for f in [stale, *store.OBJECTS.glob('*.txt'), *store.PRIVATE.glob('*.txt')]:
            os.utime(f, (0, 0))
        store.prune_orphans()
        self.assertFalse(stale.exists())
        store.rollback(store.search('current')[0]['id'])
        self.assertTrue(store.search('old'))
        self.assertTrue(store.location(store.document(personal)).is_file())

    def test_serial_ranges(self):
        for key in ('generator-6020', 'generator-6150', 'generator-6170'):
            path = store.CACHE / 'model.txt'
            path.write_text(key)
            store.activate(
                path, dict(grp='repair', kind='txt', key=key, source=key, title=INDEX[key][3])
            )
        self.assertIn('6020', store.search('EAMT-2184047')[0]['title'])
        self.assertIn('6150', store.search('EU2200i EAMT 2184048')[0]['title'])
        self.assertIn('6170', store.search('EAMT 2904669')[0]['title'])
        self.assertFalse(store.search('EAMT 0100000'))

    def test_state_selection(self):
        archive = store.CACHE / 'maps.zip'
        inner = store.CACHE / 'nested.zip'
        with zipfile.ZipFile(inner, 'w') as z:
            z.writestr(
                'ustopo_current.csv',
                'state_list,product_url,map_name,county_list,map_scale,publication_date,gnis_cell_id,product_filesize,westbc,southbc,eastbc,northbc\n'
                + '"WI,MI",https://prd-tnm.s3.amazonaws.com/test.pdf,Map,Border,24000,2026,1,1200,-90,40,-89,41\n'
                * 2,
            )
        with zipfile.ZipFile(archive, 'w') as z:
            z.write(inner, 'ustopo_current.zip')
        self.assertEqual(1, len(list(acquire.topo_entries(archive, {'MI'}))))
        self.assertFalse(list(acquire.topo_entries(archive, {'CA'})))


if __name__ == '__main__':
    unittest.main()
