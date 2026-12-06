'use strict';

(function () {
  const DATA_URL = '/assets/data/media.json';
  const TYPE_LABELS = { book: 'Book', movie: 'Film', tv: 'TV' };
  const TYPE_PLURALS = { book: 'Books', movie: 'Films', tv: 'TV' };
  const STATUS_LABELS = {
    book: { want: 'Want to read', in_progress: 'Reading', finished: 'Finished', dropped: 'Did not finish' },
    movie: { want: 'Watchlist', in_progress: 'Watching', finished: 'Watched', dropped: 'Dropped' },
    tv: { want: 'Watchlist', in_progress: 'Watching', finished: 'Finished', dropped: 'Dropped' }
  };
  const FORMAT_LABELS = {
    paperback: 'Paperback',
    hardcover: 'Hardcover',
    ebook: 'E-book',
    audiobook: 'Audiobook'
  };
  const SOURCE_LABELS = {
    openlibrary: 'Open Library',
    storygraph: 'StoryGraph',
    imdb: 'IMDb',
    wikidata: 'Wikidata',
    itunes: 'iTunes',
    tmdb: 'TMDB',
    manual: 'Manual entry'
  };

  const state = {
    items: [],
    updated: '',
    type: 'all',
    status: 'all',
    query: '',
    sort: 'finished'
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
    const hue = seed % 360;
    const hue2 = (hue + 26) % 360;
    return `--cover-a:hsl(${hue} 34% 70%);--cover-b:hsl(${hue2} 40% 42%)`;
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

  function fmtMonth(iso) {
    return fmtDate(iso, { month: 'long', year: 'numeric' });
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

  function sourceName(source) {
    return SOURCE_LABELS[source] || source || 'Source';
  }

  function cover(item, className) {
    const image = item.cover
      ? `<img src="${attr(item.cover)}" alt="" loading="lazy" onerror="this.remove()">`
      : '';
    return `<span class="${className}" style="${coverVars(item)}">
      <span class="cover-fallback">
        <span class="cover-type">${typeLabel(item.type)}</span>
        <span class="cover-title">${esc(item.title)}</span>
      </span>
      ${image}
    </span>`;
  }

  /* ------------------------------------------------------------- filtering */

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
    const query = state.query.trim().toLowerCase();
    return state.items
      .filter(item => {
        if (state.type !== 'all' && item.type !== state.type) return false;
        if (state.status !== 'all' && item.status !== state.status) return false;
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

  /* -------------------------------------------------------------- rendering */

  function renderStats() {
    const counts = { book: 0, movie: 0, tv: 0 };
    for (const item of state.items) counts[item.type] = (counts[item.type] || 0) + 1;
    const plural = (number, singular, pluralForm) => `${number} ${number === 1 ? singular : pluralForm}`;
    const parts = [
      `<strong>${state.items.length}</strong> ${state.items.length === 1 ? 'entry' : 'entries'}`,
      plural(counts.book, 'book', 'books'),
      plural(counts.movie, 'film', 'films'),
      plural(counts.tv, 'show', 'shows')
    ];
    if (state.updated) parts.push(`updated ${fmtMonth(state.updated)}`);
    $('#library-stats').innerHTML = parts.join(' · ');
  }

  function renderCurrently() {
    const current = state.items.filter(item => item.status === 'in_progress');
    const section = $('#currently');
    if (!current.length) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    $('#currently-count').textContent = `${current.length} in progress`;
    $('#currently-strip').innerHTML = current.map(item => `<button type="button" class="current-card" data-id="${attr(item.id)}">
      ${cover(item, 'current-cover', false)}
      <span class="current-copy">
        <span class="current-type">${typeLabel(item.type)}</span>
        <span class="current-title">${esc(item.title)}</span>
        <span class="current-progress">${esc(dateRange(item))}</span>
      </span>
    </button>`).join('');
  }

  function mediaCard(item) {
    const sub = [item.creator, item.year].filter(Boolean).join(' · ');
    return `<button type="button" class="media-card" data-id="${attr(item.id)}">
      ${cover(item, 'media-cover')}
      <span class="media-card-body">
        <span class="media-card-title">${esc(item.title)}</span>
        <span class="media-card-sub">${esc(sub)}</span>
        <span class="media-card-meta">
          ${item.rating ? stars(item.rating) : '<span>Unrated</span>'}
          ${esc(dateRange(item))}${item.season ? ` · Season ${esc(item.season)}` : ''}
        </span>
      </span>
    </button>`;
  }

  function renderSections() {
    const items = filteredItems();
    const box = $('#library-sections');
    const empty = $('#library-empty');

    if (!state.items.length) {
      box.innerHTML = '<p class="library-empty">The shelf is empty. Add an entry in the Shelf app.</p>';
      empty.hidden = true;
      return;
    }

    if (!items.length) {
      box.innerHTML = '';
      empty.hidden = false;
      return;
    }

    empty.hidden = true;
    const groups = state.type === 'all' ? ['book', 'movie', 'tv'] : [state.type];
    let html = '';
    for (const type of groups) {
      const group = items.filter(item => item.type === type);
      if (!group.length) continue;
      html += `<section class="media-section">
        <div class="media-section-head"><h2>${TYPE_PLURALS[type]}</h2><span>${group.length}</span></div>
        <div class="media-grid">${group.map(mediaCard).join('')}</div>
      </section>`;
    }
    box.innerHTML = html;
  }

  function syncFilters() {
    $$('#type-filters .lib-filter').forEach(button => {
      button.classList.toggle('active', button.dataset.type === state.type);
    });
    $$('#status-filters .lib-filter').forEach(button => {
      button.classList.toggle('active', button.dataset.status === state.status);
    });
    $('#lib-sort').value = state.sort;
  }

  function renderAll() {
    renderStats();
    renderCurrently();
    renderSections();
    syncFilters();
  }

  /* ---------------------------------------------------------------- dialog */

  function fact(label, value) {
    if (value === null || value === undefined || value === '') return '';
    return `<span class="fact"><span>${esc(label)}</span><strong>${esc(value)}</strong></span>`;
  }

  function dialogHtml(item) {
    const facts = [];
    facts.push(fact('Status', statusLabel(item)));
    if (item.started) {
      facts.push(fact('Started', fmtFull(item.started)));
    }
    if (item.finished) {
      const label = item.status === 'dropped' ? 'Stopped'
        : item.type === 'movie' ? 'Watched' : 'Finished';
      facts.push(fact(label, fmtFull(item.finished)));
    }
    if (item.type === 'book') {
      if (item.pages) facts.push(fact('Pages', item.pages));
      if (item.format) facts.push(fact('Format', FORMAT_LABELS[item.format] || item.format));
    }
    if (item.type === 'movie' && item.runtime) {
      facts.push(fact('Runtime', `${item.runtime} min`));
    }
    if (item.type === 'tv') {
      if (item.season) facts.push(fact('Season', item.seasons ? `${item.season} of ${item.seasons}` : item.season));
      else if (item.seasons) facts.push(fact('Seasons', item.seasons));
      if (Array.isArray(item.seasons_watched) && item.seasons_watched.length) {
        facts.push(fact('Watched', item.seasons ? `${item.seasons_watched.length} of ${item.seasons} seasons` : `${item.seasons_watched.length} seasons`));
      }
    }
    if (item.added) facts.push(fact('Added', fmtFull(item.added.slice(0, 10))));

    const rating = Number(item.rating) > 0
      ? `${stars(item.rating)} <span>${String(item.rating).replace('.0', '')} / 5</span>`
      : '<span>Unrated</span>';

    const review = item.review
      ? `<p class="dialog-review">${esc(item.review)}</p>`
      : '';

    const tags = (item.tags || []).length
      ? `<div class="dialog-tags">${item.tags.map(tag => `<span class="tag">${esc(tag)}</span>`).join('')}</div>`
      : '';

    const source = item.source_url
      ? `<p class="dialog-source"><a href="${attr(item.source_url)}" target="_blank" rel="noopener">${esc(sourceName(item.source))}</a></p>`
      : '';

    const sub = [item.creator, item.year].filter(Boolean).join(' · ');

    return `<button type="button" class="dialog-close" data-close aria-label="Close">×</button>
      ${cover(item, 'dialog-cover')}
      <div class="dialog-body">
        <p class="dialog-type">${typeLabel(item.type)}</p>
        <h2>${esc(item.title)}</h2>
        ${sub ? `<p class="dialog-creator">${esc(sub)}</p>` : ''}
        <p class="dialog-rating">${rating}</p>
        <div class="dialog-facts">${facts.join('')}</div>
        ${review}
        ${tags}
        ${source}
      </div>`;
  }

  function openDialog(id) {
    const item = state.items.find(entry => entry.id === id);
    if (!item) return;
    $('#dialog-inner').innerHTML = dialogHtml(item);
    const dialog = $('#media-dialog');
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  /* ---------------------------------------------------------------- events */

  function bindEvents() {
    $$('#type-filters .lib-filter').forEach(button => {
      button.addEventListener('click', () => {
        state.type = button.dataset.type;
        syncFilters();
        renderSections();
      });
    });

    $$('#status-filters .lib-filter').forEach(button => {
      button.addEventListener('click', () => {
        state.status = button.dataset.status;
        syncFilters();
        renderSections();
      });
    });

    let searchTimer = null;
    $('#lib-search').addEventListener('input', event => {
      state.query = event.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(renderSections, 120);
    });

    $('#lib-sort').addEventListener('change', event => {
      state.sort = event.target.value;
      renderSections();
    });

    $('#lib-clear').addEventListener('click', () => {
      state.type = 'all';
      state.status = 'all';
      state.query = '';
      state.sort = 'finished';
      $('#lib-search').value = '';
      syncFilters();
      renderSections();
    });

    document.addEventListener('click', event => {
      const target = event.target.closest('[data-id]');
      if (target && (target.classList.contains('media-card') || target.classList.contains('current-card'))) {
        openDialog(target.dataset.id);
      }
    });

    const dialog = $('#media-dialog');
    dialog.addEventListener('click', event => {
      if (event.target === dialog || event.target.closest('[data-close]')) {
        dialog.close();
      }
    });
  }

  async function load() {
    try {
      const response = await fetch(DATA_URL, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      state.items = Array.isArray(data.items) ? data.items : [];
      state.updated = data.updated || '';
      renderAll();
    } catch (error) {
      $('#library-stats').textContent = 'The shelf could not load.';
      $('#library-sections').innerHTML = '<p class="library-empty">The library data could not be loaded. Try refreshing the page.</p>';
    }
  }

  function init() {
    bindEvents();
    load();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
