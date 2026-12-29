"""Small offline ZIM for the collection reader integration tests."""
from libzim.writer import Creator, Item, StringProvider, Hint
import store


class Entry(Item):
    def __init__(self, path, content, mime='text/html'):
        super().__init__()
        self.path = path
        self.content = content
        self.mime = mime

    def get_path(self):
        return self.path

    def get_title(self):
        return self.path.replace('_', ' ')

    def get_mimetype(self):
        return self.mime

    def get_contentprovider(self):
        return StringProvider(self.content)

    def get_hints(self):
        return {Hint.FRONT_ARTICLE: self.mime == 'text/html'}


def install():
    store.init()
    path = store.CACHE / 'wiki.zim'
    with Creator(str(path)).config_indexing(True, 'eng') as creator:
        creator.set_mainpath('Earth')
        creator.add_item(Entry('Earth', """<!doctype html><html><body><main>
            <h1>Earth</h1><div id="mw-content-text"><div class="mw-parser-output">
            <p>Earth is a planet orbiting the <a href="Sun">Sun</a>.
            <a href="Caf%C3%A9#Origins">Coffee</a><sup><a href="#ref">[1]</a></sup></p>
            <figure><img src="./_assets_/Globe%252C.svg" width="120" height="120" alt="Earth"
             srcset="https://example.org/image 2x" onload="window.executed=true">
            <figcaption>Our planet</figcaption></figure>
            <h2 id="Origins">Origins</h2><p>Early history</p>
            <a href="https://example.org">References online</a>
            <p id="ref">A book</p><script>window.executed=true</script>
            <img src="https://example.org/x"><iframe src="/api/library"></iframe>
            <a href="javascript:alert(1)">Unsafe</a><div class="card" id="title" style="color:red">Text</div>
            </div></div><div class="zim-footer">Text under <a href="https://creativecommons.org/">CC BY-SA</a></div>
            </main></body></html>"""))
        creator.add_item(Entry('Sun', '<main><p>A nearby star.</p><a href="World">Home planet</a></main>'))
        creator.add_item(Entry('Café', '<main><h2 id="Origins">Origins</h2><p>A place for coffee.</p></main>'))
        creator.add_redirection('World', 'World', 'Earth', {})
        creator.add_item(Entry('_assets_/Globe%2C.svg',
                               '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle cx="60" cy="60" r="55" fill="teal"/></svg>',
                               'image/svg+xml'))
    return store.activate(path, dict(key='simple-archive', grp='reference', kind='zim',
                                     source='simple-archive', title='Simple English Wikipedia with images',
                                     publisher='Wikipedia contributors', version='fixture'))


if __name__ == '__main__':
    print(install())
