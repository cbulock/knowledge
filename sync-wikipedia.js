import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import bz2 from 'unbzip2-stream';
import { pipeline } from 'stream/promises';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import dip from 'dumpster-dip';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DUMP_URL = 'https://dumps.wikimedia.org/simplewiki/latest/simplewiki-latest-pages-articles.xml.bz2';
const DUMP_DIR = path.join(__dirname, 'dumps');
const DUMP_FILE_BZ2 = path.join(DUMP_DIR, 'simplewiki-latest-pages-articles.xml.bz2');
const DUMP_FILE_XML = path.join(DUMP_DIR, 'simplewiki-latest-pages-articles.xml');

const OUTPUT_DIR = path.join(__dirname, 'content', 'wiki');

if (!fs.existsSync(DUMP_DIR)) fs.mkdirSync(DUMP_DIR);
if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });

async function downloadDump() {
    if (fs.existsSync(DUMP_FILE_XML)) {
        console.log('✅ Wikipedia XML already decompressed.');
        return;
    }

    if (!fs.existsSync(DUMP_FILE_BZ2)) {
        console.log('⬇️ Downloading Wikipedia dump...');
        const res = await fetch(DUMP_URL);
        if (!res.ok || !res.body) throw new Error(`Failed to download: ${res.statusText}`);

        const fileStream = fs.createWriteStream(DUMP_FILE_BZ2);
        const reader = res.body.getReader();

        const pump = async () => {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                fileStream.write(value);
            }
            fileStream.end();
        };

        await pump();
        console.log('✅ Download complete.');
    }

    console.log('📦 Decompressing...');
    await pipeline(
        fs.createReadStream(DUMP_FILE_BZ2),
        bz2(),
        fs.createWriteStream(DUMP_FILE_XML)
    );
    console.log('✅ Decompression complete.');
}

function getDipOptions() {
    if (!fs.existsSync(DUMP_FILE_XML)) {
        throw new Error(`DUMP_FILE_XML is undefined or not found: ${DUMP_FILE_XML}`);
    }

    return {
        input: DUMP_FILE_XML,
        outputDir: OUTPUT_DIR,
        redirects: false,
        disambiguation: true,

        parse: function (doc) {
            const fs = require('fs');
            const path = require('path');
            const wtf = require('wtf_wikipedia');
            const plugin = require('wtf-plugin-markdown');
            wtf.extend(plugin);

            try {
                const title = doc.title?.() || doc.title || doc._options?.title || 'Untitled';
                const safeTitle = sanitizeFilename(title);

                const wikitext = doc.wiki || doc._options?.wiki || '';
                if (!wikitext || wikitext === 'removed as long') {
                    return;
                }

                const markdown = wtf(wikitext).markdown();
                if (!markdown || markdown.length < 50) {
                    return;
                }

                return markdown;
            } catch (err) {
                console.error(`❌ parse error on "${doc.title || 'unknown'}":`, err.message);
                return;
            }

            function sanitizeFilename(title) {
                return title
                    .normalize('NFKD')
                    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '') // ← the key part!
                    .replace(/\s+/g, '_')
                    .replace(/\.+$/, '')
                    .substring(0, 100);
            }
        }
    };
}


async function convertToHTML() {
    console.log('🛠️ Converting articles to HTML...');
    await dip(getDipOptions());
    console.log('✅ Conversion complete.');
}

function renameTxt(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        renameTxt(fullPath); // 🌀 recurse deeper
      } else if (entry.isFile() && entry.name.endsWith('.txt')) {
        const newPath = path.join(dir, entry.name.replace(/\.txt$/, '.md'));
        fs.renameSync(fullPath, newPath);
      }
    }
  }

async function rebuildIndex() {
    console.log('🔄 Rebuilding search index...');
    import('child_process').then(({ execSync }) => {
        execSync('npm run build:index', { stdio: 'inherit' });
    });
}

(async () => {
    try {
        await downloadDump();
        await convertToHTML();
        await renameTxt(path.join(__dirname, 'content', 'wiki'));
        await rebuildIndex();
    } catch (err) {
        console.error('❌ Fatal error:', err.message);
    }
})();
