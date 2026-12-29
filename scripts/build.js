import fs from 'fs';
import path from 'path';
import os from 'os';
import { Piscina } from 'piscina';
import lunr from 'lunr';

import { fileURLToPath } from 'url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 📁 Paths
const contentDir = path.resolve('./content/wiki');
const outputDir = path.resolve('./public/search');
const workerPath = path.join(__dirname, 'worker.js');

const cpuCount = os.cpus().length;
const chunkSize = 5000;

const piscina = new Piscina({ filename: workerPath });

function walkMarkdownFiles(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  let files = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files = files.concat(walkMarkdownFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(fullPath);
    }
  }

  return files;
}

function chunkArray(arr, size) {
  return Array.from({ length: Math.ceil(arr.length / size) }, (_, i) =>
    arr.slice(i * size, i * size + size)
  );
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function buildIndexChunk(documents, chunkNum) {
  const idx = lunr(function () {
    this.ref('slug');
    this.field('title');
    this.field('content');

    documents.forEach((doc) => this.add(doc));
  });

  const data = {
    index: idx,
    documents: documents.map(({ slug, title }) => ({ slug, title })),
  };

  const outputPath = path.join(outputDir, `index-${chunkNum}.json`);
  fs.writeFileSync(outputPath, JSON.stringify(data));
  console.log(`✅ Wrote chunk ${chunkNum} (${documents.length} docs)`);
}

async function build() {
  console.log('📦 Building search index with workers...');

  ensureDir(outputDir);
  const allFiles = walkMarkdownFiles(contentDir);
  console.log(`🔍 Found ${allFiles.length} markdown files`);

  // Step 1: Use Piscina workers to parse documents
  const numThreads = cpuCount;
  const fileChunks = chunkArray(allFiles, numThreads);

  console.log(`🧵 Spawning ${numThreads} workers...`);
  const results = await Promise.all(
    fileChunks.map((chunk) =>
      piscina.run({ files: chunk, baseDir: contentDir })
    )
  );

  const allDocs = results.flat();
  console.log(`📄 Parsed ${allDocs.length} documents`);

  // Step 2: Build index chunks
  const indexChunks = chunkArray(allDocs, chunkSize);
  indexChunks.forEach((chunk, i) => buildIndexChunk(chunk, i));

  console.log(`🚀 Done! Wrote ${indexChunks.length} search chunks to ${outputDir}`);
}

build();
