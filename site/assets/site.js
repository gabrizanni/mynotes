/* MyNotes site. Everything is readable without this file: it only adds the two scenes that follow the scroll,
   the bookmark, the download of the visitor's own system and, on a phone, the way to send the page to a computer. */
(function () {
  'use strict';
  var root = document.documentElement;
  var calm = matchMedia('(prefers-reduced-motion: reduce)');
  var narrow = matchMedia('(max-width:62rem)'), phone = matchMedia('(max-width:40rem)'); /* the same widths as in site.css */
  var $ = function (s) { return document.querySelector(s); };
  var all = function (s, from) { return [].slice.call((from || document).querySelectorAll(s)); };
  /* In em: with a larger default font the words need more room, and the screens at rest have it. */
  var fits = function (query) { return matchMedia(query).matches; };

  /* Which of the n moments of a scene the scroll is at. */
  function moment(scene, n) {
    var room = scene.offsetHeight - innerHeight;
    return Math.floor(Math.max(0, Math.min(.999, -scene.getBoundingClientRect().top / room)) * n);
  }

  /* ---- How it works: one window, five words. Each screen opens from the thing that causes it (site.css). */
  var path = $('.path'), words = all('.steps h3', path), film = false, step = 0;

  function look() {
    if (!film) return;
    var next = 1 + moment(path, words.length);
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

  /* ---- The course Word: every lecture comes in at reading size, then takes its place beside the others.
     Where a whole page would be too small to read, the camera goes to the part the words are about (.look). */
  var grow = $('.grow'), stage = $('.stage'), pages = all('.pg', stage), list = $('.beats'), beats = all('li', list), tab = $('.tab');
  var W = 460, H = 651, MARGIN = 40, beat = -1, live = false;

  function grid(n, x, y, w, h, gap) {
    var best = { s: 0 };
    for (var c = 1; c <= n; c++) {
      var r = Math.ceil(n / c), s = Math.min((w - gap * (c - 1)) / c / W, (h - gap * (r - 1)) / r / H);
      if (s > best.s + .0001) best = { s: s, c: c, r: r };
    }
    best.x = x; best.gap = gap;
    best.y = y + (h - (best.r * H * best.s + gap * (best.r - 1))) / 2;
    /* a few pixels left over go between the columns, so the last one ends where the text does */
    best.across = best.c > 1 ? Math.min(gap * 3, (w - best.c * W * best.s) / (best.c - 1)) : gap;
    return best;
  }
  function cell(b, i) {
    return { x: b.x + (i % b.c) * (W * b.s + b.across), y: b.y + Math.floor(i / b.c) * (H * b.s + b.gap), s: b.s };
  }
  function close(page, w, h) {
    var s = Math.min(1.15, (w - 28) / (W - 2 * MARGIN)), part = page.querySelector('.look');
    var y = part ? h / 2 - (part.offsetTop + part.offsetHeight / 2) * s : 0;
    return { x: (w - W * s) / 2, y: Math.max(Math.min(y, 0), Math.min(0, h - H * s)), s: s };
  }
  function lay(to, jump) {
    beat = to;
    beats.forEach(function (b, i) { b.classList.toggle('on', i === to); });
    var w = stage.clientWidth, h = stage.clientHeight, small = narrow.matches;
    var side = small ? list.offsetLeft : 0, top = small ? 24 : 44;
    /* the bookmark hangs over the right edge: the pages stop before it */
    var area = { x: side, y: top, w: tab.offsetLeft - 14 - stage.getBoundingClientRect().left - side, h: h - top * (small ? 2 : 3) };
    if (phone.matches) area.w = w - side * 2;
    var last = to === beats.length - 1, now = to + 1, near = small && (phone.matches || area.h / H < .85);
    var size = Math.min(area.h / H, (area.w - (small ? .28 * area.w : 220)) / W), width = W * size, y = area.y + (area.h - H * size) / 2;
    var x = area.x + width + (small ? 24 : 52), before = pages.filter(function (p) { return +p.dataset.l < now; }).length;
    var beside = grid(12, x, y, area.x + area.w - x, H * size, small ? 6 : 14), whole = grid(pages.length, area.x, area.y, area.w, area.h, small ? 8 : 20), k = 0;
    beside.y = y;
    beside.across = beside.gap;
    grow.classList.toggle('near', near);
    pages.forEach(function (p, i) {
      var lesson = +p.dataset.l, v, wait = 0, z = 1, off = !last && lesson > now;
      if (last) { v = cell(whole, i); wait = Math.max(0, i - 10) * .045; }
      else if (near) {
        v = close(p, w, h);
        if (lesson > now) { v.y = h + 40; z = 9; }
        else if (lesson === now) { z = 8 - k; off = k > 0; k++; }
      }
      else if (lesson < now) { v = cell(beside, i); z = 2; wait = lesson === now - 1 ? (before - 1 - i) * .07 : 0; }
      else if (lesson === now) {
        v = now === 1 ? { x: area.x + k * (width + (small ? 12 : 28)), y: y, s: size } : { x: area.x + k * (small ? 5 : 9), y: y + k * (small ? 5 : 9), s: size };
        z = 9 - k; wait = .12 + k * .08; k++;
      }
      else { v = small ? { x: w + 30, y: y, s: size } : { x: area.x + width * .25, y: h + 60, s: size }; z = 9; }
      if (jump) p.classList.add('still');
      p.style.transform = 'translate(' + v.x.toFixed(1) + 'px,' + v.y.toFixed(1) + 'px) scale(' + v.s.toFixed(4) + ')';
      p.style.zIndex = z;
      p.style.setProperty('--wait', wait.toFixed(3) + 's');
      p.classList.toggle('off', off);
      p.classList.toggle('seen', last || lesson <= now);
    });
    if (jump) { void stage.offsetWidth; pages.forEach(function (p) { p.classList.remove('still'); }); }
  }
  function setLive() {
    live = fits(narrow.matches ? '(min-height:38.75em) and (min-width:21.875em)' : '(min-height:33.75em)');
    root.classList.toggle('live', live);
    if (live) lay(moment(grow, beats.length), true);
    else pages.forEach(function (p) { p.removeAttribute('style'); });
  }

  /* ---- The bookmark leads to the download wherever the download is not already in sight. */
  var opening = $('.open'), get = $('.get'), end = $('footer');
  function mark() {
    var here = get.getBoundingClientRect();
    tab.classList.toggle('out', opening.getBoundingClientRect().bottom < innerHeight * .35 &&
      (here.top > innerHeight * .5 || here.bottom < innerHeight * .2) && end.getBoundingClientRect().top > innerHeight * .6);
  }

  /* ---- The visitor's own system comes first. On a phone the files stay closed, and the link goes to a computer. */
  function system() {
    var files = $('.files'), toc = $('.toc'), start = $('.start'), agent = navigator.userAgent;
    if (root.classList.contains('on-phone')) {
      files.open = false;
      if (navigator.share || navigator.clipboard) all('[data-share]').forEach(function (button) {
        button.hidden = false;
        button.addEventListener('click', function () {
          var url = location.origin + location.pathname;
          if (navigator.share) navigator.share({ title: document.title, url: url }).catch(function () {});
          else navigator.clipboard.writeText(url).then(function () { button.lastElementChild.textContent = button.dataset.share; });
        });
      });
      return;
    }
    var name = /Windows/.test(agent) ? 'windows' : /Macintosh/.test(agent) ? 'mac' : /Linux/.test(agent) ? 'linux' : '';
    if (!name) return;
    all('[data-os="' + name + '"]', toc).reverse().forEach(function (li) { toc.prepend(li); });
    all('[data-os="' + name + '"]', start).forEach(function (s) { start.prepend(s); });
    toc.firstElementChild.classList.add('here');
    var how = $('.how');
    all('[data-os="' + name + '"]', how).forEach(function (li) { how.prepend(li); });
  }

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
  /* On a phone the files are closed: a link to the install steps inside them opens them first. */
  all('[data-steps]').forEach(function (link) {
    link.addEventListener('click', function () { $('.files').open = true; });
  });

  system();
  setFilm();
  setLive();
  mark();
  /* The page has grown under a link such as #download: go back to it. */
  if (location.hash.length > 1) {
    var target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (target) {
      var box = target.parentElement.closest('details');
      if (box) box.open = true;
      target.scrollIntoView({ behavior: 'instant' });
    }
  }
  addEventListener('scroll', function () {
    look();
    if (live) { var n = moment(grow, beats.length); if (n !== beat) lay(n); }
    mark();
  }, { passive: true });
  var wide = innerWidth, tall = innerHeight;
  addEventListener('resize', function () {
    /* A phone's bar that hides changes the height a little: it is not a new layout. */
    if (innerWidth === wide && narrow.matches && Math.abs(innerHeight - tall) < 140) return;
    wide = innerWidth; tall = innerHeight;
    setFilm(); look(); setLive(); mark();
  });
  calm.addEventListener('change', setFilm);
})();
