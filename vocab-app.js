import {
  addGroup,
  addWord,
  addWordRevision,
  createGroup,
  deleteGroup,
  deleteWord,
  importVocabulary,
  renameGroup,
  reorderWords,
  resetWordRevisions,
  setActiveGroup,
  subscribeToVocabulary,
  updateWord,
} from './src/repositories/vocabularyRepository.js';
import checkIcon from './images/icons/check.png';
import circleIcon from './images/icons/circle.png';
import deleteIcon from './images/icons/delete.png';
import editIcon from './images/icons/edit.png';
import { initFirebase } from './src/firebase/config.js';
import { onAuthStateChanged, signUpWithEmail, signInWithEmail, signOutUser } from './src/firebase/auth.js';
import { finishDataLoading, showAuthenticatedShell, showUnauthorized } from './src/app/app.js';
import { setAppState } from './src/app/state.js';
import { createEmptyModel, createId, escapeHtml, isGeneralGroup, REVISION_COLORS, sortByPosition } from './src/features/vocabulary/model.js';
import { initScrollToTopButton, scrollToTop } from './src/app/scrollToTop.js';
import { createImportPlan } from './src/features/import-export/mergePlan.js';
import { readPronunciationPreferences } from './src/features/pronunciation/preferences.js';

const STORAGE_KEY = 'wordnest_data_v1';
const wordAddedAtFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle:'medium',
  timeStyle:'short'
});
const localRevealState = { meaning: new Set(), pronunciation: new Set() };

function loadLocalRevealState(uid){
  for(const kind of Object.keys(localRevealState)){
    try{
      const saved = JSON.parse(localStorage.getItem(`wordnest_revealed_${kind}_v1_${uid}`) || '[]');
      localRevealState[kind] = new Set(Array.isArray(saved) ? saved : []);
    }catch{
      localRevealState[kind] = new Set();
    }
  }
}

function saveLocalRevealState(kind){
  if(!currentUser) return;
  try{
    localStorage.setItem(`wordnest_revealed_${kind}_v1_${currentUser.uid}`, JSON.stringify([...localRevealState[kind]]));
  }catch(error){
    console.warn('Could not save local practice state.', error);
  }
}

// Firebase runtime state
initFirebase();
initScrollToTopButton(document.getElementById('scrollToTopBtn'));
let currentUser = null;
let currentListenerUid = null;
let stopVocabularySubscription = null;
let vocabularyReady = false;
let hasVocabularyCache = false;
let vocabularyLoadFailed = false;

async function startUserSync(uid){
  // avoid duplicate listeners
  if(currentListenerUid === uid) return;
  if(stopVocabularySubscription) stopVocabularySubscription();
  currentListenerUid = uid;
  vocabularyReady = false;
  hasVocabularyCache = false;
  vocabularyLoadFailed = false;
  loadLocalRevealState(uid);
  let defaultGroupSelectionApplied = false;

  // start realtime listener
  stopVocabularySubscription = subscribeToVocabulary(uid, (normalized, metadata) => {
    if(metadata?.source === 'cache' || metadata?.source === 'offline-cache'){
      hasVocabularyCache = true;
    }
    if(!defaultGroupSelectionApplied){
      const generalGroup = normalized.groups.find(isGeneralGroup);
      if(generalGroup){
        const storedActiveGroup = normalized.activeGroup;
        normalized.activeGroup = generalGroup.id;
        if(metadata?.source === 'remote' || metadata?.source === 'offline-cache'){
          defaultGroupSelectionApplied = true;
          if(storedActiveGroup !== generalGroup.id){
            setActiveGroup(uid, generalGroup.id).catch(error => {
              console.error('Could not select the General group by default.', error);
            });
          }
        }
      }
    }
    const previous = data;
    replaceData(normalized);
    saveData();
    const canShowSnapshot = metadata?.source === 'remote'
      || metadata?.source === 'cache'
      || metadata?.source === 'offline-cache'
      || vocabularyReady;
    if(!canShowSnapshot) return;
    vocabularyReady = true;
    vocabularyLoadFailed = false;
    if(groupsNeedRefresh(previous, normalized)) renderGroups();
    finishDataLoading();
    renderWords();
  }, error => {
    console.error('Could not load vocabulary from Firebase.', error);
    vocabularyReady = true;
    vocabularyLoadFailed = !hasVocabularyCache;
    finishDataLoading();
    renderWords();
    showToast(hasVocabularyCache
      ? 'Could not connect; showing saved vocabulary'
      : 'Could not load your vocabulary');
  });
}

function stopUserSync(){
  if(stopVocabularySubscription) stopVocabularySubscription();
  stopVocabularySubscription = null;
  currentListenerUid = null;
}


let data = createEmptyModel();
setAppState({ data, vocabulary: data.words, groups: data.groups });

function replaceData(nextData){
  data = {
    ...nextData,
    words: nextData.words.map(word => ({
      ...word,
      revealed: localRevealState.meaning.has(word.id)
    }))
  };
  setAppState({ data, vocabulary: data.words, groups: data.groups });
}
let searchQuery = '';
let searchTimer = null;
let rearrangeWords = false;
let activeWordFilter = 'all';
let groupModalMode = 'create'; // 'create' | 'rename'
let editingWordId = null;
let pendingEditSave = null;
let groupPendingDelete = null;
let wordPendingDelete = null;
let openMenuGroupId = null;
let activeRevisionPaletteWordId = null;
let savingRevisionWordId = null;
let revisionDetailsReturnFocus = null;
let activeRevisionDetailsWordId = null;
let pendingRevisionResetWordId = null;
let activePronunciationAudio = null;
const pronunciationAudioCache = new Map();
const pronunciationAudioRequests = new Map();
const pronunciationPreloadQueue = [];
const pronunciationQueuedRequests = new Map();
const pronunciationPreloadWords = new WeakMap();
const MAX_AUTOMATIC_PRONUNCIATION_PRELOADS = 2;
let pronunciationPreloadActive = 0;
let pronunciationPreloadObserver = null;
let pronunciationQueueResumeAt = 0;
let pronunciationQueueTimer = null;
let automaticPronunciationPreloadCount = 0;

function syncAddLanguageFields(){
  const isKorean = document.getElementById('languageInput').value === 'ko';
  document.getElementById('wordInput').placeholder = isKorean ? 'Korean word' : 'English word';
  document.getElementById('pronunciationInput').hidden = !isKorean;
}

document.getElementById('languageInput').addEventListener('change', syncAddLanguageFields);
syncAddLanguageFields();

function saveData(){
  // All user data is persisted in Firebase only.
}

function requireAuth(){
  if(currentUser) return true;
  showAuthModal('login');
  return false;
}

function showToast(msg){
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.remove('show'), 2200);
}

function pronunciationCacheKey(text, language, preferences){
  return JSON.stringify([text.trim(), language, preferences.gender, preferences.pitch]);
}

async function preparePronunciationAudio(text, language, preferences = readPronunciationPreferences()){
  const key = pronunciationCacheKey(text, language, preferences);
  const cached = pronunciationAudioCache.get(key);
  if(cached) return cached;
  if(pronunciationAudioRequests.has(key)) return pronunciationAudioRequests.get(key);

  const request = (async () => {
    const response = await fetch('/api/tts', {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ text, language, gender:preferences.gender, pitch:preferences.pitch })
    });
    if(!response.ok){
      let message = 'Speech service is unavailable';
      try{
        const body = await response.json();
        if(body.error) message = body.error;
      }catch{}
      const error = new Error(message);
      if(response.status === 429){
        const retryAfter = Number(response.headers.get('Retry-After') || 60);
        error.message = `Speech service busy. Try again in ${retryAfter} seconds.`;
        error.retryAfter = retryAfter;
      }
      throw error;
    }
    const audioBlob = await response.blob();
    if(!audioBlob.size) throw new Error('Speech service returned no audio');

    const audioUrl = URL.createObjectURL(audioBlob);
    const audio = new Audio(audioUrl);
    audio.preload = 'auto';
    audio.volume = 1;
    audio.muted = false;
    audio.setAttribute('aria-hidden', 'true');
    audio.style.position = 'fixed';
    audio.style.width = '1px';
    audio.style.height = '1px';
    audio.style.opacity = '0';
    audio.style.pointerEvents = 'none';
    audio.addEventListener('ended', () => {
      if(activePronunciationAudio === audio) activePronunciationAudio = null;
    });
    audio.addEventListener('error', () => {
      if(activePronunciationAudio === audio) activePronunciationAudio = null;
    });
    document.body.appendChild(audio);
    audio.load();
    const entry = { audio, url:audioUrl };
    pronunciationAudioCache.set(key, entry);
    return entry;
  })();
  pronunciationAudioRequests.set(key, request);
  try{
    return await request;
  }finally{
    if(pronunciationAudioRequests.get(key) === request) pronunciationAudioRequests.delete(key);
  }
}

function queuePronunciationAudio(text, language, priority = false){
  const preferences = readPronunciationPreferences();
  const key = pronunciationCacheKey(text, language, preferences);
  if(pronunciationAudioCache.has(key) || pronunciationAudioRequests.has(key)){
    return preparePronunciationAudio(text, language, preferences);
  }
  const retryAfter = Math.ceil((pronunciationQueueResumeAt - Date.now()) / 1000);
  if(priority && retryAfter > 0){
    const error = new Error(`Speech service busy. Try again in ${retryAfter} seconds.`);
    error.retryAfter = retryAfter;
    return Promise.reject(error);
  }
  const existing = pronunciationQueuedRequests.get(key);
  if(existing){
    if(priority){
      const index = pronunciationPreloadQueue.indexOf(existing.item);
      if(index > 0){
        pronunciationPreloadQueue.splice(index, 1);
        pronunciationPreloadQueue.unshift(existing.item);
      }
    }
    return existing.promise;
  }

  let resolveRequest;
  let rejectRequest;
  const promise = new Promise((resolve, reject) => {
    resolveRequest = resolve;
    rejectRequest = reject;
  });
  const item = { key, text, language, preferences, resolve:resolveRequest, reject:rejectRequest };
  pronunciationQueuedRequests.set(key, { item, promise });
  if(priority) pronunciationPreloadQueue.unshift(item);
  else pronunciationPreloadQueue.push(item);
  startPronunciationPreloads();
  return promise;
}

function startPronunciationPreloads(){
  if(pronunciationPreloadActive || !pronunciationPreloadQueue.length) return;
  const wait = pronunciationQueueResumeAt - Date.now();
  if(wait > 0){
    if(!pronunciationQueueTimer){
      pronunciationQueueTimer = setTimeout(() => {
        pronunciationQueueTimer = null;
        startPronunciationPreloads();
      }, wait);
    }
    return;
  }
  const item = pronunciationPreloadQueue.shift();
  pronunciationQueuedRequests.delete(item.key);
  pronunciationPreloadActive = 1;
  let retryAfter = 0;
  void preparePronunciationAudio(item.text, item.language, item.preferences)
    .then(item.resolve)
    .catch(error => {
      retryAfter = error.retryAfter || 0;
      item.reject(error);
    })
    .finally(() => {
      pronunciationPreloadActive = 0;
      if(retryAfter) pronunciationQueueResumeAt = Date.now() + retryAfter * 1000;
      startPronunciationPreloads();
    });
}

function observePronunciationForPreload(card, word){
  if(typeof IntersectionObserver === 'undefined'){
    if(automaticPronunciationPreloadCount >= MAX_AUTOMATIC_PRONUNCIATION_PRELOADS) return;
    automaticPronunciationPreloadCount++;
    void queuePronunciationAudio(word.text, word.language).catch(error => {
      console.warn(`Could not preload pronunciation for "${word.text}".`, error);
    });
    return;
  }
  if(!pronunciationPreloadObserver){
    pronunciationPreloadObserver = new IntersectionObserver(entries => {
      for(const entry of entries){
        if(!entry.isIntersecting) continue;
        pronunciationPreloadObserver.unobserve(entry.target);
        if(automaticPronunciationPreloadCount >= MAX_AUTOMATIC_PRONUNCIATION_PRELOADS) continue;
        const observedWord = pronunciationPreloadWords.get(entry.target);
        if(!observedWord) continue;
        automaticPronunciationPreloadCount++;
        void queuePronunciationAudio(observedWord.text, observedWord.language).catch(error => {
          console.warn(`Could not preload pronunciation for "${observedWord.text}".`, error);
        });
      }
    }, { rootMargin:'0px', threshold:0.3 });
  }
  pronunciationPreloadWords.set(card, word);
  pronunciationPreloadObserver.observe(card);
}

async function playEdgePronunciation(text, language){
  try{
    const { audio } = await queuePronunciationAudio(text, language, true);
    if(activePronunciationAudio && activePronunciationAudio !== audio){
      activePronunciationAudio.pause();
      activePronunciationAudio.currentTime = 0;
    }
    activePronunciationAudio = audio;
    audio.currentTime = 0;
    await audio.play();
  }catch(error){
    if(activePronunciationAudio){
      activePronunciationAudio.pause();
      activePronunciationAudio = null;
    }
    playBrowserPronunciation(text, language);
  }
}

function playBrowserPronunciation(text, language){
  if(!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined'){
    throw new Error('Pronunciation is unavailable in this browser');
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = language === 'ko' ? 'ko-KR' : 'en-US';
  utterance.rate = language === 'ko' ? 0.9 : 0.85;
  const preferences = readPronunciationPreferences();
  utterance.pitch = Math.max(0.5, Math.min(1.5, 1 + preferences.pitch / 40));

  const voices = window.speechSynthesis.getVoices();
  const matchingVoice = voices.find(voice => voice.lang
    && voice.lang.toLowerCase().replace('_', '-').startsWith(utterance.lang.toLowerCase().slice(0, 2)));
  if(matchingVoice) utterance.voice = matchingVoice;

  window.speechSynthesis.speak(utterance);
}

function hasPreparedPronunciation(text, language){
  const key = pronunciationCacheKey(text, language, readPronunciationPreferences());
  return pronunciationAudioCache.has(key);
}

function render(){
  renderGroups();
  renderWords();
  saveData();
}

function renderWordSkeletons(grid){
  const columnCount = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length);
  const rowCount = window.matchMedia('(max-width: 720px)').matches ? 3 : 2;
  const skeletonCount = columnCount * rowCount;
  if(grid.childElementCount === skeletonCount
    && grid.querySelectorAll('.word-loading-card').length === skeletonCount) return;

  grid.replaceChildren();
  for(let index = 0; index < skeletonCount; index++){
    const card = document.createElement('div');
    card.className = 'word-loading-card';
    card.setAttribute('aria-hidden', 'true');
    for(const lineClass of ['title', '', 'short']){
      const line = document.createElement('span');
      line.className = `word-loading-line${lineClass ? ` ${lineClass}` : ''}`;
      card.appendChild(line);
    }
    grid.appendChild(card);
  }
}

window.addEventListener('resize', () => {
  if(document.documentElement.classList.contains('data-loading')){
    renderWordSkeletons(document.getElementById('wordGrid'));
  }
});

function groupsNeedRefresh(previous, next){
  if(previous.activeGroup !== next.activeGroup || previous.groups.length !== next.groups.length) return true;
  return next.groups.some((group, index) => {
    const oldGroup = previous.groups[index];
    if(!oldGroup || oldGroup.id !== group.id || oldGroup.name !== group.name) return true;
    const oldCount = previous.words.filter(word => word.groupId === group.id).length;
    const newCount = next.words.filter(word => word.groupId === group.id).length;
    return oldCount !== newCount;
  });
}

function renderGroups(){
  const row = document.getElementById('groupsRow');
  row.innerHTML = '';
  data.groups.forEach(g => {
    const count = data.words.filter(w => w.groupId === g.id).length;

    const wrap = document.createElement('div');
    wrap.className = 'group-chip-wrap';

    const chip = document.createElement('button');
    chip.className = 'group-chip' + (g.id === data.activeGroup ? ' active' : '');
    const canManageGroup = !isGeneralGroup(g);
    chip.innerHTML = g.name + ' <span class="count">' + count + '</span>' +
      (data.groups.length > 1 && canManageGroup ? ' <span class="group-menu-btn" data-menu="' + g.id + '"><span class="group-menu-icon" aria-hidden="true"></span></span>' : '');
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      if(!requireAuth()) return;
      if(e.target.closest('[data-menu]')){
        openMenuGroupId = (openMenuGroupId === g.id) ? null : g.id;
        renderGroups();
        return;
      }
      data.activeGroup = g.id;
      searchQuery = '';
      document.getElementById('searchInput').value = '';
      render();
    });
    wrap.appendChild(chip);

    if(openMenuGroupId === g.id && canManageGroup){
      const menu = document.createElement('div');
      menu.className = 'group-menu show';
      const renameBtn = document.createElement('button');
      renameBtn.textContent = 'change name';
      renameBtn.onclick = () => { openMenuGroupId = null; openGroupModal('rename', g.id); };
      const delBtn = document.createElement('button');
      delBtn.className = 'danger-item';
      delBtn.textContent = 'delete';
      delBtn.onclick = () => { openMenuGroupId = null; openDeleteGroupModal(g.id); };
      menu.appendChild(renameBtn);
      menu.appendChild(delBtn);
      wrap.appendChild(menu);
    }

    row.appendChild(wrap);
  });
  const newBtn = document.createElement('button');
  newBtn.className = 'group-chip-new';
  newBtn.textContent = '+ new group';
  newBtn.onclick = () => openGroupModal('create');
  row.appendChild(newBtn);
}

function getReadChanges(word, read){
  const changes = { read };
  if(read && !word.read && !Number.isFinite(word.firstReadAt)){
    changes.firstReadAt = Date.now();
  }
  return changes;
}

function renderWords(){
  const grid = document.getElementById('wordGrid');
  if(document.documentElement.classList.contains('data-loading')){
    renderWordSkeletons(grid);
    grid.classList.add('loading-grid');
    grid.setAttribute('aria-busy', 'true');
    return;
  }
  if(pronunciationPreloadObserver){
    pronunciationPreloadObserver.disconnect();
    pronunciationPreloadObserver = null;
  }
  grid.innerHTML = '';
  grid.classList.remove('loading-grid');
  grid.setAttribute('aria-busy', 'false');
  if(vocabularyLoadFailed){
    grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;">' +
      '<span class="word-serif">Could not load your words.</span>Check your connection and reload the page.' +
      '</div>';
    return;
  }
  // Ensure activeGroup exists; do not switch the user's current group on partial updates.
  // Only set a default when there is no activeGroup but groups are available.
  if(!data.activeGroup && data.groups && data.groups.length > 0){
    data.activeGroup = data.groups[0].id;
    try{ saveData(); }catch(e){}
  }

  const groupWords = sortByPosition(data.words.filter(w => w.groupId === data.activeGroup));
  const unreadCount = groupWords.filter(word => !word.read).length;
  document.getElementById('totalCount').textContent = data.words.length + ' words';
  document.getElementById('allWordsCount').textContent = groupWords.length;
  document.getElementById('unreadWordsCount').textContent = unreadCount;
  document.getElementById('readWordsCount').textContent = groupWords.length - unreadCount;

  let words = groupWords;
  if(activeWordFilter === 'read') words = words.filter(word => word.read);
  else if(activeWordFilter === 'unread') words = words.filter(word => !word.read);

  if(searchQuery){
    const q = searchQuery.toLowerCase();
    words = words.filter(w =>
      w.text.toLowerCase().includes(q) ||
      (w.meaning && w.meaning.toLowerCase().includes(q))
    );
  }

  if(words.length === 0){
    const msg = searchQuery ? 'No words found.' : activeWordFilter === 'unread' ? 'No unread words.' : activeWordFilter === 'read' ? 'No read words yet.' : 'There are no words in this group yet.';
    const sub = searchQuery ? 'Try something else.' : activeWordFilter === 'all' ? 'Start by adding an English word from above.' : 'Words will appear here when they match this filter.';
    grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;">' +
      '<span class="word-serif">' + msg + '</span>' + sub +
      '</div>';
    return;
  }
  

  words.forEach(w => {
    const card = document.createElement('div');
    card.className = 'word-card' + (w.read ? ' read' : '');
    card.dataset.wordId = w.id;
    const revisionHistory = Array.isArray(w.revisionHistory) ? w.revisionHistory : [];
    const latestRevision = revisionHistory[revisionHistory.length - 1];
    if(latestRevision && latestRevision.color !== 'transparent'){
      card.style.backgroundColor = latestRevision.color;
    }
    card.draggable = rearrangeWords && !searchQuery && activeWordFilter === 'all';
    if(card.draggable) card.title = 'Drag to rearrange';

    // right-side actions (mark / edit / delete)
    const actions = document.createElement('div');
    actions.className = 'card-actions';
    const markBtn = document.createElement('button');
    markBtn.className = 'icon-btn mark-btn';
    markBtn.title = w.read ? 'Mark as unread' : 'Mark as read';
    markBtn.innerHTML = `<img src="${w.read ? checkIcon : circleIcon}" alt="" aria-hidden="true">`;
    markBtn.onclick = (e) => {
      e.stopPropagation();
      if(!requireAuth()) return;
      const changes = getReadChanges(w, !w.read);
      if(currentUser){
        updateWord(currentUser.uid, w.id, changes).catch(err=>{ console.error(err); showToast('Update failed'); });
      } else {
        Object.assign(w, changes);
        showToast(w.read ? 'Marked as read' : 'Marked as unread');
        saveData(); render();
      }
    };
    // append mark button before edit
    actions.appendChild(markBtn);

    const editBtn = document.createElement('button');
    editBtn.className = 'icon-btn';
    editBtn.innerHTML = `<img src="${editIcon}" alt="" aria-hidden="true">`;
    editBtn.title = 'Edit';
    editBtn.onclick = () => openEditModal(w.id);

    const delBtn = document.createElement('button');
    delBtn.className = 'icon-btn del-btn';
    delBtn.innerHTML = `<img src="${deleteIcon}" alt="" aria-hidden="true">`;
    delBtn.title = 'Delete';
    delBtn.onclick = () => openDeleteWordModal(w.id);

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);

    const wordHeading = document.createElement('div');
    wordHeading.className = 'word-heading';
    const wordMain = document.createElement('div');
    wordMain.className = 'word-main';
    const wordEl = document.createElement('p');
    wordEl.className = 'word';
    wordEl.textContent = w.text;
    const speakBtn = document.createElement('button');
    speakBtn.className = 'word-icon-btn word-speak-btn';
    speakBtn.type = 'button';
    speakBtn.title = 'Play pronunciation';
    speakBtn.setAttribute('aria-label', `Play pronunciation for ${w.text}`);
    speakBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"></path><path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M18.5 5.5a9 9 0 0 1 0 13"></path></svg>';
    speakBtn.onclick = async event => {
      event.stopPropagation();
      try{
        if(!hasPreparedPronunciation(w.text, w.language)) showToast('Preparing pronunciation');
        await playEdgePronunciation(w.text, w.language);
        showToast('Playing pronunciation');
      }catch(error){
        console.error('Could not play pronunciation.', error);
        showToast(error.retryAfter
          ? `Speech service busy; retry in ${error.retryAfter}s`
          : error.message === 'Failed to fetch'
            ? 'Cannot reach pronunciation service'
            : error.message || 'Pronunciation failed');
      }
    };
    const copyBtn = document.createElement('button');
    copyBtn.className = 'word-icon-btn word-copy-btn';
    copyBtn.type = 'button';
    copyBtn.title = 'Copy word';
    copyBtn.setAttribute('aria-label', `Copy ${w.text}`);
    copyBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"></rect><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"></path></svg>';
    copyBtn.onclick = async event => {
      event.stopPropagation();
      try{
        if(!navigator.clipboard) throw new Error('Clipboard API unavailable');
        await navigator.clipboard.writeText(w.text);
        showToast('Word copied');
      }catch(error){
        const temporaryInput = document.createElement('textarea');
        temporaryInput.value = w.text;
        temporaryInput.style.position = 'fixed';
        temporaryInput.style.opacity = '0';
        document.body.appendChild(temporaryInput);
        temporaryInput.select();
        const copied = document.execCommand('copy');
        temporaryInput.remove();
        showToast(copied ? 'Word copied' : 'Copy failed');
      }
    };
    wordMain.appendChild(wordEl);
    wordMain.appendChild(speakBtn);
    wordHeading.appendChild(wordMain);
    wordHeading.appendChild(copyBtn);
    const languageEl = document.createElement('span');
    languageEl.className = 'word-language';
    languageEl.textContent = w.language === 'ko' ? 'Korean' : 'English';
    const addedAt = document.createElement('time');
    addedAt.className = 'word-added-at';
    if(Number.isFinite(w.createdAt)){
      addedAt.dateTime = new Date(w.createdAt).toISOString();
      addedAt.textContent = `Added ${wordAddedAtFormatter.format(w.createdAt)}`;
    }else{
      addedAt.textContent = 'Added date unavailable';
    }
    const timestamps = document.createElement('div');
    timestamps.className = 'word-timestamps';
    timestamps.appendChild(addedAt);
    if(Number.isFinite(w.firstReadAt)){
      const firstReadAt = document.createElement('time');
      firstReadAt.className = 'word-read-at';
      firstReadAt.dateTime = new Date(w.firstReadAt).toISOString();
      firstReadAt.textContent = `First read ${wordAddedAtFormatter.format(w.firstReadAt)}`;
      timestamps.appendChild(firstReadAt);
    }

    const meaningBtn = document.createElement('button');
    if(w.revealed){
      meaningBtn.className = 'meaning-revealed';
      meaningBtn.textContent = w.meaning ? w.meaning : 'Meaning did not save';
    } else {
      meaningBtn.className = 'meaning-toggle';
      meaningBtn.textContent = 'tap to see meaning';
    }
    meaningBtn.onclick = () => {
      if(!requireAuth()) return;
      if(localRevealState.meaning.has(w.id)) localRevealState.meaning.delete(w.id);
      else localRevealState.meaning.add(w.id);
      saveLocalRevealState('meaning');
      w.revealed = localRevealState.meaning.has(w.id);
      renderWords();
    };

    let pronunciationBtn = null;
    if(w.language === 'ko'){
      pronunciationBtn = document.createElement('button');
      const pronunciationRevealed = localRevealState.pronunciation.has(w.id);
      pronunciationBtn.className = pronunciationRevealed ? 'meaning-revealed' : 'meaning-toggle';
      pronunciationBtn.textContent = pronunciationRevealed
        ? (w.pronunciation || 'Pronunciation not added')
        : 'tap to see pronunciation';
      pronunciationBtn.onclick = () => {
        if(!requireAuth()) return;
        if(localRevealState.pronunciation.has(w.id)) localRevealState.pronunciation.delete(w.id);
        else localRevealState.pronunciation.add(w.id);
        saveLocalRevealState('pronunciation');
        renderWords();
      };
    }

    const wordDetails = document.createElement('div');
    wordDetails.className = 'word-details';
    wordDetails.appendChild(meaningBtn);
    if(pronunciationBtn) wordDetails.appendChild(pronunciationBtn);

    card.appendChild(actions);
    card.appendChild(languageEl);
    card.appendChild(wordHeading);
    card.appendChild(wordDetails);

    if(w.example && w.example.trim()){
      const exEl = document.createElement('p');
      exEl.className = 'example-line';
      const exampleLabel = document.createElement('strong');
      exampleLabel.className = 'example-label';
      exampleLabel.textContent = 'Ex: ';
      const exampleText = document.createElement('span');
      exampleText.innerHTML = highlightWordInExample(w.example, w.text);
      exEl.append(exampleLabel, exampleText);
      card.appendChild(exEl);
    }
    card.appendChild(timestamps);

    const revisionActions = document.createElement('div');
    revisionActions.className = 'word-revision-actions';
    const reviseButton = document.createElement('button');
    reviseButton.className = 'word-revise-btn';
    reviseButton.type = 'button';
    reviseButton.textContent = revisionHistory.length
      ? `Revise · ${revisionHistory.length}`
      : 'Revise';
    reviseButton.setAttribute('aria-label', `Record a revision for ${w.text}`);
    reviseButton.setAttribute('aria-expanded', String(activeRevisionPaletteWordId === w.id));
    reviseButton.onclick = event => {
      event.stopPropagation();
      if(!requireAuth()) return;
      activeRevisionPaletteWordId = activeRevisionPaletteWordId === w.id ? null : w.id;
      renderWords();
    };
    const moreButton = document.createElement('button');
    moreButton.className = 'word-more-btn';
    moreButton.type = 'button';
    moreButton.textContent = 'More';
    moreButton.setAttribute('aria-label', `Show details and revision history for ${w.text}`);
    moreButton.onclick = event => {
      event.stopPropagation();
      openRevisionDetails(w.id);
    };
    revisionActions.append(reviseButton, moreButton);
    card.appendChild(revisionActions);

    if(activeRevisionPaletteWordId === w.id){
      const palette = document.createElement('div');
      palette.className = 'revision-palette';
      palette.setAttribute('role', 'group');
      palette.setAttribute('aria-label', `Choose a background color for ${w.text}`);
      const paletteLabel = document.createElement('span');
      paletteLabel.className = 'revision-palette-label';
      paletteLabel.textContent = 'Choose color';
      palette.appendChild(paletteLabel);
      REVISION_COLORS.forEach(color => {
        const colorButton = document.createElement('button');
        colorButton.className = 'revision-color-swatch' + (color.value === 'transparent' ? ' transparent' : '');
        colorButton.type = 'button';
        colorButton.style.backgroundColor = color.value;
        colorButton.title = color.name;
        colorButton.setAttribute('aria-label', `${color.name} revision background`);
        colorButton.disabled = savingRevisionWordId === w.id;
        colorButton.onclick = event => {
          event.stopPropagation();
          recordWordRevision(w.id, color.value);
        };
        palette.appendChild(colorButton);
      });
      card.appendChild(palette);
    }

    grid.appendChild(card);
    observePronunciationForPreload(card, w);
  });

}

function formatWordTimestamp(timestamp){
  if(!Number.isFinite(timestamp) || !Number.isFinite(new Date(timestamp).getTime())){
    return 'Date unavailable';
  }
  return wordAddedAtFormatter.format(timestamp);
}

function appendRevisionDetailRow(container, label, value){
  const row = document.createElement('div');
  row.className = 'revision-detail-row';
  const term = document.createElement('dt');
  term.textContent = label;
  const description = document.createElement('dd');
  description.textContent = value;
  row.append(term, description);
  container.appendChild(row);
}

function openRevisionDetails(wordId){
  if(!requireAuth()) return;
  const word = data.words.find(item => item.id === wordId);
  if(!word) return;

  const backdrop = document.getElementById('revisionDetailsBackdrop');
  if(!backdrop.classList.contains('show')) revisionDetailsReturnFocus = document.activeElement;
  activeRevisionDetailsWordId = wordId;
  renderRevisionDetails(word);
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
  document.getElementById('closeRevisionDetailsIcon').focus();
}

function renderRevisionDetails(word){
  const title = document.getElementById('revisionDetailsTitle');
  const content = document.getElementById('revisionDetailsContent');
  const resetButton = document.getElementById('resetRevisionHistoryBtn');
  const revisions = Array.isArray(word.revisionHistory) ? word.revisionHistory : [];
  title.textContent = `Word details: ${word.text}`;
  resetButton.hidden = !revisions.length;
  content.replaceChildren();

  const summary = document.createElement('div');
  summary.className = 'revision-word-summary';
  const language = document.createElement('span');
  language.className = 'word-language';
  language.textContent = word.language === 'ko' ? 'Korean' : 'English';
  const wordText = document.createElement('p');
  wordText.className = 'revision-word-text';
  wordText.textContent = word.text;
  summary.append(language, wordText);
  if(word.meaning){
    const meaning = document.createElement('p');
    meaning.className = 'revision-word-description';
    meaning.textContent = word.meaning;
    summary.appendChild(meaning);
  }
  if(word.pronunciation){
    const pronunciation = document.createElement('p');
    pronunciation.className = 'revision-word-description';
    pronunciation.textContent = `Pronunciation: ${word.pronunciation}`;
    summary.appendChild(pronunciation);
  }
  if(word.example){
    const example = document.createElement('p');
    example.className = 'revision-word-description';
    example.textContent = `Example: ${word.example}`;
    summary.appendChild(example);
  }
  content.appendChild(summary);

  const metadata = document.createElement('dl');
  metadata.className = 'revision-details-meta';
  appendRevisionDetailRow(metadata, 'Added', formatWordTimestamp(word.createdAt));
  appendRevisionDetailRow(
    metadata,
    'First marked read',
    Number.isFinite(word.firstReadAt) ? formatWordTimestamp(word.firstReadAt) : 'Not marked read yet'
  );
  appendRevisionDetailRow(metadata, 'Total revisions', String(revisions.length));
  content.appendChild(metadata);

  const historyTitle = document.createElement('h4');
  historyTitle.className = 'revision-history-title';
  historyTitle.textContent = `Revision history (${revisions.length})`;
  content.appendChild(historyTitle);
  if(!revisions.length){
    const empty = document.createElement('p');
    empty.className = 'revision-history-empty';
    empty.textContent = 'No revisions recorded yet.';
    content.appendChild(empty);
  }else{
    const historyList = document.createElement('ol');
    historyList.className = 'revision-history-list';
    revisions.forEach((revision, index) => {
      const item = document.createElement('li');
      const swatch = document.createElement('span');
      swatch.className = 'revision-history-swatch' + (revision.color === 'transparent' ? ' transparent' : '');
      swatch.style.backgroundColor = revision.color;
      swatch.setAttribute('aria-label', revision.color === 'transparent' ? 'No color change' : `Color ${revision.color}`);
      const eventLabel = document.createElement('span');
      eventLabel.className = 'revision-history-number';
      eventLabel.textContent = `Revision ${index + 1}`;
      const timestamp = document.createElement('time');
      timestamp.textContent = formatWordTimestamp(revision.timestamp);
      if(Number.isFinite(revision.timestamp) && Number.isFinite(new Date(revision.timestamp).getTime())){
        timestamp.dateTime = new Date(revision.timestamp).toISOString();
      }
      item.append(swatch, eventLabel, timestamp);
      historyList.appendChild(item);
    });
    content.appendChild(historyList);
  }
}

function closeRevisionDetails(){
  const backdrop = document.getElementById('revisionDetailsBackdrop');
  backdrop.classList.remove('show');
  backdrop.setAttribute('aria-hidden', 'true');
  if(revisionDetailsReturnFocus && typeof revisionDetailsReturnFocus.focus === 'function'){
    revisionDetailsReturnFocus.focus();
  }
  revisionDetailsReturnFocus = null;
  activeRevisionDetailsWordId = null;
}

function openRevisionResetConfirmation(){
  if(!requireAuth()) return;
  const word = data.words.find(item => item.id === activeRevisionDetailsWordId);
  if(!word || !word.revisionHistory?.length) return;
  pendingRevisionResetWordId = word.id;
  const backdrop = document.getElementById('revisionResetBackdrop');
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
  document.getElementById('cancelRevisionResetBtn').focus();
}

function closeRevisionResetConfirmation(restoreFocus = true){
  const backdrop = document.getElementById('revisionResetBackdrop');
  backdrop.classList.remove('show');
  backdrop.setAttribute('aria-hidden', 'true');
  pendingRevisionResetWordId = null;
  if(restoreFocus){
    const resetButton = document.getElementById('resetRevisionHistoryBtn');
    (resetButton.hidden ? document.getElementById('closeRevisionDetailsIcon') : resetButton).focus();
  }
}

async function confirmRevisionReset(){
  if(!requireAuth() || !pendingRevisionResetWordId) return;
  const wordId = pendingRevisionResetWordId;
  const confirmButton = document.getElementById('confirmRevisionResetBtn');
  confirmButton.disabled = true;
  try{
    if(currentUser) await resetWordRevisions(currentUser.uid, wordId);
    const word = data.words.find(item => item.id === wordId);
    if(!word) throw new Error('Word no longer exists.');
    word.revisionHistory = [];
    if(activeRevisionPaletteWordId === wordId) activeRevisionPaletteWordId = null;
    saveData();
    renderWords();
    closeRevisionResetConfirmation(false);
    renderRevisionDetails(word);
    document.getElementById('closeRevisionDetailsIcon').focus();
    showToast('Revision history reset');
  }catch(error){
    console.error('Could not reset word revisions.', error);
    showToast('Revision reset failed');
  }finally{
    confirmButton.disabled = false;
  }
}

async function recordWordRevision(wordId, color){
  if(!requireAuth()) return;
  if(!REVISION_COLORS.some(option => option.value === color)) return;
  const word = data.words.find(item => item.id === wordId);
  if(!word || savingRevisionWordId === wordId) return;

  const revision = { id: createId('r'), timestamp: Date.now(), color };
  savingRevisionWordId = wordId;
  renderWords();
  try{
    if(currentUser){
      await addWordRevision(currentUser.uid, wordId, revision);
    }
    const latestWord = data.words.find(item => item.id === wordId);
    if(latestWord && !(latestWord.revisionHistory || []).some(item => item.id === revision.id)){
      latestWord.revisionHistory = [...(latestWord.revisionHistory || []), revision]
        .sort((a, b) => a.timestamp - b.timestamp);
    }
    activeRevisionPaletteWordId = null;
    saveData();
    showToast('Revision saved');
  }catch(error){
    console.error('Could not save word revision.', error);
    showToast('Revision save failed');
  }finally{
    savingRevisionWordId = null;
    renderWords();
  }
}

document.getElementById('closeRevisionDetailsIcon').addEventListener('click', closeRevisionDetails);
document.getElementById('closeRevisionDetailsBtn').addEventListener('click', closeRevisionDetails);
document.getElementById('resetRevisionHistoryBtn').addEventListener('click', openRevisionResetConfirmation);
document.getElementById('cancelRevisionResetBtn').addEventListener('click', () => closeRevisionResetConfirmation());
document.getElementById('confirmRevisionResetBtn').addEventListener('click', confirmRevisionReset);
document.getElementById('revisionDetailsBackdrop').addEventListener('click', event => {
  if(event.target.id === 'revisionDetailsBackdrop') closeRevisionDetails();
});
document.getElementById('revisionResetBackdrop').addEventListener('click', event => {
  if(event.target.id === 'revisionResetBackdrop') closeRevisionResetConfirmation();
});
document.addEventListener('keydown', event => {
  if(event.key === 'Escape'){
    if(document.getElementById('revisionResetBackdrop').classList.contains('show')){
      closeRevisionResetConfirmation();
    }else if(document.getElementById('revisionDetailsBackdrop').classList.contains('show')){
      closeRevisionDetails();
    }
  }
});

function highlightWordInExample(example, word){
  const escaped = escapeHtml(example);
  const wordEsc = word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if(!wordEsc) return escaped;
  const re = new RegExp('(' + wordEsc + '\\w*)', 'gi');
  return escaped.replace(re, '<b>$1</b>');
}

function closeAddWordModal(){
  const backdrop = document.getElementById('addWordBackdrop');
  backdrop.classList.remove('show');
  backdrop.setAttribute('aria-hidden', 'true');
}

function scrollToPageTop(){
  scrollToTop();
}

document.getElementById('openAddWordBtn').addEventListener('click', () => {
  if(!requireAuth()) return;
  syncAddLanguageFields();
  const backdrop = document.getElementById('addWordBackdrop');
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
  document.getElementById('wordInput').focus();
});
document.getElementById('closeAddWordBtn').addEventListener('click', closeAddWordModal);

document.getElementById('addWordBtn').onclick = () => {
  if(!requireAuth()) return;
  const wordInput = document.getElementById('wordInput');
  const meaningInput = document.getElementById('meaningInput');
  const exampleInput = document.getElementById('exampleInput');
  const pronunciationInput = document.getElementById('pronunciationInput');
  const languageInput = document.getElementById('languageInput');
  const text = wordInput.value.trim();
  if(!text){
    wordInput.style.borderColor = '#B5502F';
    wordInput.focus();
    return;
  }
  wordInput.style.borderColor = '';
  const newWord = {
    id: createId(),
    text: text,
    createdAt: Date.now(),
    language: languageInput.value,
    pronunciation: languageInput.value === 'ko' ? pronunciationInput.value.trim() : '',
    meaning: meaningInput.value.trim(),
    example: exampleInput.value.trim(),
    groupId: data.activeGroup,
    revealed: false,
    read: false
  };
  const activeWords = data.words.filter(word => word.groupId === data.activeGroup);
  newWord.position = activeWords.reduce((minimum, word) =>
    Number.isFinite(word.position) ? Math.min(minimum, word.position) : minimum, 0) - 1;
  searchQuery = '';
  document.getElementById('searchInput').value = '';
  if(currentUser){
    // write single word to cloud; listener will update UI
    addWord(currentUser.uid, newWord).then(() => {
      showToast('Saved');
      scrollToPageTop();
    }).catch(err => {
      showToast('Save failed');
      console.error(err);
    });
  } else {
    data.words.unshift(newWord);
    saveData();
    render();
    scrollToPageTop();
  }
  wordInput.value = '';
  meaningInput.value = '';
  exampleInput.value = '';
  pronunciationInput.value = '';
  closeAddWordModal();
};

document.getElementById('wordInput').addEventListener('keydown', e => {
  if(e.key === 'Enter') document.getElementById('meaningInput').focus();
});
document.getElementById('meaningInput').addEventListener('keydown', e => {
  if(e.key === 'Enter'){
    const pronunciationInput = document.getElementById('pronunciationInput');
    document.getElementById(pronunciationInput.hidden ? 'exampleInput' : 'pronunciationInput').focus();
  }
});
document.getElementById('pronunciationInput').addEventListener('keydown', e => {
  if(e.key === 'Enter') document.getElementById('exampleInput').focus();
});
document.getElementById('exampleInput').addEventListener('keydown', e => {
  if(e.key === 'Enter') document.getElementById('addWordBtn').click();
});

/* ---- Auth UI modal helpers (simple) ---- */
/* ---- Auth UI modal helpers (static modal) ---- */
function showAuthModal(mode){
  // mode: 'login' | 'signup'
  const bd = document.getElementById('authModalBackdrop');
  if(!bd) return;
  bd.classList.add('show');
  bd.setAttribute('aria-hidden', 'false');
  bd.dataset.mode = mode;
  const title = document.getElementById('authModalTitle');
  const confirm = document.getElementById('confirmAuthBtn');
  if(mode === 'signup'){
    title.textContent = 'Sign up';
    confirm.textContent = 'Sign up';
  } else {
    title.textContent = 'Login';
    confirm.textContent = 'Login';
  }
  document.getElementById('authEmail').value = '';
  document.getElementById('authPassword').value = '';
  document.getElementById('authEmail').focus();
}
function hideAuthModal(){
  const bd = document.getElementById('authModalBackdrop');
  if(!bd) return;
  bd.classList.remove('show');
  bd.setAttribute('aria-hidden', 'true');
}

function showLogoutModal(){
  const bd = document.getElementById('logoutBackdrop');
  if(!bd) return;
  bd.classList.add('show');
  document.getElementById('cancelLogoutBtn').focus();
}
function hideLogoutModal(){
  const bd = document.getElementById('logoutBackdrop');
  if(!bd) return;
  bd.classList.remove('show');
}
document.getElementById('cancelLogoutBtn').onclick = () => hideLogoutModal();
document.getElementById('logoutBackdrop').addEventListener('click', e => { if(e.target.id === 'logoutBackdrop') hideLogoutModal(); });
document.getElementById('confirmLogoutBtn').onclick = async () => {
  hideLogoutModal();
  try{ await signOutUser(); showToast('Signed out'); }catch(e){ console.error(e); showToast('Sign out failed'); }
};

// listen for auth state changes
onAuthStateChanged(async user => {
  if(user){
    currentUser = user;
    showAuthenticatedShell(user);
    startUserSync(user.uid).catch(error => {
      console.error(error);
      finishDataLoading();
      showToast('Could not load your vocabulary');
    });
  } else {
    showUnauthorized();
    window.location.replace('home.html');
    return;
    currentUser = null;
    document.getElementById('logoutBtn').style.display = 'none';
    document.getElementById('loginBtn').style.display = 'inline-block';
    document.getElementById('signupBtn').style.display = 'inline-block';
    document.getElementById('userEmail').textContent = '';
    stopUserSync();
    // On sign-out, remove cached user vocabulary so the next visitor doesn't see it.
    try{ localStorage.removeItem(STORAGE_KEY); }catch(e){}
    // reset cloud-only mode flag when signed out
    window.cloudOnlyMode = false;
    // seed with default empty model (do not reload stale local data)
    replaceData(createEmptyModel());
    render();
  }
});

// auth modal buttons
document.getElementById('cancelAuthBtn').onclick = () => hideAuthModal();
document.getElementById('authModalBackdrop').addEventListener('click', e => { if(e.target.id === 'authModalBackdrop') hideAuthModal(); });
document.getElementById('confirmAuthBtn').onclick = async () => {
  const mode = document.getElementById('authModalBackdrop').dataset.mode || 'login';
  const email = document.getElementById('authEmail').value.trim();
  const pwd = document.getElementById('authPassword').value;
  if(!email || !pwd){ showToast('Provide email and password'); return; }
  try{
    if(mode === 'signup'){
      await signUpWithEmail(email, pwd);
      showToast('Signed up');
    } else {
      await signInWithEmail(email, pwd);
      showToast('Signed in');
    }
    hideAuthModal();
  }catch(err){ console.error(err); showToast(err.message || 'Auth error'); }
};

/* ---- Search ---- */
const searchInput = document.getElementById('searchInput');
searchInput.addEventListener('input', event => {
  searchQuery = event.target.value.trim();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => renderWords(), 120);
});

document.querySelectorAll('[data-word-filter]').forEach(button => button.addEventListener('click', () => {
  activeWordFilter = button.dataset.wordFilter;
  document.querySelectorAll('[data-word-filter]').forEach(item => {
    item.classList.toggle('active', item === button);
    item.setAttribute('aria-pressed', String(item === button));
  });
  renderWords();
  if(rearrangeWords && activeWordFilter !== 'all') showToast('Switch to All words to rearrange');
}));

const wordGrid = document.getElementById('wordGrid');
let draggedWordId = null;
const rearrangeWordsBtn = document.getElementById('rearrangeWordsBtn');
rearrangeWordsBtn.addEventListener('click', () => {
  rearrangeWords = !rearrangeWords;
  rearrangeWordsBtn.setAttribute('aria-label', rearrangeWords ? 'Stop rearranging words' : 'Rearrange words');
  rearrangeWordsBtn.title = rearrangeWords ? 'Stop rearranging words' : 'Rearrange words';
  rearrangeWordsBtn.setAttribute('aria-pressed', String(rearrangeWords));
  renderWords();
  if(rearrangeWords && (searchQuery || activeWordFilter !== 'all')) showToast('Clear search and switch to All words to rearrange');
});
wordGrid.addEventListener('dragstart', event => {
  const card = event.target.closest('.word-card[draggable="true"]');
  if(!card || !rearrangeWords || searchQuery || activeWordFilter !== 'all' || !currentUser) return;
  draggedWordId = card.dataset.wordId;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggedWordId);
  card.classList.add('dragging');
});
wordGrid.addEventListener('dragover', event => {
  const card = event.target.closest('.word-card[draggable="true"]');
  if(!card || !draggedWordId) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
});
wordGrid.addEventListener('drop', async event => {
  const card = event.target.closest('.word-card[draggable="true"]');
  if(!card || !rearrangeWords || !draggedWordId || activeWordFilter !== 'all' || !currentUser) return;
  event.preventDefault();
  const words = sortByPosition(data.words.filter(word => word.groupId === data.activeGroup));
  const draggedIndex = words.findIndex(word => word.id === draggedWordId);
  const targetIndex = words.findIndex(word => word.id === card.dataset.wordId);
  if(draggedIndex < 0 || targetIndex < 0 || draggedIndex === targetIndex) return;
  [words[draggedIndex], words[targetIndex]] = [words[targetIndex], words[draggedIndex]];
  try{
    await reorderWords(currentUser.uid, words.map(word => word.id));
    words.forEach((word, position) => { word.position = position; });
    renderWords();
  }catch(error){
    console.error(error);
    showToast('Could not save word order');
  }
});
wordGrid.addEventListener('dragend', () => {
  draggedWordId = null;
  wordGrid.querySelectorAll('.dragging').forEach(card => card.classList.remove('dragging'));
});

/* ---- Group create/rename modal ---- */
function openGroupModal(mode, groupId){
  if(!requireAuth()) return;
  if(mode === 'rename' && isGeneralGroup(data.groups.find(group => group.id === groupId) || { id: groupId })){
    showToast('The General group cannot be renamed');
    return;
  }
  groupModalMode = mode;
  const titleEl = document.getElementById('groupModalTitle');
  const saveBtn = document.getElementById('saveGroupBtn');
  const input = document.getElementById('newGroupInput');
  if(mode === 'rename'){
    titleEl.textContent = 'Change group name';
    saveBtn.textContent = 'save';
    const g = data.groups.find(g => g.id === groupId);
    input.value = g ? g.name : '';
    input.dataset.editingId = groupId;
  } else {
    titleEl.textContent = 'New group';
    saveBtn.textContent = 'Create';
    input.value = '';
    delete input.dataset.editingId;
  }
  document.getElementById('modalBackdrop').classList.add('show');
  input.focus();
}
function closeGroupModal(){
  document.getElementById('modalBackdrop').classList.remove('show');
}
document.getElementById('cancelGroupBtn').onclick = closeGroupModal;
document.getElementById('modalBackdrop').addEventListener('click', e => {
  if(e.target.id === 'modalBackdrop') closeGroupModal();
});
document.getElementById('saveGroupBtn').onclick = () => {
  if(!requireAuth()) return;
  const input = document.getElementById('newGroupInput');
  const name = input.value.trim();
  if(!name){
    input.style.borderColor = '#B5502F';
    return;
  }
  input.style.borderColor = '';
  if(groupModalMode === 'rename' && input.dataset.editingId){
    const id = input.dataset.editingId;
    if(currentUser){
      renameGroup(currentUser.uid, id, name).catch(err => {
        console.error(err);
        showToast(err.message || 'Update failed');
      });
    } else {
      const g = data.groups.find(g => g.id === id);
      if(g && !isGeneralGroup(g)) g.name = name;
      else showToast('The General group cannot be renamed');
    }
  } else {
    const id = createId('g');
    if(currentUser){
      createGroup(currentUser.uid, { id, name }).catch(err => {
        console.error(err);
        showToast('Create failed');
      });
    } else {
      data.groups.push({id, name});
      data.activeGroup = id;
    }
  }
  closeGroupModal();
  render();
};
document.getElementById('newGroupInput').addEventListener('keydown', e => {
  if(e.key === 'Enter') document.getElementById('saveGroupBtn').click();
});

// Auth modal: Enter navigates to password then confirm
document.getElementById('authEmail').addEventListener('keydown', e => {
  if(e.key === 'Enter'){
    e.preventDefault();
    document.getElementById('authPassword').focus();
  }
});
document.getElementById('authPassword').addEventListener('keydown', e => {
  if(e.key === 'Enter'){
    e.preventDefault();
    document.getElementById('confirmAuthBtn').click();
  }
});

// Password show/hide toggle for auth modal (eye icon inside input)
const toggleBtn = document.getElementById('toggleAuthPassword');
if(toggleBtn){
  const eyeIcon = '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M12 5C7 5 2.73 8.11 1 12c1.73 3.89 6 7 11 7s9.27-3.11 11-7c-1.73-3.89-6-7-11-7zm0 12a5 5 0 110-10 5 5 0 010 10z"/><circle cx="12" cy="12" r="2.5"/></svg>';
  const eyeOffIcon = '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M12 6a9.77 9.77 0 018.94 5.5A12.29 12.29 0 0019 13a9.77 9.77 0 01-7 3 9.77 9.77 0 01-8.94-5.5A12.29 12.29 0 005 11c1.5-2.98 4.5-5 7-5zm9.19 13.19L4.81 3.81 3.4 5.22l2.1 2.1A12.25 12.25 0 001 12s4 7 11 7a12.33 12.33 0 005.68-1.28l2.12 2.12 1.41-1.41z"/></svg>';
  // initialize as hidden (eye icon means show password)
  toggleBtn.innerHTML = eyeIcon;
  toggleBtn.setAttribute('aria-label', 'Show password');
  toggleBtn.addEventListener('click', () => {
    const pwd = document.getElementById('authPassword');
    if(!pwd) return;
    if(pwd.type === 'password'){
      pwd.type = 'text';
      toggleBtn.innerHTML = eyeOffIcon;
      toggleBtn.setAttribute('aria-label', 'Hide password');
    } else {
      pwd.type = 'password';
      toggleBtn.innerHTML = eyeIcon;
      toggleBtn.setAttribute('aria-label', 'Show password');
    }
    pwd.focus();
  });
}

/* ---- Group delete ---- */
function openDeleteGroupModal(groupId){
  if(!requireAuth()) return;
  if(isGeneralGroup(data.groups.find(group => group.id === groupId) || { id: groupId })){
    showToast('The General group cannot be deleted');
    return;
  }
  groupPendingDelete = groupId;
  const g = data.groups.find(g => g.id === groupId);
  const count = data.words.filter(w => w.groupId === groupId).length;
  document.getElementById('deleteGroupMsg').textContent =
    '"' + (g ? g.name : '') + '". It will delete the group and also ' + count + ' words which cannot be restored.';
  document.getElementById('deleteGroupBackdrop').classList.add('show');
}
document.getElementById('cancelDeleteGroupBtn').onclick = () => {
  document.getElementById('deleteGroupBackdrop').classList.remove('show');
  groupPendingDelete = null;
};
document.getElementById('deleteGroupBackdrop').addEventListener('click', e => {
  if(e.target.id === 'deleteGroupBackdrop'){
    e.currentTarget.classList.remove('show');
    groupPendingDelete = null;
  }
});
document.getElementById('confirmDeleteGroupBtn').onclick = () => {
  if(!requireAuth()) return;
  if(!groupPendingDelete) return;
  const gid = groupPendingDelete;
  if(isGeneralGroup(data.groups.find(group => group.id === gid) || { id: gid })){
    document.getElementById('deleteGroupBackdrop').classList.remove('show');
    groupPendingDelete = null;
    showToast('The General group cannot be deleted');
    return;
  }
  if(currentUser){
    (async () => {
      try{
        await deleteGroup(currentUser.uid, gid);
        document.getElementById('deleteGroupBackdrop').classList.remove('show');
        groupPendingDelete = null;
        showToast('Group is deleted');
      }catch(err){ console.error(err); showToast('Delete failed'); }
    })();
  } else {
    data.words = data.words.filter(w => w.groupId !== gid);
    data.groups = data.groups.filter(g => g.id !== gid);
    if(data.groups.length === 0){
      const id = createId('g');
      data.groups.push({id, name:'General'});
      data.activeGroup = id;
    } else if(data.activeGroup === gid){
      data.activeGroup = data.groups[0].id;
    }
    document.getElementById('deleteGroupBackdrop').classList.remove('show');
    groupPendingDelete = null;
    showToast('Group is deleted');
    render();
  }
};

/* ---- Word edit ---- */
function openEditModal(wordId){
  if(!requireAuth()) return;
  editingWordId = wordId;
  const w = data.words.find(w => w.id === wordId);
  if(!w) return;
  document.getElementById('editWordInput').value = w.text;
  document.getElementById('editLanguageInput').value = w.language || 'en';
  document.getElementById('editPronunciationInput').value = w.pronunciation || '';
  syncEditLanguageFields();
  document.getElementById('editMeaningInput').value = w.meaning || '';
  document.getElementById('editExampleInput').value = w.example || '';
  document.getElementById('editModalBackdrop').classList.add('show');
  document.getElementById('editWordInput').focus();
}
function closeEditModal(){
  document.getElementById('editModalBackdrop').classList.remove('show');
  editingWordId = null;
}
document.getElementById('cancelEditBtn').onclick = closeEditModal;
document.getElementById('editModalBackdrop').addEventListener('click', e => {
  if(e.target.id === 'editModalBackdrop') closeEditModal();
});
document.getElementById('saveEditBtn').onclick = () => {
  if(!requireAuth()) return;
  const textInput = document.getElementById('editWordInput');
  const text = textInput.value.trim();
  if(!text){
    textInput.style.borderColor = '#B5502F';
    return;
  }
  textInput.style.borderColor = '';
  const w = data.words.find(w => w.id === editingWordId);
  const language = document.getElementById('editLanguageInput').value;
  const newVals = { language, text, pronunciation: language === 'ko' ? document.getElementById('editPronunciationInput').value.trim() : '', meaning: document.getElementById('editMeaningInput').value.trim(), example: document.getElementById('editExampleInput').value.trim() };
  if(!w) return;
  pendingEditSave = {word:w, values:newVals};
  document.getElementById('editConfirmBackdrop').classList.add('show');
};
function closeEditConfirmation(){
  pendingEditSave = null;
  document.getElementById('editConfirmBackdrop').classList.remove('show');
}
document.getElementById('cancelEditConfirmBtn').onclick = closeEditConfirmation;
document.getElementById('editConfirmBackdrop').addEventListener('click', event => {
  if(event.target.id === 'editConfirmBackdrop') closeEditConfirmation();
});
document.getElementById('confirmEditBtn').onclick = () => {
  if(!pendingEditSave) return;
  const {word, values} = pendingEditSave;
  if(currentUser){
    const merged = Object.assign({}, word, values);
    updateWord(currentUser.uid, word.id, merged).catch(err => { console.error(err); showToast('Save failed'); });
  } else {
    word.text = values.text;
    word.meaning = values.meaning;
    word.example = values.example;
    closeEditModal();
    render();
  }
  closeEditConfirmation();
  closeEditModal();
};

function syncEditLanguageFields(){
  const isKorean = document.getElementById('editLanguageInput').value === 'ko';
  document.getElementById('editWordInput').placeholder = isKorean ? 'Korean word' : 'English word';
  document.getElementById('editPronunciationInput').hidden = !isKorean;
}

document.getElementById('editLanguageInput').addEventListener('change', syncEditLanguageFields);

// Enter-key navigation inside edit modal: move focus forward, save on final Enter
document.getElementById('editWordInput').addEventListener('keydown', e => {
  if(e.key === 'Enter'){
    e.preventDefault();
    document.getElementById('editMeaningInput').focus();
  }
});
document.getElementById('editMeaningInput').addEventListener('keydown', e => {
  if(e.key === 'Enter'){
    e.preventDefault();
    document.getElementById('editExampleInput').focus();
  }
});
document.getElementById('editExampleInput').addEventListener('keydown', e => {
  if(e.key === 'Enter'){
    e.preventDefault();
    document.getElementById('saveEditBtn').click();
  }
});

/* ---- Export ---- */
const exportBtn = document.getElementById('exportBtn');
if(exportBtn) exportBtn.onclick = () => {
  if(!requireAuth()) return;
  const blob = new Blob([JSON.stringify(data, null, 2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStr = new Date().toISOString().slice(0,10);
  a.href = url;
  a.download = 'word-nest-backup-' + dateStr + '.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('Backup is downloaded');
};

/* ---- Import: merge, never blind-replace ---- */
let pendingImport = null;

const importBtn = document.getElementById('importBtn');
if(importBtn) importBtn.onclick = () => {
  if(!requireAuth()) return;
  document.getElementById('importFile').click();
};
const dataMenuBtn = document.getElementById('dataMenuBtn');
if(dataMenuBtn) dataMenuBtn.onclick = event => {
  event.stopPropagation();
  const menu = document.getElementById('dataMenu');
  const isOpen = menu.classList.toggle('show');
  document.getElementById('dataMenuBtn').setAttribute('aria-expanded', String(isOpen));
};
const importFile = document.getElementById('importFile');
if(importFile) importFile.addEventListener('change', e => {
  const file = e.target.files[0];
  if(!file) return;
  const reader = new FileReader();
  reader.onload = evt => {
    try{
      const imported = JSON.parse(evt.target.result);
          if(!imported.groups || !imported.words){
        showToast('The file is not in correct format');
        e.target.value = '';
        return;
      }
      startMerge(imported);
    }catch(err){
      showToast('There occured a problem reading this file');
    }
    e.target.value = '';
  };
  reader.readAsText(file);
});

function startMerge(imported){
  pendingImport = createImportPlan(imported, data);

  if(pendingImport.conflicts.length === 0){
    applyImport('keep_new'); // no conflicts, nothing to choose
  } else {
    renderMergeModal();
    document.getElementById('mergeModalBackdrop').classList.add('show');
  }
}

function renderMergeModal(){
  const list = document.getElementById('mergeList');
  list.innerHTML = '';
  pendingImport.conflicts.forEach((c, idx) => {
    const item = document.createElement('div');
    item.className = 'merge-item';
    const groupName = (data.groups.find(g => g.id === c.groupId) ||
      pendingImport.groupsToAdd.find(g => g.id === c.groupId) || {}).name || '';
    item.innerHTML =
      '<p class="mi-word">' + escapeHtml(c.imported.text) + ' <span style="font-size:12px; color:var(--ink-soft); font-family:\'Inter\',sans-serif;">(' + escapeHtml(groupName) + ')</span></p>' +
      '<div class="merge-options">' +
        '<label><input type="radio" name="merge_' + idx + '" value="keep_existing" checked> keep present — <span class="mi-meaning">' + escapeHtml(c.existing.meaning || 'no meaning') + '</span></label>' +
        '<label><input type="radio" name="merge_' + idx + '" value="keep_new"> override with new — <span class="mi-meaning">' + escapeHtml(c.imported.meaning || 'no meaning') + '</span></label>' +
        '<label><input type="radio" name="merge_' + idx + '" value="keep_both"> keep both </label>' +
      '</div>';
    list.appendChild(item);
  });
}

document.getElementById('cancelMergeBtn').onclick = () => {
  document.getElementById('mergeModalBackdrop').classList.remove('show');
  pendingImport = null;
  showToast('Import canceled');
};
document.getElementById('mergeModalBackdrop').addEventListener('click', e => {
  if(e.target.id === 'mergeModalBackdrop'){
    e.currentTarget.classList.remove('show');
    pendingImport = null;
  }
});
document.getElementById('confirmMergeBtn').onclick = () => {
  if(!pendingImport) return;
  const choices = pendingImport.conflicts.map((c, idx) => {
    const sel = document.querySelector('input[name="merge_' + idx + '"]:checked');
    return sel ? sel.value : 'keep_existing';
  });
  applyImport(choices);
  document.getElementById('mergeModalBackdrop').classList.remove('show');
};

async function applyImport(conflictChoices){
  if(!pendingImport) return;
  const {groupsToAdd, wordsToAdd, conflicts} = pendingImport;
  if(currentUser){
    try{
        await importVocabulary(currentUser.uid, pendingImport, conflictChoices);
    }catch(err){ console.error(err); showToast('Import failed'); pendingImport = null; return; }
    pendingImport = null;
    showToast('Import successful — uploaded to cloud');
    // cloud listener will update UI
    return;
  }

  // offline/local import behavior
  data.groups.push(...groupsToAdd);
  data.words.push(...wordsToAdd);

  conflicts.forEach((c, idx) => {
    const choice = Array.isArray(conflictChoices) ? conflictChoices[idx] : conflictChoices;
    if(choice === 'keep_new'){
      c.existing.text = c.imported.text;
      c.existing.meaning = c.imported.meaning || '';
      c.existing.example = c.imported.example || '';
    } else if(choice === 'keep_both'){
      data.words.push({
        id: createId(),
        text: c.imported.text,
        meaning: c.imported.meaning || '',
        example: c.imported.example || '',
        groupId: c.groupId,
        revealed: false
      });
    }
    // keep_existing -> do nothing
  });

  const addedCount = wordsToAdd.length;
  const conflictCount = conflicts.length;
  pendingImport = null;
  render();
  showToast('import successful — ' + addedCount + ' new words added' + (conflictCount ? ', ' + conflictCount + ' collisions solved' : ''));
}

/* Close group menu on outside click */
document.addEventListener('click', () => {
  if(openMenuGroupId !== null){
    openMenuGroupId = null;
    renderGroups();
  }
  const menu = document.getElementById('dataMenu');
  if(menu) menu.classList.remove('show');
  const toggle = document.getElementById('dataMenuBtn');
  if(toggle) toggle.setAttribute('aria-expanded', 'false');
});

/* ---- Word delete confirmation handlers (inserted at end) ---- */
function openDeleteWordModal(wordId){
  if(!requireAuth()) return;
  wordPendingDelete = wordId;
  const w = data.words.find(x => x.id === wordId);
  const msgEl = document.getElementById('deleteWordMsg');
  if(msgEl) msgEl.textContent = 'Delete "' + (w ? w.text : '') + '"? This action cannot be undone.';
  const bd = document.getElementById('deleteWordBackdrop');
  if(bd) bd.classList.add('show');
}
document.getElementById('cancelDeleteWordBtn').onclick = () => {
  const bd = document.getElementById('deleteWordBackdrop');
  if(bd) bd.classList.remove('show');
  wordPendingDelete = null;
};
document.getElementById('deleteWordBackdrop').addEventListener('click', e => {
  if(e.target.id === 'deleteWordBackdrop'){
    e.currentTarget.classList.remove('show');
    wordPendingDelete = null;
  }
});
document.getElementById('confirmDeleteWordBtn').onclick = () => {
  if(!requireAuth()) return;
  if(!wordPendingDelete) return;
  const wid = wordPendingDelete;
  if(currentUser){
    deleteWord(currentUser.uid, wid).then(()=>{
      const bd = document.getElementById('deleteWordBackdrop');
      if(bd) bd.classList.remove('show');
      wordPendingDelete = null;
      showToast('Word deleted');
    }).catch(err => { console.error(err); showToast('Delete failed'); });
  } else {
    data.words = data.words.filter(w => w.id !== wordPendingDelete);
    const bd = document.getElementById('deleteWordBackdrop');
    if(bd) bd.classList.remove('show');
    wordPendingDelete = null;
    showToast('Word deleted');
    render();
  }
};

/* ---- Mark all read/unread modal handlers ---- */
document.getElementById('markAllBtn').onclick = () => {
  if(!requireAuth()) return;
  document.getElementById('markAllBackdrop').classList.add('show');
};
// enter on mark-all radios should move focus to confirm
document.querySelectorAll('input[name="mark_all_choice"]').forEach(el => {
  el.addEventListener('keydown', e => {
    if(e.key === 'Enter'){
      e.preventDefault();
      document.getElementById('confirmMarkAllBtn').focus();
    }
  });
});
document.getElementById('cancelMarkAllBtn').onclick = () => {
  document.getElementById('markAllBackdrop').classList.remove('show');
};
document.getElementById('markAllBackdrop').addEventListener('click', e => {
  if(e.target.id === 'markAllBackdrop') e.currentTarget.classList.remove('show');
});
document.getElementById('confirmMarkAllBtn').onclick = () => {
  const sel = document.querySelector('input[name="mark_all_choice"]:checked');
  if(!sel) return;
  const choice = sel.value; // 'read' or 'unread'
  const want = (choice === 'read');
  if(currentUser){
    data.words.filter(w => w.groupId === data.activeGroup).forEach(w => {
      updateWord(currentUser.uid, w.id, getReadChanges(w, want)).catch(err => console.error(err));
    });
    document.getElementById('markAllBackdrop').classList.remove('show');
    showToast(want ? 'All marked as read' : 'All marked as unread');
  } else {
    data.words.filter(w => w.groupId === data.activeGroup).forEach(w => {
      Object.assign(w, getReadChanges(w, want));
    });
    document.getElementById('markAllBackdrop').classList.remove('show');
    render();
    showToast(want ? 'All marked as read' : 'All marked as unread');
  }
};

// removed upload-local UI and handlers (offline upload flow)

render();
