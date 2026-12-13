/**
 * Rule 9: a file or link dropped anywhere outside a real drop zone must never navigate the window. Drop zones
 * (Dockview's panel docking, for example) cancel the event themselves first, so they keep working.
 */
window.addEventListener('dragover', (e) => {
  if (e.defaultPrevented) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
});
window.addEventListener('drop', (e) => {
  if (!e.defaultPrevented) e.preventDefault();
});

export {};
