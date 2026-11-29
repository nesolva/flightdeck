// Reloads once the server answers again.
setInterval(() => {
  fetch('/api/health').then((answer) => answer.ok && location.reload()).catch(() => {});
}, 3000);
