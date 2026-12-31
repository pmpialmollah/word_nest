import '../vocab-app.css';

const functionToggle = document.querySelector('.function-collapse-toggle');
const functionContent = functionToggle && document.getElementById(functionToggle.getAttribute('aria-controls'));
if (functionToggle && functionContent) {
  const mobileViewport = window.matchMedia('(max-width: 720px)');
  const setFunctionsCollapsed = collapsed => {
    functionContent.classList.toggle('is-collapsed', collapsed);
    functionToggle.setAttribute('aria-expanded', String(!collapsed));
    functionToggle.querySelector('.function-collapse-label').textContent = collapsed
      ? 'Show functions'
      : 'Hide functions';
  };

  setFunctionsCollapsed(mobileViewport.matches);
  mobileViewport.addEventListener('change', event => setFunctionsCollapsed(event.matches));
  functionToggle.addEventListener('click', () => {
    setFunctionsCollapsed(!functionContent.classList.contains('is-collapsed'));
  });
}

const syncStatus = document.createElement('div');
syncStatus.className = 'sync-status';
syncStatus.setAttribute('role', 'status');
syncStatus.setAttribute('aria-live', 'polite');
syncStatus.hidden = true;
document.body.appendChild(syncStatus);

let pendingChanges = 0;
function renderSyncStatus() {
  const online = navigator.onLine;
  syncStatus.hidden = online && pendingChanges === 0;
  syncStatus.textContent = online
    ? `Syncing ${pendingChanges} change${pendingChanges === 1 ? '' : 's'}...`
    : 'Offline · changes saved on this device';
}

window.addEventListener('wordnest-sync-status', event => {
  pendingChanges = event.detail.pending;
  renderSyncStatus();
});
window.addEventListener('online', renderSyncStatus);
window.addEventListener('offline', renderSyncStatus);
renderSyncStatus();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(error => {
    console.warn('Offline app shell could not be registered.', error);
  });
}

const page = window.location.pathname.split('/').pop() || 'index.html';
const pages = {
  'home.html': () => import('../home.js'),
  'notes.html': () => import('../notes.js'),
  'settings.html': () => import('../settings.js'),
  'index.html': () => import('../vocab-app.js'),
  '': () => import('../vocab-app.js')
};

(pages[page] || pages['index.html'])();