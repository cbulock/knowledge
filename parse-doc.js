import fs from 'fs';
import path from 'path';
import wtf from 'wtf_wikipedia';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

// Recreate __dirname for ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Output directory where HTML files will be saved
const OUTPUT_DIR = path.join(__dirname, 'public', 'content');

if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

export function parse(raw) {
  try {
    const title = typeof raw.title === 'string' ? raw.title : 'Untitled';

    // 🔐 Replace *anything* that's not safe in filenames
    const safeTitle = title.replace(/[^a-zA-Z0-9\-_. ]/g, '_');

    const parsed = wtf(raw.text || '');
    const html = parsed.html();

    if (!html || html.length < 200) return 'skipped';

    const filePath = path.join(OUTPUT_DIR, `${safeTitle}.html`);
    fs.writeFileSync(filePath, html);

    console.log(`📝 Writing: ${safeTitle}.html`);

    return 'saved';
  } catch (err) {
    console.error(`❌ Error processing "${raw.title}": ${err.message}`);
    return 'error';
  }
}
