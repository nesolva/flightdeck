// This page is all there is without the server, so it holds its words in both languages; words.js keeps the last one used.
let language = null;
try {
  language = localStorage.getItem('fdeck.language');
} catch { /* the browser's, then */ }
if ((language ?? navigator.language).slice(0, 2) !== 'es') {
  document.documentElement.lang = 'en';
  document.querySelectorAll('[data-en]').forEach((node) => (node.textContent = node.dataset.en));
}

// Reloads once the server answers again.
setInterval(() => {
  fetch('/api/health').then((answer) => answer.ok && location.reload()).catch(() => {});
}, 3000);
