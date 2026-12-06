'use strict';

(function () {
  const TYPE_LABELS = { book: 'Book', movie: 'Film', tv: 'TV' };
  const TYPE_PLURALS = { book: 'Books', movie: 'Films', tv: 'TV' };
  const STATUS_LABELS = {
    book: { want: 'Want to read', in_progress: 'Reading', finished: 'Finished', dropped: 'Did not finish' },
    movie: { want: 'Watchlist', in_progress: 'Watching', finished: 'Watched', dropped: 'Dropped' },
    tv: { want: 'Watchlist', in_progress: 'Watching', finished: 'Finished', dropped: 'Dropped' }
  };
  const CREATOR_LABELS = { book: 'Author', movie: 'Director', tv: 'Created by' };
  const DATE_LABELS = {
    book: { started: 'Started reading', finished: 'Finished reading' },
    movie: { started: 'Started watching', finished: 'Watched on' },
    tv: { started: 'Started watching', finished: 'Finished watching' }
  };
  const STOPPED_LABELS = { book: 'Stopped reading', tv: 'Stopped watching' };
  const STATUS_OPTIONS = {
    book: ['want', 'in_progress', 'finished', 'dropped'],
    movie: ['want', 'finished'],
    tv: ['want', 'in_progress', 'finished', 'dropped']
  };

  const state = {
    items: [],
    dataUpdated: '',
    loading: true,
    view: 'library',
    type: 'all',
    status: 'all',
    search: '',
    sort: 'finished',
    editing: null,
    draftType: 'book',
    rating: null,
    source: null,
    lookup: [],
    lookupBusy: false,
    installPrompt: null,
    entryId: null,
    searchQuery: '',
    resultKind: 'all',
    scope: 'new',
    external: false,
    pile: 'shelf',
    watched: [],
    details: {},
    detailResult: null,
    ratings: {}
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  /* ------------------------------------------------------------- helpers */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[character]));
  }

  function attr(value) {
    return esc(value).replace(/`/g, '&#96;');
  }

  function hash(value) {
    let number = 0;
    const text = String(value || '');
    for (let index = 0; index < text.length; index += 1) {
      number = ((number * 31) + text.charCodeAt(index)) | 0;
    }
    return Math.abs(number);
  }

  function coverVars(item) {
    const seed = hash(`${item.title || ''}|${item.creator || ''}`);
    const hue = 22 + (seed % 120);
    return `--cover-a:hsl(${hue} 16% 68%);--cover-b:hsl(${hue} 14% 46%)`;
  }

  const FORMAT_NAMES = { paperback: 'Paperback', hardcover: 'Hardcover', ebook: 'E-book', audiobook: 'Audiobook' };

  function itemCover(item, className) {
    const image = item.cover ? `<img src="${attr(item.cover)}" alt="" loading="lazy" onerror="this.remove()">` : '';
    return `<span class="${className}" style="${coverVars(item)}">
      <span class="thumb-fallback">
        <span class="thumb-type">${typeLabel(item.type)}</span>
        <span class="thumb-title">${esc(item.title)}</span>
      </span>
      ${image}
    </span>`;
  }

  function renderEntry(item) {
    const creator = [item.creator, item.year].filter(Boolean).join(' · ');
    const rating = item.rating
      ? `${stars(item.rating)} <span class="entry-line">${esc(String(item.rating).replace('.0', ''))} / 5</span>`
      : '<span class="entry-line">Unrated</span>';
    const facts = [];
    if (item.type === 'book' && item.format) facts.push(FORMAT_NAMES[item.format] || item.format);
    if (item.pages) facts.push(`${item.pages} pages`);
    if (item.runtime) facts.push(`${item.runtime} min`);
    if (item.season) facts.push(`Season ${item.season}${item.seasons ? ` of ${item.seasons}` : ''}`);
    else if (item.seasons) facts.push(`${item.seasons} ${item.seasons === 1 ? 'season' : 'seasons'}`);
    const tags = (item.tags || []).length
      ? `<p class="entry-tags">${item.tags.map(tag => `#${esc(tag.replace(/\s+/g, '-'))}`).join('  ')}</p>`
      : '';
    const review = item.review ? `<p class="entry-review">${esc(item.review)}</p>` : '';
    const source = item.source_url
      ? `<p class="entry-source"><a href="${attr(item.source_url)}" target="_blank" rel="noopener">${esc(SOURCE_NAMES[item.source] || 'Source')}</a></p>`
      : '';
    $('#entry-body').innerHTML = `
      <div class="entry-top">
        ${itemCover(item, 'thumb entry-cover')}
        <div class="entry-meta">
          <p class="entry-creator">${esc(creator || typeLabel(item.type))}</p>
          <p class="entry-line"><strong>${esc(statusLabel(item))}</strong></p>
          <p class="entry-line">${esc(dateRange(item))}</p>
          <p>${rating}</p>
          ${facts.length ? `<p class="entry-line">${esc(facts.join(' · '))}</p>` : ''}
        </div>
      </div>
      ${seasonProgress(item)}
      ${entryActions(item)}
      ${review}
      ${tags}
      ${source}`;
  }

  function openEntry(id) {
    const item = state.items.find(entry => entry.id === id);
    if (!item) return;
    state.entryId = id;
    renderEntry(item);
    switchView('entry');
  }

  function stars(rating) {
    const value = Number(rating) || 0;
    const percent = Math.max(0, Math.min(100, (value / 5) * 100));
    return `<span class="stars" style="--rating-pct:${percent}%" role="img" aria-label="${value} out of 5"></span>`;
  }

  function fmtDate(iso, options) {
    if (!iso) return '';
    const date = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString(undefined, options || { month: 'short', year: 'numeric' });
  }

  function fmtFull(iso) {
    return fmtDate(iso, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function today() {
    const date = new Date();
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function typeLabel(type) {
    return TYPE_LABELS[type] || type;
  }

  function statusLabel(item) {
    return (STATUS_LABELS[item.type] && STATUS_LABELS[item.type][item.status]) || item.status;
  }

  function dateRange(item) {
    if (item.status === 'want') {
      return item.added ? `Added ${fmtDate(item.added.slice(0, 10))}` : 'On the wishlist';
    }
    if (item.status === 'in_progress') {
      return item.started ? `Since ${fmtDate(item.started)}` : 'In progress';
    }
    if (item.status === 'dropped') {
      return item.finished ? `Stopped ${fmtDate(item.finished)}` : 'Dropped';
    }
    if (item.type === 'movie') {
      return item.finished ? `Watched ${fmtDate(item.finished)}` : 'Watched';
    }
    if (item.started && item.finished) {
      const from = fmtDate(item.started);
      const to = fmtDate(item.finished);
      return from === to ? from : `${from} – ${to}`;
    }
    return item.finished ? `Finished ${fmtDate(item.finished)}` : 'Finished';
  }

  /* ------------------------------------------------------------- rendering */

  function comparator(a, b) {
    if (state.sort === 'title') {
      return String(a.title || '').localeCompare(String(b.title || ''));
    }
    if (state.sort === 'rating') {
      const ar = Number(a.rating) || 0;
      const br = Number(b.rating) || 0;
      return br - ar || String(a.title || '').localeCompare(String(b.title || ''));
    }
    if (state.sort === 'added') {
      return String(b.added || '').localeCompare(String(a.added || ''));
    }
    const af = a.finished || '';
    const bf = b.finished || '';
    if (af && bf) return bf.localeCompare(af);
    if (af) return -1;
    if (bf) return 1;
    return String(b.added || '').localeCompare(String(a.added || ''));
  }

  function filteredItems() {
    const query = (state.scope === 'library' ? state.search : '').trim().toLowerCase();
    return state.items
      .filter(item => {
        if (state.pile === 'want' ? item.status !== 'want' : item.status === 'want') return false;
        if (state.type !== 'all' && item.type !== state.type) return false;
        if (state.pile === 'shelf' && state.status !== 'all' && item.status !== state.status) return false;
        if (query) {
          const haystack = [item.title, item.creator, item.review, ...(item.tags || [])]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(query)) return false;
        }
        return true;
      })
      .sort(comparator);
  }

  function mediaRow(item) {
    const cover = item.cover
      ? `<img src="${attr(item.cover)}" alt="" loading="lazy" onerror="this.remove()">`
      : '';
    const sub = [item.creator, item.year].filter(Boolean).join(' · ');
    return `<button type="button" class="media-row" data-id="${attr(item.id)}">
      <span class="thumb" style="${coverVars(item)}">
        <span class="thumb-fallback">
          <span class="thumb-type">${typeLabel(item.type)}</span>
          <span class="thumb-title">${esc(item.title)}</span>
        </span>
        ${cover}
      </span>
      <span class="row-main">
        <span class="row-top">
          <span class="status-pill status-${attr(item.status)}">${esc(statusLabel(item))}</span>
          ${item.season ? `<span class="season-pill">Season ${esc(item.season)}</span>` : ''}
        </span>
        <span class="row-title">${esc(item.title)}</span>
        <span class="row-sub">${esc(sub)}</span>
        <span class="row-meta">
          ${item.rating ? stars(item.rating) : '<span class="muted">Unrated</span>'}
          <span class="dot">·</span>
          ${esc(dateRange(item))}
        </span>
      </span>
    </button>`;
  }

  function pileItems(pile = state.pile) {
    return state.items.filter(item => (pile === 'want' ? item.status === 'want' : item.status !== 'want'));
  }

  function updateCounts() {
    const pile = pileItems();
    const counts = { all: pile.length, book: 0, movie: 0, tv: 0 };
    for (const item of pile) {
      counts[item.type] = (counts[item.type] || 0) + 1;
    }
    $$('[data-count]').forEach(element => {
      element.textContent = counts[element.dataset.count] || 0;
    });
    $('[data-pile-count="shelf"]').textContent = pileItems('shelf').length;
    $('[data-pile-count="want"]').textContent = pileItems('want').length;
  }

  function syncPileButtons() {
    $$('#pile-filter button').forEach(button => {
      const active = button.dataset.pile === state.pile;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function renderLibrary() {
    renderLibraryList();
    renderCurrent();
    updateLibraryView();
  }

  function renderLibraryList() {
    updateCounts();
    updateFilterCount();
    const list = $('#item-list');
    const empty = $('#empty-state');
    const resultCount = $('#result-count');

    if (state.loading) {
      list.innerHTML = '<p class="muted" style="padding:30px 0;text-align:center">Loading the shelf…</p>';
      empty.hidden = true;
      resultCount.textContent = '';
      return;
    }

    const items = filteredItems();
    const filtering = state.type !== 'all' || state.status !== 'all' || Boolean(state.search.trim());
    resultCount.textContent = filtering && items.length
      ? `${items.length} ${items.length === 1 ? 'entry' : 'entries'}`
      : '';

    if (!pileItems().length) {
      list.innerHTML = '';
      empty.hidden = false;
      if (state.pile === 'want') {
        $('#empty-title').textContent = 'Nothing on your want list yet.';
        $('#empty-copy').textContent = 'Search for a book, film or show and add it here.';
      } else {
        $('#empty-title').textContent = 'Your shelf is empty.';
        $('#empty-copy').textContent = "Add the first book, film, or show you've finished.";
      }
      $('#empty-action').textContent = 'Search for one';
      $('#empty-action').dataset.action = 'add';
      return;
    }

    if (!items.length) {
      list.innerHTML = '';
      empty.hidden = false;
      $('#empty-title').textContent = 'Nothing matches those filters.';
      $('#empty-copy').textContent = 'Try a different type, status, or search term.';
      $('#empty-action').textContent = 'Clear filters';
      $('#empty-action').dataset.action = 'clear';
      return;
    }

    empty.hidden = true;
    const groups = state.type === 'all' ? ['book', 'movie', 'tv'] : [state.type];
    let html = '';
    for (const type of groups) {
      const group = items.filter(item => item.type === type);
      if (!group.length) continue;
      html += `<section class="list-section">
        <div class="list-section-head"><h2>${TYPE_PLURALS[type]}</h2><span>${group.length}</span></div>
        <div class="list">${group.map(mediaRow).join('')}</div>
      </section>`;
    }
    list.innerHTML = html;
  }

  function barRow(label, value, max) {
    const percent = max ? Math.round((value / max) * 100) : 0;
    return `<div class="bar-row">
      <span>${esc(label)}</span>
      <span class="bar-track"><span class="bar-fill" style="width:${percent}%"></span></span>
      <span>${value}</span>
    </div>`;
  }

  function renderStats() {
    const box = $('#stats-content');
    if (!state.items.length) {
      box.innerHTML = '<div class="empty"><p>No stats yet.</p><p class="muted">Add a few entries and this page will fill up.</p></div>';
      return;
    }

    const year = new Date().getFullYear();
    const finishedThisYear = state.items.filter(item =>
      item.status === 'finished' && (item.finished || '').startsWith(String(year)));
    const booksFinished = finishedThisYear.filter(item => item.type === 'book');
    const rated = state.items.filter(item => Number(item.rating) > 0);
    const average = rated.length
      ? rated.reduce((sum, item) => sum + Number(item.rating), 0) / rated.length
      : 0;
    const counts = { book: 0, movie: 0, tv: 0 };
    for (const item of state.items) counts[item.type] = (counts[item.type] || 0) + 1;
    const current = state.items.filter(item => item.status === 'in_progress');

    const stat = (value, label) => `<div class="stat-card">
      <span class="stat-value">${value}</span><span class="stat-label">${label}</span>
    </div>`;

    let html = `<div class="stats-grid">
      ${stat(finishedThisYear.length, `Finished in ${year}`)}
      ${stat(counts.book, 'Books')}
      ${stat(counts.movie, 'Films')}
      ${stat(counts.tv, 'Shows')}
      ${stat(average ? average.toFixed(1) : '—', 'Average rating')}
      ${stat(state.items.length, 'Total entries')}
    </div>`;

    if (current.length) {
      html += `<section class="stats-section"><h2>Currently</h2><div class="current-list">`;
      for (const item of current) {
        html += `<div class="current-item">
          <span class="thumb" style="${coverVars(item)}">
            <span class="thumb-fallback"><span class="thumb-title">${esc(item.title)}</span></span>
          </span>
          <span class="current-copy">
            <span class="current-title">${esc(item.title)}</span>
            <span class="current-meta">${typeLabel(item.type)}${item.started ? ' · since ' + fmtDate(item.started) : ''}</span>
          </span>
        </div>`;
      }
      html += '</div></section>';
    }

    html += `<section class="stats-section"><h2>By type</h2>
      ${barRow('Books', counts.book, state.items.length)}
      ${barRow('Films', counts.movie, state.items.length)}
      ${barRow('TV', counts.tv, state.items.length)}
    </section>`;

    const ratings = [5, 4, 3, 2, 1].map(number => ({
      label: number === 1 ? '1 star' : `${number} stars`,
      count: state.items.filter(item => item.rating && Math.round(Number(item.rating)) === number).length
    }));
    const max = Math.max(1, ...ratings.map(row => row.count));
    html += `<section class="stats-section"><h2>Ratings</h2>
      ${ratings.map(row => barRow(row.label, row.count, max)).join('')}
    </section>`;

    box.innerHTML = html;
  }

  function renderAll() {
    renderLibrary();
    renderStats();
    updateHeader();
  }

  /* ---------------------------------------------------------------- views */

  function updateHeader() {
    const title = $('#view-title');
    const eyebrow = $('#eyebrow');
    if (state.view === 'settings') {
      title.textContent = 'Settings';
      eyebrow.textContent = 'Preferences';
    } else if (state.view === 'entry') {
      const item = state.items.find(entry => entry.id === state.entryId);
      title.textContent = item ? item.title : 'Entry';
      eyebrow.textContent = item ? [typeLabel(item.type), item.season ? `Season ${item.season}` : '', statusLabel(item)].filter(Boolean).join(' · ') : '';
    } else if (state.view === 'add') {
      title.textContent = state.editing ? 'Edit entry' : 'Add entry';
      eyebrow.textContent = state.editing ? 'Update the record' : 'New on the shelf';
    } else if (state.view === 'stats') {
      title.textContent = 'Stats';
      eyebrow.textContent = 'The shelf in numbers';
    } else if (state.external) {
      title.textContent = 'Search';
      eyebrow.textContent = 'Books, films & shows';
    } else {
      title.textContent = 'Library';
      eyebrow.textContent = '';
    }
    eyebrow.hidden = !eyebrow.textContent;
  }

  function switchView(view) {
    state.view = view;
    $$('.view').forEach(section => {
      section.hidden = section.id !== `view-${view}`;
    });
    $$('.tabbar button').forEach(button => {
      const shown = view === 'entry' || view === 'add' ? 'library' : view;
      button.classList.toggle('active', button.dataset.view === shown);
    });
    updateHeader();
    window.scrollTo(0, 0);
  }

  function goToStart() {
    state.lookup = [];
    state.searchQuery = '';
    state.search = '';
    state.pile = 'shelf';
    state.type = 'all';
    state.resultKind = 'all';
    syncPileButtons();
    $$('#type-filter button').forEach(button => {
      button.classList.toggle('active', button.dataset.type === 'all');
    });
    $('#search').value = '';
    $('#clear-search').hidden = true;
    setScope('new');
    showExternal(false);
    saveFilters();
    switchView('library');
    renderLibrary();
  }

  function showForm() {
    $('#back-btn').hidden = Boolean(state.editing);
    updateHeader();
  }

  function showExternal(on) {
    state.external = on;
    if (on) renderLookup();
    updateLibraryView();
    updateHeader();
  }

  function currentItems() {
    return state.items
      .filter(item => item.status === 'in_progress')
      .filter(item => state.type === 'all' || item.type === state.type)
      .sort((x, y) => String(y.started || y.added || '').localeCompare(String(x.started || x.added || '')));
  }

  function updateLibraryView() {
    const external = state.external;
    $('#external').hidden = !external;
    $('#library-body').hidden = external;
    $('#current').hidden = external || state.pile !== 'shelf' || !currentItems().length;
    $('#filter-open').hidden = external;
    $('#lookup-btn').hidden = external || state.scope !== 'new';
    if (external) $('#empty-state').hidden = true;
    $('#search').placeholder = state.scope === 'library' ? 'Search my library' : 'Find a book, film or show';
  }

  function setScope(scope) {
    state.scope = scope;
    $$('#search-scope button').forEach(button => {
      const active = button.dataset.scope === scope;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    if (scope === 'library') {
      state.external = false;
      state.search = $('#search').value.trim();
    } else {
      state.search = '';
      $('#search').value = '';
      $('#clear-search').hidden = true;
    }
    renderLibrary();
  }

  function renderCurrent() {
    const items = currentItems();
    $('#current-count').textContent = items.length ? `${items.length} in progress` : '';
    $('#current-list').innerHTML = items.map(item => `
      <div class="now-row">
        <button type="button" class="now-main" data-open="${attr(item.id)}">
          ${itemCover(item, 'thumb now-cover')}
          <span class="now-copy">
            <span class="now-title">${esc(item.title)}</span>
            <span class="now-meta">${esc(typeLabel(item.type))}${item.season ? ` · Season ${esc(item.season)}` : ''} · ${esc(item.started ? `since ${fmtDate(item.started)}` : 'in progress')}</span>
          </span>
        </button>
      </div>`).join('');
  }

  const QUICK = {
    start: item => ({ status: 'in_progress', started: item.started || today() }),
    finished: () => ({ status: 'finished', finished: today() }),
    dropped: () => ({ status: 'dropped', finished: today() })
  };
  const QUICK_TOAST = { start: 'Started', finished: 'Marked finished', dropped: 'Marked dropped' };

  async function saveChange(id, payload) {
    const response = await fetch(`/api/items/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not update');
    const index = state.items.findIndex(entry => entry.id === id);
    if (index >= 0) state.items[index] = data;
    renderAll();
    if (state.view === 'entry') renderEntry(data);
    return data;
  }

  async function quickUpdate(id, action) {
    const item = state.items.find(entry => entry.id === id);
    if (!item || !QUICK[action]) return;
    const before = { status: item.status, started: item.started || '', finished: item.finished || '' };
    try {
      await saveChange(id, QUICK[action](item));
      toast(QUICK_TOAST[action], { label: 'Undo', run: () => undoChange(id, before) });
    } catch (error) {
      toast(error.message || 'Could not update');
    }
  }

  async function undoChange(id, before) {
    try {
      await saveChange(id, before);
      toast('Undone');
    } catch (error) {
      toast(error.message || 'Could not undo');
    }
  }

  async function addToWant() {
    const result = state.detailResult;
    if (!result) return;
    const extra = state.details[`${result.source}|${result.source_id}`] || {};
    const payload = {
      type: result.type,
      title: result.title,
      creator: result.creator || extra.creator || '',
      year: result.year,
      cover: result.cover,
      pages: result.pages,
      runtime: result.runtime || extra.runtime,
      seasons: result.seasons || extra.seasons,
      season: '' ,
      status: 'want',
      source: result.source,
      source_id: result.source_id,
      source_url: result.source_url,
      details: { synopsis: extra.synopsis, genres: extra.genres, cast: extra.cast }
    };
    closeDetail();
    toast('Adding to Want…');
    try {
      const response = await fetch('/api/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not add');
      state.items.push(data);
      toast('Added to Want', { label: 'Undo', run: () => removeItem(data.id) });
      renderAll();
      renderLookup();
    } catch (error) {
      toast(error.message || 'Could not add');
    }
  }

  async function removeItem(id) {
    try {
      const response = await fetch(`/api/items/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not remove');
      state.items = state.items.filter(entry => entry.id !== id);
      toast('Removed');
      renderAll();
      renderLookup();
    } catch (error) {
      toast(error.message || 'Could not remove');
    }
  }

  function seasonCount(item) {
    const watched = Array.isArray(item.seasons_watched) ? item.seasons_watched : [];
    return Math.max(Number(item.seasons) || 0, item.season || 0, ...watched, 0);
  }

  function seasonProgress(item) {
    if (item.type !== 'tv') return '';
    const total = seasonCount(item);
    if (!total) return '';
    const watched = new Set(Array.isArray(item.seasons_watched) ? item.seasons_watched : []);
    const current = Number(item.season) || 0;
    const buttons = Array.from({ length: Math.min(total, 30) }, (_, index) => {
      const number = index + 1;
      const classes = ['season-dot'];
      if (watched.has(number)) classes.push('watched');
      if (number === current) classes.push('current');
      return `<button type="button" class="${classes.join(' ')}" data-season="${number}" aria-pressed="${watched.has(number)}" aria-label="Season ${number}${watched.has(number) ? ', watched' : ''}">${number}</button>`;
    }).join('');
    const count = watched.size;
    const note = count ? `${count} of ${total} watched` : 'No seasons marked watched yet';
    return `<div class="entry-seasons">
      <div class="season-strip">${buttons}</div>
      <p class="entry-line">${esc(note)}${current ? ` · on season ${current}` : ''}</p>
    </div>`;
  }

  async function toggleSeason(id, number) {
    const item = state.items.find(entry => entry.id === id);
    if (!item) return;
    const watched = new Set(Array.isArray(item.seasons_watched) ? item.seasons_watched : []);
    watched.has(number) ? watched.delete(number) : watched.add(number);
    try {
      await saveChange(id, { seasons_watched: [...watched].sort((a, b) => a - b) });
      toast(watched.has(number) ? `Season ${number} watched` : `Season ${number} unmarked`);
    } catch (error) {
      toast(error.message || 'Could not update');
    }
  }

  function renderSeasonWatch() {
    const box = $('#season-watch');
    if (!box) return;
    const total = Number($('#seasons').value) || 0;
    const current = Number($('#season').value) || 0;
    if (!total) {
      box.innerHTML = '';
      $('#season-watch-note').textContent = 'Set “seasons in series” to mark progress.';
      return;
    }
    box.innerHTML = Array.from({ length: Math.min(total, 30) }, (_, index) => {
      const number = index + 1;
      const classes = ['season-dot'];
      if (state.watched.includes(number)) classes.push('watched');
      if (number === current) classes.push('current');
      return `<button type="button" class="${classes.join(' ')}" data-season-pick="${number}" aria-pressed="${state.watched.includes(number)}">${number}</button>`;
    }).join('');
    $('#season-watch-note').textContent = state.watched.length
      ? `${state.watched.length} of ${total} marked watched`
      : 'Tap a number to mark it watched.';
  }

  function entryActions(item) {
    if (item.status === 'want') {
      const label = item.type === 'movie' ? 'Mark watched' : item.type === 'tv' ? 'Start watching' : 'Start reading';
      const action = item.type === 'movie' ? 'finished' : 'start';
      return `<div class="entry-actions"><button type="button" class="btn primary" data-entry-action="${action}">${label}</button></div>`;
    }
    if (item.status === 'in_progress') {
      return `<div class="entry-actions">
        <button type="button" class="btn primary" data-entry-action="finished">Finished</button>
        <button type="button" class="btn ghost" data-entry-action="dropped">Dropped</button>
      </div>`;
    }
    return '';
  }

  /* ---------------------------------------------------------------- form */

  function setRating(value) {
    const number = Number(value) || 0;
    state.rating = number > 0 ? Math.round(number * 4) / 4 : null;
    $('#rating-range').value = String(state.rating || 0);
    const percent = state.rating ? (state.rating / 5) * 100 : 0;
    $('#rating-display').style.setProperty('--rating-pct', `${percent}%`);
    $('#rating-label').textContent = state.rating
      ? `${String(state.rating).replace('.0', '')} / 5`
      : 'No rating';
  }

  function applyTypeUI(type, options = {}) {
    state.draftType = type;
    $$('#form-type button').forEach(button => {
      button.classList.toggle('active', button.dataset.type === type);
    });

    $('#creator-label').textContent = CREATOR_LABELS[type];
    $('#started-label').textContent = DATE_LABELS[type].started;
    $('.field-pages').hidden = type !== 'book';
    $('.field-format').hidden = type !== 'book';
    $('.field-runtime').hidden = type !== 'movie';
    $('.field-seasons').hidden = type !== 'tv';
    $('.field-season').hidden = type !== 'tv';
    $('.field-season-watch').hidden = type !== 'tv';
    renderSeasonWatch();

    const allowed = STATUS_OPTIONS[type].slice();
    const desired = options.status || 'want';
    if (!allowed.includes(desired) && options.keepInvalid) allowed.push(desired);
    $('#status-buttons').innerHTML = allowed
      .map(value => `<button type="button" data-status="${value}">${esc(STATUS_LABELS[type][value] || value)}</button>`)
      .join('');
    setStatus(allowed.includes(desired) ? desired : allowed[0]);
  }

  function setStatus(status) {
    $('#status').value = status;
    $$('#status-buttons button').forEach(button => {
      const active = button.dataset.status === status;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    updateDateFields();
  }

  function updateDateFields() {
    const status = $('#status').value;
    const type = state.draftType;
    const showStarted = type !== 'movie' && ['in_progress', 'finished', 'dropped'].includes(status);
    const showFinished = ['finished', 'dropped'].includes(status);
    $('.field-started').hidden = !showStarted;
    $('.field-finished').hidden = !showFinished;
    $('#finished-label').textContent = status === 'dropped' && STOPPED_LABELS[type]
      ? STOPPED_LABELS[type]
      : DATE_LABELS[type].finished;
  }

  function setFormat(value) {
    $('#format').value = value;
    $$('#format-buttons button').forEach(button => {
      const active = button.dataset.format === value;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function fillStatusDates(status) {
    if (status === 'finished' && !$('#finished').value) {
      $('#finished').value = today();
    }
    if (status === 'in_progress' && state.draftType !== 'movie' && !$('#started').value) {
      $('#started').value = today();
    }
  }

  function resetForm() {
    state.editing = null;
    state.rating = null;
    state.source = null;
    state.lookup = [];
    state.lookupBusy = false;
    state.watched = [];
    $('#entry-form').reset();
    applyTypeUI(state.type === 'all' ? 'book' : state.type, { status: 'finished' });
    fillStatusDates($('#status').value);
    setFormat('paperback');
    setRating(0);
    $('#lookup-results').innerHTML = '';
    $('#delete-btn').hidden = true;
    $('#cancel-btn').hidden = true;
    $('#save-btn').textContent = 'Save';
    updateHeader();
  }

  function populateForm(item) {
    if (!item) return;
    state.editing = item.id;
    state.rating = item.rating || null;
    state.source = item.source
      ? { source: item.source, source_id: item.source_id || '', source_url: item.source_url || '' }
      : null;
    state.lookup = [];
    state.lookupBusy = false;

    $('#entry-form').reset();
    $('#title').value = item.title || '';
    $('#creator').value = item.creator || '';
    $('#year').value = item.year || '';
    setFormat(item.format || '');
    $('#pages').value = item.pages || '';
    $('#runtime').value = item.runtime || '';
    $('#seasons').value = item.seasons || '';
    $('#season').value = item.season || '';
    state.watched = Array.isArray(item.seasons_watched) ? item.seasons_watched.slice() : [];
    $('#started').value = item.started || '';
    $('#finished').value = item.finished || '';
    $('#review').value = item.review || '';
    $('#tags').value = (item.tags || []).join(', ');
    $('#cover').value = item.cover || '';

    applyTypeUI(item.type, { status: item.status, keepInvalid: true });
    setRating(item.rating || 0);
    $('#lookup-results').innerHTML = '';
    $('#delete-btn').hidden = false;
    $('#cancel-btn').hidden = false;
    $('#save-btn').textContent = 'Save';
    switchView('add');
    showForm();
  }

  function collectForm() {
    const status = $('#status').value;
    let started = $('#started').value;
    let finished = $('#finished').value;
    if (status === 'want') {
      started = '';
      finished = '';
    }
    if (status === 'in_progress') finished = '';
    if (state.draftType === 'movie') started = '';
    return {
      type: state.draftType,
      title: $('#title').value.trim(),
      creator: $('#creator').value.trim(),
      year: $('#year').value,
      status,
      rating: state.rating,
      started,
      finished,
      format: $('#format').value,
      pages: $('#pages').value,
      runtime: $('#runtime').value,
      seasons: $('#seasons').value,
      season: $('#season').value,
      seasons_watched: state.watched,
      review: $('#review').value.trim(),
      tags: $('#tags').value.split(',').map(tag => tag.trim()).filter(Boolean),
      cover: $('#cover').value.trim(),
      source: state.source ? state.source.source : '',
      source_id: state.source ? state.source.source_id : '',
      source_url: state.source ? state.source.source_url : ''
    };
  }

  async function saveEntry(event) {
    event.preventDefault();
    const payload = collectForm();
    if (!payload.title) {
      toast('Add a title first');
      $('#title').focus();
      return;
    }
    if (payload.started && payload.finished && payload.finished < payload.started) {
      toast('The finish date is before the start date');
      return;
    }
    if (payload.started > today() || payload.finished > today()) {
      toast('Dates can’t be in the future');
      return;
    }
    if (!state.editing) {
      const twin = state.items.find(item =>
        item.type === payload.type
        && item.title.toLowerCase() === payload.title.toLowerCase()
        && (item.season || null) === (Number(payload.season) || null));
      if (twin && !window.confirm(`“${twin.title}${twin.season ? ` — season ${twin.season}` : ''}” is already in your library. Add it again?`)) return;
    }

    const button = $('#save-btn');
    const editing = state.editing;
    button.disabled = true;
    button.textContent = 'Saving…';

    try {
      const response = await fetch(
        editing ? `/api/items/${encodeURIComponent(editing)}` : '/api/items',
        {
          method: editing ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not save');

      if (editing) {
        const index = state.items.findIndex(item => item.id === data.id);
        if (index >= 0) state.items[index] = data;
        else state.items.push(data);
      } else {
        state.items.push(data);
      }
      toast(editing ? 'Entry updated' : 'Entry added');
      state.editing = null;
      resetForm();
      if (!editing) {
        state.external = false;
        $('#search').value = '';
        $('#clear-search').hidden = true;
        state.search = '';
      }
      renderAll();
      if (editing) openEntry(data.id);
      else switchView('library');
    } catch (error) {
      toast(error.message || 'Could not save');
    } finally {
      button.disabled = false;
      button.textContent = 'Save';
    }
  }

  async function deleteEntry() {
    const item = state.items.find(entry => entry.id === state.editing);
    if (!item) return;
    if (!window.confirm(`Delete “${item.title}”? This cannot be undone.`)) return;

    const button = $('#delete-btn');
    button.disabled = true;
    try {
      const response = await fetch(`/api/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not delete');
      state.items = state.items.filter(entry => entry.id !== item.id);
      toast('Entry deleted');
      state.editing = null;
      resetForm();
      switchView('library');
      renderAll();
    } catch (error) {
      toast(error.message || 'Could not delete');
    } finally {
      button.disabled = false;
    }
  }

  /* --------------------------------------------------------------- lookup */

  function findOwned(result) {
    const title = String(result.title || '').toLowerCase();
    return state.items.find(item =>
      item.type === result.type
      && String(item.title || '').toLowerCase() === title
      && (!item.year || !result.year || Number(item.year) === Number(result.year)));
  }

  function ratingChips(rating) {
    if (!rating) return '';
    const chips = [];
    if (rating.imdb) chips.push(`<span class="rating-chip">IMDb ${esc(rating.imdb)}</span>`);
    if (rating.rt) chips.push(`<span class="rating-chip">RT ${esc(rating.rt)}</span>`);
    if (rating.metascore) chips.push(`<span class="rating-chip">Meta ${esc(rating.metascore)}</span>`);
    return chips.length ? `<span class="rating-chips">${chips.join('')}</span>` : '';
  }

  async function loadRatings(results) {
    const ids = results
      .filter(result => result.source === 'imdb' && result.source_id)
      .map(result => result.source_id)
      .filter(id => !(id in state.ratings));
    if (!ids.length) return;
    try {
      const response = await fetch(`/api/ratings?ids=${encodeURIComponent([...new Set(ids)].join(','))}`);
      const data = await response.json();
      if (!data.ratings) return;
      Object.assign(state.ratings, data.ratings);
      renderLookup();
      if (state.detailResult && $('#detail-dialog').open) renderDetail(state.detailResult);
    } catch (error) {
      /* scores are optional */
    }
  }

  function renderKindTabs() {
    const box = $('#result-kind');
    const kinds = new Set(state.lookup.map(result => result.type));
    box.hidden = state.lookupBusy || kinds.size < 2;
    if (box.hidden) return;
    const count = kind => (kind === 'all' ? state.lookup.length : state.lookup.filter(result => result.type === kind).length);
    box.innerHTML = ['all', 'book', 'movie', 'tv']
      .filter(kind => kind === 'all' || count(kind))
      .map(kind => `<button type="button" class="${kind === state.resultKind ? 'active' : ''}" data-result-kind="${kind}">${KIND_NAMES[kind]} <span class="count">${count(kind)}</span></button>`)
      .join('');
  }

  function renderLookup() {
    const box = $('#lookup-results');
    renderKindTabs();
    if (state.lookupBusy) {
      box.innerHTML = '<p class="lookup-note">Searching…</p>';
      return;
    }
    if (!state.lookup.length) {
      box.innerHTML = '';
      return;
    }
    const visible = state.lookup
      .map((result, index) => ({ result, index }))
      .filter(({ result }) => state.resultKind === 'all' || result.type === state.resultKind);
    box.innerHTML = visible.map(({ result, index }) => {
      const cover = result.cover
        ? `<img class="lookup-cover" src="${attr(result.cover)}" alt="" loading="lazy" onerror="this.remove()">`
        : '<span class="lookup-cover"></span>';
      const cast = result.creator || (result.description ? `Starring ${result.description}` : '');
      const sub = [typeLabel(result.type), cast, result.year].filter(Boolean).join(' · ');
      const owned = findOwned(result);
      const tag = owned ? `<span class="lookup-owned">In your library · ${esc(statusLabel(owned))}</span>` : '';
      const scores = result.source === 'imdb' ? ratingChips(state.ratings[result.source_id]) : '';
      return `<button type="button" class="lookup-result" data-index="${index}">
        ${cover}
        <span class="lookup-copy">
          <span class="lookup-title">${esc(result.title)}</span>
          <span class="lookup-sub">${esc(sub)}</span>
          ${scores}
          ${tag}
        </span>
        <span class="lookup-chevron" aria-hidden="true">›</span>
      </button>`;
    }).join('');
  }

  function detailCover(result) {
    const image = result.cover ? `<img src="${attr(result.cover)}" alt="" onerror="this.remove()">` : '';
    return `<span class="thumb detail-cover" style="${coverVars(result)}">
      <span class="thumb-fallback">
        <span class="thumb-type">${typeLabel(result.type)}</span>
        <span class="thumb-title">${esc(result.title)}</span>
      </span>
      ${image}
    </span>`;
  }

  const SOURCE_NAMES = { imdb: 'View on IMDb', openlibrary: 'View on Open Library', tmdb: 'View on TMDB', storygraph: 'StoryGraph' };

  function detailHtml(result, owned, extra) {
    const creator = result.creator || (extra && extra.creator) || '';
    const cast = !creator && result.description ? `Starring ${result.description}` : '';
    const runtime = result.runtime || (extra && extra.runtime);
    const seasons = result.seasons || (extra && extra.seasons);
    const facts = [];
    if (result.pages) facts.push(['Pages', result.pages]);
    if (runtime) facts.push(['Runtime', `${runtime} min`]);
    if (seasons) facts.push(['Seasons', seasons]);

    let synopsis;
    const text = (extra && extra.synopsis) || (result.source === 'tmdb' ? result.description : '');
    if (text) synopsis = `<p class="detail-synopsis">${esc(text)}</p>`;
    else if (!extra) synopsis = '<p class="detail-note">Loading synopsis…</p>';
    else if (extra.error) synopsis = `<p class="detail-note">${esc(extra.error)}</p>`;
    else synopsis = '<p class="detail-note">No synopsis available.</p>';

    const action = owned
      ? `<div class="detail-owned">
           <span>In your library · ${esc(statusLabel(owned))}</span>
           <button type="button" class="btn ghost" data-action="owned">Open entry</button>
         </div>`
      : `<div class="detail-add">
           <button type="button" class="btn" data-action="want">Add to Want</button>
           <button type="button" class="btn" data-action="log">Log it</button>
         </div>`;
    const scores = result.source === 'imdb' ? ratingChips(state.ratings[result.source_id]) : '';
    const credit = scores ? '<p class="detail-credit">Scores from OMDb</p>' : '';
    const link = result.source_url
      ? `<a class="detail-link" href="${attr(result.source_url)}" target="_blank" rel="noopener">${esc(SOURCE_NAMES[result.source] || 'Open source')}</a>`
      : '';

    return `<button type="button" class="sheet-close" data-action="close" aria-label="Close">×</button>
      <div class="detail-head">
        ${detailCover(result)}
        <div class="detail-title-block">
          <p class="detail-type">${typeLabel(result.type)}</p>
          <h2>${esc(result.title)}</h2>
          <p class="detail-sub">${esc([creator || cast, result.year].filter(Boolean).join(' · '))}</p>
          ${scores}
          ${facts.length ? `<p class="detail-facts">${facts.map(([k, v]) => `<span>${esc(k)} <strong>${esc(v)}</strong></span>`).join('')}</p>` : ''}
        </div>
      </div>
      ${synopsis}
      <div class="detail-actions">${action}</div>
      ${credit}
      ${link}`;
  }

  function renderDetail(result) {
    const extra = state.details[`${result.source}|${result.source_id}`];
    $('#detail-body').innerHTML = detailHtml(result, findOwned(result), extra);
  }

  function openDetail(index) {
    const result = state.lookup[index];
    if (!result) return;
    state.detailResult = result;
    const dialog = $('#detail-dialog');
    renderDetail(result);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    loadDetail(result);
    loadRatings([result]);
  }

  async function loadDetail(result) {
    const key = `${result.source}|${result.source_id}`;
    const cached = state.details[key];
    if (cached && !cached.error) return;
    if (!['imdb', 'openlibrary'].includes(result.source) || !result.source_id) {
      state.details[key] = {};
      renderDetail(result);
      return;
    }
    try {
      const params = new URLSearchParams({ source: result.source, type: result.type, id: result.source_id });
      const response = await fetch(`/api/details?${params}`);
      const data = await response.json();
      state.details[key] = response.ok && !data.error ? data : { error: data.error || 'Could not load the synopsis' };
    } catch (error) {
      state.details[key] = { error: 'Could not load the synopsis — you are offline' };
    }
    if (state.detailResult === result && $('#detail-dialog').open) renderDetail(result);
  }

  function closeDetail() {
    $('#detail-dialog').close();
  }

  function addFromDetail() {
    const result = state.detailResult;
    const index = state.lookup.indexOf(result);
    closeDetail();
    if (index >= 0) useLookup(index, { status: 'finished' });
  }

  function openOwned() {
    const owned = findOwned(state.detailResult);
    closeDetail();
    if (owned) populateForm(owned);
  }

  const KIND_NAMES = { all: 'All', book: 'Books', movie: 'Films', tv: 'TV' };

  function startSearch() {
    const query = $('#search').value.trim();
    if (!query) {
      toast('Type something to search for');
      return;
    }
    state.searchQuery = query;
    state.resultKind = 'all';
    $('#search').blur();
    showExternal(true);
    doLookup();
  }

  async function doLookup() {
    const query = state.searchQuery;
    if (!query) return;
    state.lookup = [];
    state.lookupBusy = true;
    $('#lookup-kind').textContent = `Results for “${query}”`;
    $('#lookup-meta').hidden = false;
    renderLookup();
    try {
      const response = await fetch(`/api/lookup?type=all&q=${encodeURIComponent(query)}`);
      const data = await response.json();
      state.lookup = Array.isArray(data.results) ? data.results : [];
      if (data.error) toast(data.error);
      else if (!state.lookup.length) toast('No matches — add it by hand instead');
    } catch (error) {
      state.lookup = [];
      toast('Lookup unavailable — add it by hand');
    } finally {
      state.lookupBusy = false;
      renderLookup();
      loadRatings(state.lookup);
    }
  }

  async function fillDetails(result) {
    try {
      const params = new URLSearchParams({ source: result.source, type: result.type, id: result.source_id });
      const response = await fetch(`/api/details?${params}`);
      const data = await response.json();
      if (!response.ok || data.error) {
        if (data.error) toast(data.error);
        return;
      }
      if ($('#title').value !== result.title) return;
      if (data.creator && !$('#creator').value) $('#creator').value = data.creator;
      if (data.runtime && !$('#runtime').value) $('#runtime').value = data.runtime;
      if (data.seasons && !$('#seasons').value) $('#seasons').value = data.seasons;
    } catch (error) {
      /* offline: the fields stay editable */
    }
  }

  function useLookup(index, options = {}) {
    const result = state.lookup[index];
    if (!result) return;
    applyTypeUI(result.type || state.draftType, { status: options.status || $('#status').value });
    switchView('add');
    $('#title').value = result.title || '';
    $('#creator').value = result.creator || '';
    $('#year').value = result.year || '';
    $('#cover').value = result.cover || '';
    $('#pages').value = result.pages || '';
    $('#runtime').value = result.runtime || '';
    $('#seasons').value = result.seasons || '';
    $('#season').value = '';
    $('#started').value = '';
    $('#finished').value = '';
    fillStatusDates($('#status').value);
    if (result.type === 'book' && !$('#format').value) setFormat('paperback');
    state.source = {
      source: result.source || '',
      source_id: result.source_id || '',
      source_url: result.source_url || ''
    };
    showForm();
    toast('Filled in — check the details and save');
    if (result.source === 'imdb' && result.source_id) fillDetails(result);
  }

  /* ---------------------------------------------------------------- theme */

  const THEME_KEY = 'shelf-theme';

  function themeChoice() {
    try {
      return localStorage.getItem(THEME_KEY) || 'light';
    } catch (error) {
      return 'light';
    }
  }

  function applyTheme(choice) {
    const root = document.documentElement;
    if (choice === 'light' || choice === 'dark') root.dataset.theme = choice;
    else delete root.dataset.theme;
    const background = getComputedStyle(root).getPropertyValue('--bg').trim();
    $$('meta[name="theme-color"]').forEach(meta => meta.setAttribute('content', background));
    $$('#theme-choice button').forEach(button => {
      const active = button.dataset.themeChoice === choice;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function showBackupNote() {
    let last = '';
    try {
      last = localStorage.getItem('shelf-last-backup') || '';
    } catch (error) {
      /* private mode */
    }
    $('#backup-note').textContent = last
      ? `Last downloaded on this device: ${fmtFull(last.slice(0, 10))}`
      : 'No backup downloaded from this device yet.';
  }

  function chooseTheme(choice) {
    try {
      localStorage.setItem(THEME_KEY, choice);
    } catch (error) {
      /* private mode: the choice lasts for this visit only */
    }
    applyTheme(choice);
  }

  /* ---------------------------------------------------------------- toast */

  let toastTimer = null;

  function toast(message, action = null) {
    const element = $('#toast');
    element.textContent = message;
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'toast-action';
      button.textContent = action.label;
      button.addEventListener('click', () => {
        element.classList.remove('show');
        action.run();
      }, { once: true });
      element.append(button);
    }
    element.classList.toggle('has-action', Boolean(action));
    element.hidden = false;
    requestAnimationFrame(() => element.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      element.classList.remove('show');
    }, action ? 5000 : 2800);
  }

  /* --------------------------------------------------------------- filters */

  function saveFilters() {
    try {
      localStorage.setItem('shelf-filters', JSON.stringify({
        pile: state.pile,
        type: state.type,
        status: state.status,
        sort: state.sort
      }));
    } catch (error) {
      /* private mode - ignore */
    }
  }

  function restoreFilters() {
    try {
      const saved = JSON.parse(localStorage.getItem('shelf-filters') || '{}');
      if (['all', 'book', 'movie', 'tv'].includes(saved.type)) state.type = saved.type;
      if (['shelf', 'want'].includes(saved.pile)) state.pile = saved.pile;
      if (['all', 'in_progress', 'finished', 'dropped'].includes(saved.status)) state.status = saved.status;
      if (['finished', 'added', 'title', 'rating'].includes(saved.sort)) state.sort = saved.sort;
    } catch (error) {
      /* ignore */
    }
    $$('#type-filter button').forEach(button => {
      button.classList.toggle('active', button.dataset.type === state.type);
    });
    $$('#status-filter button').forEach(button => {
      button.classList.toggle('active', button.dataset.status === state.status);
    });
    syncSortButtons();
    syncPileButtons();
  }

  function syncSortButtons() {
    $$('#sort button').forEach(button => {
      button.classList.toggle('active', button.dataset.sort === state.sort);
    });
    const labels = { finished: 'Recently finished', added: 'Recently added', title: 'Title', rating: 'Rating' };
    $('#sort-current').textContent = state.sort === 'finished' ? '' : `Sorted by ${labels[state.sort] || state.sort}`;
  }

  function updateFilterCount() {
    const active = (state.type !== 'all') + (state.status !== 'all') + (state.sort !== 'finished');
    const badge = $('#filter-count');
    badge.textContent = active;
    badge.hidden = active === 0;
  }

  function openSheet(dialog) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function resetFilters() {
    state.type = 'all';
    state.status = 'all';
    state.search = '';
    state.sort = 'finished';
    $('#search').value = '';
    $('#clear-search').hidden = true;
    syncSortButtons();
    $$('#type-filter button').forEach(button => {
      button.classList.toggle('active', button.dataset.type === 'all');
    });
    $$('#status-filter button').forEach(button => {
      button.classList.toggle('active', button.dataset.status === 'all');
    });
    saveFilters();
    renderLibrary();
  }

  /* --------------------------------------------------------------- network */

  async function load() {
    state.loading = true;
    renderLibrary();
    try {
      const response = await fetch('/api/items', { cache: 'no-store' });
      if (!response.ok) throw new Error('Could not load the library');
      const data = await response.json();
      state.items = Array.isArray(data.items) ? data.items : [];
      state.dataUpdated = data.updated || '';
    } catch (error) {
      state.items = [];
      toast('Could not load the library');
    } finally {
      state.loading = false;
      renderAll();
    }
  }

  function updateOnline() {
    const offline = !navigator.onLine;
    $('#offline-banner').hidden = !offline;
    document.body.classList.toggle('is-offline', offline);
  }

  function maybeShowIosHint() {
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const standalone = window.navigator.standalone === true ||
      window.matchMedia('(display-mode: standalone)').matches;
    let dismissed = false;
    try {
      dismissed = localStorage.getItem('shelf-ios-hint') === '1';
    } catch (error) {
      /* ignore */
    }
    if (isIOS && !standalone && !dismissed) {
      $('#ios-hint').hidden = false;
    }
  }

  /* --------------------------------------------------------------- events */

  function bindEvents() {
    $$('#type-filter button').forEach(button => {
      button.addEventListener('click', () => {
        state.type = button.dataset.type;
        $$('#type-filter button').forEach(other => other.classList.toggle('active', other === button));
        saveFilters();
        renderLibrary();
      });
    });

    $$('#status-filter button').forEach(button => {
      button.addEventListener('click', () => {
        state.status = button.dataset.status;
        $$('#status-filter button').forEach(other => other.classList.toggle('active', other === button));
        saveFilters();
        renderLibrary();
      });
    });

    let searchTimer = null;
    $('#search').addEventListener('input', event => {
      $('#clear-search').hidden = !event.target.value;
      if (state.scope !== 'library') return;
      state.search = event.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(renderLibrary, 120);
    });

    $('#clear-search').addEventListener('click', () => {
      state.search = '';
      state.lookup = [];
      $('#search').value = '';
      $('#clear-search').hidden = true;
      showExternal(false);
      renderLibrary();
    });

    $$('#sort button').forEach(button => {
      button.addEventListener('click', () => {
        state.sort = button.dataset.sort;
        syncSortButtons();
        saveFilters();
        renderLibrary();
      });
    });

    $('#filter-open').addEventListener('click', () => openSheet($('#filter-sheet')));
    $('#filter-close').addEventListener('click', () => $('#filter-sheet').close());
    $('#filter-done').addEventListener('click', () => $('#filter-sheet').close());
    $('#filter-clear').addEventListener('click', () => {
      resetFilters();
    });
    $('#filter-sheet').addEventListener('click', event => {
      if (event.target === event.currentTarget) event.currentTarget.close();
    });

    $('#item-list').addEventListener('click', event => {
      const row = event.target.closest('.media-row');
      if (!row) return;
      openEntry(row.dataset.id);
    });

    $('#empty-action').addEventListener('click', () => {
      if ($('#empty-action').dataset.action === 'clear') {
        resetFilters();
        return;
      }
      setScope('new');
      $('#search').focus();
    });

    $$('.tabbar button').forEach(button => {
      button.addEventListener('click', () => {
        const view = button.dataset.view;
        if (view === 'library') {
          goToStart();
          return;
        }
        switchView(view);
        if (view === 'stats') renderStats();
      });
    });

    $$('#form-type button').forEach(button => {
      button.addEventListener('click', () => {
        const currentStatus = $('#status').value;
        state.source = null;
        state.lookup = [];
        renderLookup();
        applyTypeUI(button.dataset.type, { status: currentStatus });
        updateHeader();
      });
    });

    $('#manual-btn').addEventListener('click', () => {
      showExternal(false);
      resetForm();
      if (state.pile === 'want') setStatus('want');
      switchView('add');
      showForm();
    });

    $('#back-btn').addEventListener('click', () => switchView('library'));

    $('#detail-body').addEventListener('click', event => {
      const action = event.target.closest('[data-action]');
      if (!action) return;
      if (action.dataset.action === 'want') addToWant();
      if (action.dataset.action === 'log') addFromDetail();
      if (action.dataset.action === 'owned') openOwned();
      if (action.dataset.action === 'close') closeDetail();
    });

    $('#detail-dialog').addEventListener('click', event => {
      if (event.target === event.currentTarget) closeDetail();
    });

    $('#format-buttons').addEventListener('click', event => {
      const button = event.target.closest('button[data-format]');
      if (button) setFormat(button.dataset.format);
    });

    $('#status-buttons').addEventListener('click', event => {
      const button = event.target.closest('button[data-status]');
      if (!button) return;
      setStatus(button.dataset.status);
      fillStatusDates(button.dataset.status);
    });

    $('#seasons').addEventListener('input', renderSeasonWatch);
    $('#season').addEventListener('input', renderSeasonWatch);
    $('#season-watch').addEventListener('click', event => {
      const button = event.target.closest('[data-season-pick]');
      if (!button) return;
      const number = Number(button.dataset.seasonPick);
      state.watched = state.watched.includes(number)
        ? state.watched.filter(n => n !== number)
        : [...state.watched, number].sort((a, b) => a - b);
      renderSeasonWatch();
    });

    $('#rating-range').addEventListener('input', event => setRating(event.target.value));
    $('#rating-clear').addEventListener('click', () => setRating(0));

    $('#entry-form').addEventListener('submit', saveEntry);
    $('#delete-btn').addEventListener('click', deleteEntry);
    $('#cancel-btn').addEventListener('click', () => {
      const id = state.editing;
      state.editing = null;
      if (id) {
        openEntry(id);
      } else {
        switchView('library');
        renderLibrary();
      }
    });

    $('#entry-back').addEventListener('click', () => switchView('library'));

    $('#settings-btn').addEventListener('click', () => switchView('settings'));
    $('#settings-back').addEventListener('click', () => switchView('library'));
    $('#backup-btn').addEventListener('click', () => {
      try {
        localStorage.setItem('shelf-last-backup', new Date().toISOString());
      } catch (error) {
        /* private mode */
      }
      showBackupNote();
    });
    $$('#theme-choice button').forEach(button => {
      button.addEventListener('click', () => chooseTheme(button.dataset.themeChoice));
    });

    $('#entry-edit').addEventListener('click', () => {
      const item = state.items.find(entry => entry.id === state.entryId);
      if (item) populateForm(item);
    });

    $('#lookup-btn').addEventListener('click', startSearch);
    $('#search').addEventListener('keydown', event => {
      if (event.key === 'Enter' && state.scope === 'new') {
        event.preventDefault();
        startSearch();
      }
    });
    $$('#search-scope button').forEach(button => {
      button.addEventListener('click', () => setScope(button.dataset.scope));
    });
    $$('#pile-filter button').forEach(button => {
      button.addEventListener('click', () => {
        state.pile = button.dataset.pile;
        syncPileButtons();
        saveFilters();
        renderLibrary();
      });
    });
    $('#entry-body').addEventListener('click', event => {
      const season = event.target.closest('[data-season]');
      if (season && state.entryId) {
        toggleSeason(state.entryId, Number(season.dataset.season));
        return;
      }
      const button = event.target.closest('[data-entry-action]');
      if (button && state.entryId) quickUpdate(state.entryId, button.dataset.entryAction);
    });
    $('#external-back').addEventListener('click', () => {
      state.lookup = [];
      state.searchQuery = '';
      $('#search').value = '';
      $('#clear-search').hidden = true;
      state.search = '';
      showExternal(false);
      renderLibrary();
    });
    $('#current-list').addEventListener('click', event => {
      const open = event.target.closest('[data-open]');
      if (open) openEntry(open.dataset.open);
    });
    $('#result-kind').addEventListener('click', event => {
      const button = event.target.closest('[data-result-kind]');
      if (!button) return;
      state.resultKind = button.dataset.resultKind;
      renderLookup();
    });
    $('#lookup-results').addEventListener('click', event => {
      const result = event.target.closest('.lookup-result');
      if (result) openDetail(Number(result.dataset.index));
    });

    $('#ios-hint-close').addEventListener('click', () => {
      $('#ios-hint').hidden = true;
      try {
        localStorage.setItem('shelf-ios-hint', '1');
      } catch (error) {
        /* ignore */
      }
    });

    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      state.installPrompt = event;
      $('#install-btn').hidden = false;
    });

    $('#install-btn').addEventListener('click', async () => {
      if (!state.installPrompt) return;
      state.installPrompt.prompt();
      await state.installPrompt.userChoice;
      state.installPrompt = null;
      $('#install-btn').hidden = true;
    });

    window.addEventListener('appinstalled', () => {
      state.installPrompt = null;
      $('#install-btn').hidden = true;
    });

    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
  }

  /* ----------------------------------------------------------------- init */

  function init() {
    bindEvents();
    setScope('new');
    applyTheme(themeChoice());
    showBackupNote();
    restoreFilters();
    $('#started').max = today();
    $('#finished').max = today();
    resetForm();
    switchView('library');
    updateOnline();
    maybeShowIosHint();
    load();
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
