/* Before the first paint, so nothing moves afterwards. */
(function () {
  var root = document.documentElement, language = (navigator.language || root.lang).slice(0, 2), agent = navigator.userAgent;
  root.classList.add('js');
  if (!location.hash && !matchMedia('(prefers-reduced-motion: reduce)').matches) root.classList.add('play');
  /* The page never changes language by itself: it only makes the link to the other one easier to see. */
  if ((language === 'it') !== (root.lang === 'it')) root.classList.add('other');
  /* MyNotes does not install here: the page offers to look, and to send the link to a computer. */
  if (/Android|iPhone|iPad|iPod|Mobile|CrOS/.test(agent) || (/Mac/.test(agent) && navigator.maxTouchPoints > 1)) root.classList.add('on-phone');
})();
