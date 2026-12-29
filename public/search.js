let idx, docs;

fetch('index.json')
  .then(res => res.json())
  .then(data => {
    docs = data.docs;
    idx = lunr.Index.load(data.index);
  });

document.getElementById('search').addEventListener('input', function (e) {
  const results = idx.search(e.target.value);
  const list = document.getElementById('results');
  list.innerHTML = '';

  results.forEach(result => {
    const item = docs.find(d => d.id == result.ref);
    const li = document.createElement('li');
    li.innerHTML = `<a href="${item.path}">${item.title}</a>`;
    list.appendChild(li);
  });
});
