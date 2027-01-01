import '../vocab-app.css';

const scrollProgress = document.createElement('div');
scrollProgress.className = 'scroll-progress';
scrollProgress.setAttribute('role', 'img');
scrollProgress.setAttribute('aria-label', 'Page scroll progress');
scrollProgress.innerHTML = '<span class="scroll-progress-label"></span><span class="scroll-progress-track" aria-hidden="true"><span class="scroll-progress-fill"></span></span>';
document.body.appendChild(scrollProgress);

const scrollProgressLabel = scrollProgress.querySelector('.scroll-progress-label');
const scrollProgressFill = scrollProgress.querySelector('.scroll-progress-fill');
let scrollProgressFrame = 0;
let scrollProgressHideTimeout;
function updateScrollProgress() {
  const maxScroll = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) - window.innerHeight;
  if (maxScroll <= 1) {
    scrollProgress.classList.remove('is-visible');
    return;
  }

  const percent = Math.min(100, Math.max(0, Math.round(window.scrollY / maxScroll * 100)));
  scrollProgressLabel.textContent = `${percent}% down · ${100 - percent}% left`;
  scrollProgress.setAttribute('aria-label', `Page scroll progress: ${percent}% scrolled, ${100 - percent}% remaining`);
  scrollProgressFill.style.transform = `scaleX(${percent / 100})`;
}
function scheduleScrollProgressUpdate() {
  if (scrollProgressFrame) return;
  scrollProgressFrame = requestAnimationFrame(() => {
    scrollProgressFrame = 0;
    updateScrollProgress();
  });
}
function showScrollProgress() {
  scheduleScrollProgressUpdate();
  scrollProgress.classList.add('is-visible');
  window.clearTimeout(scrollProgressHideTimeout);
  scrollProgressHideTimeout = window.setTimeout(() => {
    scrollProgress.classList.remove('is-visible');
  }, 1000);
}

window.addEventListener('scroll', showScrollProgress, { passive:true });
window.addEventListener('resize', scheduleScrollProgressUpdate);
new ResizeObserver(scheduleScrollProgressUpdate).observe(document.body);
scheduleScrollProgressUpdate();

const functionToggle = document.querySelector('.function-collapse-toggle');
const functionContent = functionToggle && document.getElementById(functionToggle.getAttribute('aria-controls'));
if (functionToggle && functionContent) {
  const mobileViewport = window.matchMedia('(max-width: 720px)');
  const setFunctionsCollapsed = collapsed => {
    functionContent.classList.toggle('is-collapsed', collapsed);
    functionContent.inert = collapsed;
    functionToggle.setAttribute('aria-expanded', String(!collapsed));
    const action = collapsed ? 'Show' : 'Hide';
    functionToggle.querySelector('.function-collapse-state').textContent = action;
    functionToggle.setAttribute('aria-label', `${action} functions`);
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