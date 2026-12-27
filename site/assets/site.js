/* MyNotes site. Everything is readable without this file: it adds the scene that follows the scroll, the bookmark,
   the choice of the visitor's own system, the copy buttons and the version of the latest release. */
(function () {
  'use strict';
  var root = document.documentElement;
  var calm = matchMedia('(prefers-reduced-motion: reduce)');
  var narrow = matchMedia('(max-width:62rem)'), phone = matchMedia('(max-width:40rem)'); /* the same widths as in site.css */
  var $ = function (s) { return document.querySelector(s); };
  var all = function (s, from) { return [].slice.call((from || document).querySelectorAll(s)); };
  /* In em: with a larger default font the words need more room, and the screens at rest have it. */
  var fits = function (query) { return matchMedia(query).matches; };

  /* ---- How it works: one window, five words. Each screen opens from the thing that causes it (site.css). */
  var path = $('.path'), words = path ? all('.steps h3', path) : [], film = false, step = 0;

  /* Which of the n moments of the scene the scroll is at. */
  function moment(n) {
    var room = path.offsetHeight - innerHeight;
    return Math.floor(Math.max(0, Math.min(.999, -path.getBoundingClientRect().top / room)) * n);
  }
  function look() {
    if (!film) return;
    var next = 1 + moment(words.length);
    if (next === step) return;
    step = next;
    path.dataset.step = step;
    words.forEach(function (word, i) {
      var button = word.firstChild;
      if (i + 1 === step) button.setAttribute('aria-current', 'step'); else button.removeAttribute('aria-current');
    });
  }
  function go(i) {
    var top = path.getBoundingClientRect().top + scrollY + (path.offsetHeight - innerHeight) * (i + .5) / words.length;
    scrollTo({ top: top, behavior: 'instant' });
    look();
  }
  function setFilm() {
    if (!path) return;
    var wanted = !calm.matches && CSS.supports('width', '1cqw') && CSS.supports('height', '1svh') &&
      fits(phone.matches ? '(min-height:40em) and (min-width:22.5em)' : narrow.matches ? '(min-height:54em)' : '(min-height:33.75em)');
    if (wanted === film) return;
    film = wanted;
    root.classList.toggle('film', film);
    words.forEach(function (word, i) {
      var name = word.textContent;
      word.textContent = '';
      if (!film) { word.textContent = name; return; }
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.addEventListener('click', function () { go(i); });
      word.append(button);
    });
    step = 0;
    look();
  }

  /* ---- The bookmark leads to the download wherever the download is not already in sight. */
  var tab = $('.tab'), opening = $('.open'), get = $('.get'), end = $('footer');
  function mark() {
    if (!tab) return;
    var here = get.getBoundingClientRect();
    tab.classList.toggle('out', opening.getBoundingClientRect().bottom < innerHeight * .35 &&
      (here.top > innerHeight * .5 || here.bottom < innerHeight * .2) && end.getBoundingClientRect().top > innerHeight * .6);
  }

  /* ---- The visitor's own system: highlighted among the downloads, already chosen in the install steps. */
  var agent = navigator.userAgent;
  var system = root.classList.contains('on-phone') ? '' :
    /Windows/.test(agent) ? 'windows' : /Macintosh/.test(agent) ? 'mac' : /Linux/.test(agent) ? 'linux' : '';
  if (system) {
    all('.card[data-os="' + system + '"]').forEach(function (card) { card.classList.add('here'); });
    var radio = document.getElementById('os-' + system);
    if (radio) radio.checked = true;
  }
  if (root.classList.contains('on-phone') && (navigator.share || navigator.clipboard)) all('[data-share]').forEach(function (button) {
    button.hidden = false;
    button.addEventListener('click', function () {
      var url = location.origin + location.pathname;
      if (navigator.share) navigator.share({ title: document.title, url: url }).catch(function () {});
      else navigator.clipboard.writeText(url).then(function () { button.lastElementChild.textContent = button.dataset.share; });
    });
  });

  /* ---- The install lines: one click copies the whole command, where the browser allows it. */
  if (navigator.clipboard) all('[data-copy]').forEach(function (button) {
    var line = button.previousElementSibling, label = button.textContent;
    button.hidden = false;
    button.addEventListener('click', function () {
      navigator.clipboard.writeText(line.textContent).then(function () {
        button.textContent = button.dataset.copy;
        setTimeout(function () { button.textContent = label; }, 2000);
      });
    });
  });

  /* ---- Which release the download buttons lead to today: the site asks GitHub (api/release.js). */
  var version = $('[data-version]');
  if (version) fetch('/api/release/').then(function (answer) { return answer.ok ? answer.json() : null; }).then(function (release) {
    if (!release) return;
    version.textContent = version.dataset.version + ' ' + release.version;
    all('[data-size]').forEach(function (spot) {
      var file = release.files[spot.dataset.size];
      if (file && file.size) spot.textContent = Math.round(file.size / 1000000) + ' MB';
    });
  }).catch(function () {});

  setFilm();
  mark();
  if (path || tab) addEventListener('scroll', function () { look(); mark(); }, { passive: true });
  var wide = innerWidth, tall = innerHeight;
  addEventListener('resize', function () {
    /* A phone's bar that hides changes the height a little: it is not a new layout. */
    if (innerWidth === wide && narrow.matches && Math.abs(innerHeight - tall) < 140) return;
    wide = innerWidth; tall = innerHeight;
    setFilm(); look(); mark();
  });
  calm.addEventListener('change', setFilm);
})();
