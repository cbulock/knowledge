CREATE TABLE articles(id INTEGER PRIMARY KEY, title TEXT UNIQUE NOT NULL, revision INTEGER, html TEXT, body TEXT);
CREATE INDEX directory ON articles(title COLLATE NOCASE);
CREATE TABLE aliases(title TEXT PRIMARY KEY, id INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE assets(name TEXT PRIMARY KEY,caption TEXT) WITHOUT ROWID;
CREATE VIRTUAL TABLE search USING fts5(title, body, content='articles', content_rowid='id');
