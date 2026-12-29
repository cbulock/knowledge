import fs from 'fs';
import path from 'path';
import { marked } from 'marked';
import { htmlToText } from 'html-to-text';

export default async function ({ files, baseDir }) {
  const docs = [];

  for (const file of files) {
    const slug = path.relative(baseDir, file).replace(/\.md$/, '').replace(/\\/g, '/');
    const markdown = fs.readFileSync(file, 'utf8');
    const html = marked(markdown);
    const text = htmlToText(html, { wordwrap: false });

    docs.push({
      slug,
      title: slug.replace(/_/g, ' '),
      content: text,
    });
  }

  return docs;
}
