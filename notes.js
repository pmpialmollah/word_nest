import {
  subscribeToNotes,
  addNote as addNoteToRepository,
  getAccountData,
  importNotes,
  reorderNotes,
  updateNote,
  deleteNote as deleteNoteFromRepository,
  addNoteGroup,
  renameNoteGroup,
  removeNoteGroup,
  setActiveNoteGroup
} from './src/repositories/vocabularyRepository.js';
import { initFirebase } from './src/firebase/config.js';
import { onAuthStateChanged, signUpWithEmail, signInWithEmail, signOutUser } from './src/firebase/auth.js';
import { finishDataLoading, showAuthenticatedShell, showUnauthorized } from './src/app/app.js';
import { createNoteImportPlan } from './src/features/notes/mergePlan.js';
import { createId, sortByPosition } from './src/features/vocabulary/model.js';

const STORAGE_KEY = 'wordnest_data_v1';
const NOTE_COLORS = ['yellow', 'pink', 'blue', 'green'];
const DEFAULT_NOTE_GROUP = {id:'notes_default', name:'General'};
let currentUser = null;
let currentListenerUid = null;
let stopNotesSubscription = null;
let activeFilter = 'all';
let activeNoteGroupId = DEFAULT_NOTE_GROUP.id;
let noteGroupsPersisted = false;
let noteSearchQuery = '';
let rearrangeNotes = false;
let noteGroupMenuOpenId = null;
let noteGroupModalMode = 'create';
let pendingNoteGroupDeleteId = null;
let selectedColor = 'yellow';
let editColor = 'yellow';
let editingNoteId = null;
let deletingNoteId = null;
let savedEditor = null;
let savedEditorRange = null;
let pendingConfirmation = null;
let pendingNoteImport = null;
let data = loadData();

initFirebase();

function loadData(){
  return { groups:[{id:'default', name:'general'}], activeGroup:'default', words:[], notes:[], noteGroups:[{...DEFAULT_NOTE_GROUP}] };
}
function saveData(){
  // All user data is persisted in Firebase only.
}
function requireAuth(){
  if(currentUser) return true;
  showAuthModal('login');
  return false;
}
function noteId(){
  return 'n_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2,8);
}
function sanitizeRichText(value){
  const template = document.createElement('template');
  template.innerHTML = value || '';
  const allowed = new Set(['B','STRONG','I','EM','U','BR','P','DIV','UL','OL','LI']);
  template.content.querySelectorAll('*').forEach(element => {
    if(!allowed.has(element.tagName)){
      element.replaceWith(...element.childNodes);
      return;
    }
    [...element.attributes].forEach(attribute => element.removeAttribute(attribute.name));
  });
  return template.innerHTML.trim();
}
function editorText(editor){ return editor.innerText.replace(/\u00a0/g, ' ').trim(); }
function editorHtml(editor){ return sanitizeRichText(editor.innerHTML); }
function setEditorValue(editor, html, text){ editor.innerHTML = html ? sanitizeRichText(html) : (text || '').replace(/\n/g, '<br>'); }
function noteMarkup(note){
  if(note.richText) return sanitizeRichText(note.richText);
  const escaped = document.createElement('div');
  escaped.textContent = note.text || '';
  return escaped.innerHTML.replace(/\n/g, '<br>');
}
function showToast(message){
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('show'), 2200);
}
function normalizeNotes(snapshot){
  const notes = [];
  const cloudNotes = snapshot && snapshot.notes ? snapshot.notes : {};
  Object.keys(cloudNotes).forEach(key => {
    if(cloudNotes[key]) notes.push(Object.assign({}, cloudNotes[key], {
      id:cloudNotes[key].id || key,
      groupId:cloudNotes[key].groupId || DEFAULT_NOTE_GROUP.id
    }));
  });
  return notes;
}
function normalizeNoteGroups(snapshot){
  const groups = Object.keys(snapshot && snapshot.noteGroups || {})
    .map(key => snapshot.noteGroups[key] ? {id:snapshot.noteGroups[key].id || key, name:snapshot.noteGroups[key].name || 'Untitled'} : null)
    .filter(Boolean);
  return groups.length ? groups : [{...DEFAULT_NOTE_GROUP}];
}
function noteGroupList(){ return data.noteGroups?.length ? data.noteGroups : [{...DEFAULT_NOTE_GROUP}]; }
async function startUserSync(uid){
  if(currentListenerUid === uid) return;
  if(stopNotesSubscription) stopNotesSubscription();
  currentListenerUid = uid;
  stopNotesSubscription = subscribeToNotes(uid, snapshot => {
    data.notes = normalizeNotes(snapshot);
    data.noteGroups = normalizeNoteGroups(snapshot);
    noteGroupsPersisted = Object.keys(snapshot && snapshot.noteGroups || {}).length > 0;
    activeNoteGroupId = data.noteGroups.some(group => group.id === snapshot?.activeNoteGroup)
      ? snapshot.activeNoteGroup
      : data.noteGroups[0].id;
    saveData();
    finishDataLoading();
    renderNoteGroups();
    renderNotes();
  });
}
function stopUserSync(){
  if(stopNotesSubscription) stopNotesSubscription();
  stopNotesSubscription = null;
  currentListenerUid = null;
}
function persistLocal(){ saveData(); renderNoteGroups(); renderNotes(); }
function openConfirmation(message, action){
  pendingConfirmation = action;
  document.getElementById('confirmActionMsg').textContent = message;
  document.getElementById('confirmActionBackdrop').classList.add('show');
}
function closeConfirmation(){
  document.getElementById('confirmActionBackdrop').classList.remove('show');
  pendingConfirmation = null;
}
function searchableNoteText(note){
  const content = document.createElement('div');
  content.innerHTML = noteMarkup(note);
  return ((note.title || '') + ' ' + content.textContent).toLocaleLowerCase();
}
function renderNoteSkeletons(grid){
  const columnCount = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length);
  const skeletonCount = columnCount * 2;
  if(grid.childElementCount === skeletonCount && grid.querySelectorAll('.note-loading-card').length === skeletonCount) return;
  grid.replaceChildren();
  for(let index = 0; index < skeletonCount; index++){
    const card = document.createElement('div');
    card.className = 'note-loading-card';
    card.setAttribute('aria-hidden', 'true');
    for(const lineClass of ['title', '', '', 'short']){
      const line = document.createElement('span');
      line.className = `note-loading-line${lineClass ? ` ${lineClass}` : ''}`;
      card.appendChild(line);
    }
    grid.appendChild(card);
  }
}
function renderNoteGroups(){
  const row = document.getElementById('noteGroupsRow');
  row.replaceChildren();
  const groups = noteGroupList();
  for(const group of groups){
    const wrap = document.createElement('div');
    wrap.className = 'group-chip-wrap';

    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'group-chip' + (group.id === activeNoteGroupId ? ' active' : '');
    chip.setAttribute('aria-pressed', String(group.id === activeNoteGroupId));
    const label = document.createElement('span');
    label.textContent = group.name;
    const count = document.createElement('span');
    count.className = 'count';
    count.textContent = (data.notes || []).filter(note => (note.groupId || DEFAULT_NOTE_GROUP.id) === group.id).length;
    chip.append(label, count);
    if(groups.length > 1){
      const menuToggle = document.createElement('span');
      menuToggle.className = 'group-menu-btn';
      menuToggle.dataset.menu = group.id;
      menuToggle.setAttribute('role', 'button');
      menuToggle.setAttribute('tabindex', '0');
      menuToggle.setAttribute('aria-label', `Options for ${group.name}`);
      menuToggle.textContent = '\u22ee';
      chip.appendChild(menuToggle);
    }
    chip.addEventListener('click', event => {
      event.stopPropagation();
      if(event.target.closest('.group-menu-btn')){
        noteGroupMenuOpenId = noteGroupMenuOpenId === group.id ? null : group.id;
        renderNoteGroups();
        return;
      }
      if(!requireAuth()) return;
      activeNoteGroupId = group.id;
      noteGroupMenuOpenId = null;
      noteSearchQuery = '';
      noteSearchInput.value = '';
      setActiveNoteGroup(currentUser.uid, group.id).catch(error => {
        console.error(error);
        showToast('Could not save active note group');
      });
      renderNoteGroups();
      renderNotes();
    });
    menuToggleKeyboard(chip, group);
    wrap.appendChild(chip);

    if(noteGroupMenuOpenId === group.id){
      const menu = document.createElement('div');
      menu.className = 'group-menu show';
      const renameButton = document.createElement('button');
      renameButton.type = 'button';
      renameButton.textContent = 'Change name';
      renameButton.addEventListener('click', () => {
        noteGroupMenuOpenId = null;
        openNoteGroupModal('rename', group.id);
      });
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'danger-item';
      deleteButton.textContent = 'Delete group';
      deleteButton.addEventListener('click', () => {
        noteGroupMenuOpenId = null;
        openDeleteNoteGroupModal(group.id);
      });
      menu.append(renameButton, deleteButton);
      wrap.appendChild(menu);
    }
    row.appendChild(wrap);
  }
  const addButton = document.createElement('button');
  addButton.type = 'button';
  addButton.className = 'group-chip-new';
  addButton.textContent = '+ New group';
  addButton.addEventListener('click', () => openNoteGroupModal('create'));
  row.appendChild(addButton);
}
function menuToggleKeyboard(chip, group){
  const toggle = chip.querySelector('.group-menu-btn');
  if(!toggle) return;
  toggle.addEventListener('keydown', event => {
    if(event.key === 'Enter' || event.key === ' '){
      event.preventDefault();
      noteGroupMenuOpenId = noteGroupMenuOpenId === group.id ? null : group.id;
      renderNoteGroups();
    }
  });
}
function visibleNotes(){
  const notes = sortByPosition((data.notes || []).filter(note => (note.groupId || DEFAULT_NOTE_GROUP.id) === activeNoteGroupId));
  return notes.filter(note => {
    const matchesFilter = activeFilter === 'all' || (activeFilter === 'read' ? note.read : !note.read);
    return matchesFilter && (!noteSearchQuery || searchableNoteText(note).includes(noteSearchQuery));
  });
}
function renderNotes(){
  const grid = document.getElementById('notesGrid');
  if(document.documentElement.classList.contains('data-loading')){
    renderNoteSkeletons(grid);
    grid.setAttribute('aria-busy', 'true');
    return;
  }
  grid.setAttribute('aria-busy', 'false');
  const notes = visibleNotes();
  const allNotes = (data.notes || []).filter(note => (note.groupId || DEFAULT_NOTE_GROUP.id) === activeNoteGroupId);
  const unreadCount = allNotes.filter(note => !note.read).length;
  document.getElementById('noteCount').textContent = allNotes.length + (allNotes.length === 1 ? ' note' : ' notes');
  document.getElementById('allNotesCount').textContent = allNotes.length;
  document.getElementById('unreadNotesCount').textContent = unreadCount;
  document.getElementById('readNotesCount').textContent = allNotes.length - unreadCount;
  grid.innerHTML = '';
  if(!notes.length){
    const emptyTitle = noteSearchQuery ? 'No matching notes.' : activeFilter === 'unread' ? 'No unread notes.' : activeFilter === 'read' ? 'No read notes yet.' : 'No notes here yet.';
    const emptyMessage = noteSearchQuery ? 'Try another search.' : activeFilter === 'all' ? 'Use the + button to add a thought.' : 'Notes will appear here when they match this filter.';
    grid.innerHTML = '<div class="notes-empty"><strong>' + emptyTitle + '</strong><span>' + emptyMessage + '</span></div>';
    return;
  }
  notes.forEach((note, index) => {
    const card = document.createElement('article');
    card.className = 'sticky-note ' + (NOTE_COLORS.includes(note.color) ? note.color : 'yellow') + (note.read ? ' read' : '');
    card.dataset.noteId = note.id;
    card.draggable = rearrangeNotes && activeFilter === 'all' && !noteSearchQuery;
    card.title = card.draggable ? 'Drag to rearrange' : '';
    card.style.setProperty('--note-tilt', index % 3 === 1 ? '-1.1deg' : index % 3 === 2 ? '0.8deg' : '0deg');
    const pin = document.createElement('span'); pin.className = 'note-pin'; pin.setAttribute('aria-hidden', 'true');
    const title = document.createElement('h2'); title.textContent = note.title || 'Untitled note';
    const text = document.createElement('div'); text.className = 'note-body'; text.innerHTML = noteMarkup(note);
    const date = document.createElement('time');
    const createdAt = Number.isFinite(note.createdAt) ? note.createdAt : note.updatedAt;
    if(Number.isFinite(createdAt)){
      date.dateTime = new Date(createdAt).toISOString();
      date.textContent = 'Added ' + new Intl.DateTimeFormat(undefined, {dateStyle:'medium'}).format(createdAt);
    }
    date.className = 'note-created';
    const actions = document.createElement('div'); actions.className = 'note-actions';
    const readBtn = makeAction(note.read ? 'Mark unread' : 'Mark read', note.read ? 'Read' : 'Unread', () => toggleRead(note));
    const editBtn = makeAction('Edit note', 'Edit', () => openEditNote(note));
    const deleteBtn = makeAction('Delete note', 'Delete', () => openDeleteNote(note)); deleteBtn.classList.add('delete-note-btn');
    actions.append(readBtn, editBtn, deleteBtn);
    card.append(pin, title, text, date, actions);
    grid.appendChild(card);
  });
}
function makeAction(label, text, handler){
  const button = document.createElement('button'); button.type = 'button'; button.title = label; button.textContent = text; button.onclick = handler; return button;
}
function selectColor(color, edit = false){
  if(!NOTE_COLORS.includes(color)) return;
  if(edit) editColor = color; else selectedColor = color;
  document.querySelectorAll(edit ? '[data-edit-color]' : '[data-color]').forEach(button => {
    button.classList.toggle('selected', (edit ? button.dataset.editColor : button.dataset.color) === color);
  });
}
function addNote(){
  if(!requireAuth()) return;
  const title = document.getElementById('noteTitleInput').value.trim();
  const editor = document.getElementById('noteTextInput');
  const text = editorText(editor);
  if(!text){ document.getElementById('noteTextInput').focus(); return; }
  const note = {id:noteId(), title, text, richText:editorHtml(editor), color:selectedColor, read:false, groupId:activeNoteGroupId, createdAt:Date.now(), updatedAt:Date.now()};
  const notes = visibleNotes();
  if(notes.length && notes.every(item => Number.isFinite(item.position))){
    note.position = Math.min(...notes.map(item => item.position)) - 1;
  }
  data.notes = [note, ...(data.notes || [])];
  if(currentUser){
    const activeGroup = noteGroupList().find(group => group.id === activeNoteGroupId) || DEFAULT_NOTE_GROUP;
    (noteGroupsPersisted ? Promise.resolve() : addNoteGroup(currentUser.uid, {...DEFAULT_NOTE_GROUP}))
      .then(() => addNoteGroup(currentUser.uid, activeGroup))
      .then(() => addNoteToRepository(currentUser.uid, note))
      .then(() => { noteGroupsPersisted = true; showToast('Note added'); })
      .catch(error => { console.error(error); showToast('Save failed'); });
  }else{
    persistLocal();
    showToast('Note added');
  }
  document.getElementById('noteTitleInput').value = '';
  editor.innerHTML = '';
  renderNoteGroups();
  closeAddNoteDialog();
}
function openAddNoteDialog(){
  if(!requireAuth()) return;
  const backdrop = document.getElementById('addNoteBackdrop');
  backdrop.inert = false;
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
  document.getElementById('noteTitleInput').focus();
}
function closeAddNoteDialog(){
  const backdrop = document.getElementById('addNoteBackdrop');
  backdrop.classList.remove('show');
  backdrop.setAttribute('aria-hidden', 'true');
  backdrop.inert = true;
  document.getElementById('openAddNoteBtn').focus();
}
function openNoteGroupModal(mode, groupId){
  if(!requireAuth()) return;
  noteGroupModalMode = mode;
  const input = document.getElementById('noteGroupNameInput');
  const title = document.getElementById('noteGroupModalTitle');
  const saveButton = document.getElementById('saveNoteGroupBtn');
  if(mode === 'rename'){
    const group = noteGroupList().find(item => item.id === groupId);
    if(!group) return;
    title.textContent = 'Rename note group';
    saveButton.textContent = 'Save';
    input.value = group.name;
    input.dataset.editingId = group.id;
  }else{
    title.textContent = 'New note group';
    saveButton.textContent = 'Create';
    input.value = '';
    delete input.dataset.editingId;
  }
  document.getElementById('noteGroupModalBackdrop').classList.add('show');
  input.focus();
}
function closeNoteGroupModal(){
  document.getElementById('noteGroupModalBackdrop').classList.remove('show');
}
async function saveNoteGroup(){
  if(!requireAuth()) return;
  const input = document.getElementById('noteGroupNameInput');
  const name = input.value.trim();
  if(!name){
    input.style.borderColor = 'var(--danger)';
    input.focus();
    return;
  }
  input.style.borderColor = '';
  if(noteGroupModalMode === 'rename'){
    const groupId = input.dataset.editingId;
    if(!groupId) return;
    if(noteGroupList().some(group => group.id !== groupId && group.name.toLocaleLowerCase() === name.toLocaleLowerCase())){
      showToast('A note group with that name already exists');
      return;
    }
    try{
      await renameNoteGroup(currentUser.uid, groupId, name);
      const group = noteGroupList().find(item => item.id === groupId);
      if(group) group.name = name;
      showToast('Group renamed');
    }catch(error){
      console.error(error);
      showToast('Could not rename note group');
    }
  }else{
    if(noteGroupList().some(group => group.name.toLocaleLowerCase() === name.toLocaleLowerCase())){
      showToast('A note group with that name already exists');
      return;
    }
    const group = {id:createId('ng'), name};
    try{
      if(!noteGroupsPersisted) await addNoteGroup(currentUser.uid, {...DEFAULT_NOTE_GROUP});
      await addNoteGroup(currentUser.uid, group);
      await setActiveNoteGroup(currentUser.uid, group.id);
      noteGroupsPersisted = true;
      if(!data.noteGroups?.length) data.noteGroups = [{...DEFAULT_NOTE_GROUP}];
      if(!data.noteGroups.some(item => item.id === group.id)) data.noteGroups.push(group);
      activeNoteGroupId = group.id;
      noteSearchQuery = '';
      noteSearchInput.value = '';
      showToast('Note group created');
    }catch(error){
      console.error(error);
      showToast('Could not create note group');
    }
  }
  closeNoteGroupModal();
  renderNoteGroups();
  renderNotes();
}
function openDeleteNoteGroupModal(groupId){
  if(!requireAuth()) return;
  const groups = noteGroupList();
  if(groups.length < 2) return;
  const group = groups.find(item => item.id === groupId);
  if(!group) return;
  pendingNoteGroupDeleteId = groupId;
  const fallback = groups.find(item => item.id !== groupId);
  const count = (data.notes || []).filter(note => (note.groupId || DEFAULT_NOTE_GROUP.id) === groupId).length;
  document.getElementById('deleteNoteGroupMessage').textContent =
    `Delete "${group.name}"? ${count} note${count === 1 ? '' : 's'} will be moved to "${fallback.name}".`;
  document.getElementById('deleteNoteGroupBackdrop').classList.add('show');
}
function closeDeleteNoteGroupModal(){
  document.getElementById('deleteNoteGroupBackdrop').classList.remove('show');
  pendingNoteGroupDeleteId = null;
}
async function deleteNoteGroup(){
  if(!requireAuth() || !pendingNoteGroupDeleteId) return;
  const groupId = pendingNoteGroupDeleteId;
  const groups = noteGroupList();
  const fallback = groups.find(group => group.id !== groupId);
  if(!fallback) return;
  const affectedNotes = (data.notes || []).filter(note => (note.groupId || DEFAULT_NOTE_GROUP.id) === groupId);
  try{
    await removeNoteGroup(currentUser.uid, groupId, fallback.id, affectedNotes);
    data.noteGroups = groups.filter(group => group.id !== groupId);
    affectedNotes.forEach(note => { note.groupId = fallback.id; });
    if(activeNoteGroupId === groupId){
      activeNoteGroupId = fallback.id;
      await setActiveNoteGroup(currentUser.uid, fallback.id);
    }
    showToast('Note group deleted; notes moved');
    closeDeleteNoteGroupModal();
    renderNoteGroups();
    renderNotes();
  }catch(error){
    console.error(error);
    showToast('Could not delete note group');
  }
}
function toggleRead(note){
  if(!requireAuth()) return;
  openConfirmation(note.read ? 'Mark this note as unread?' : 'Mark this note as read?', () => {
    const update = {read:!note.read, updatedAt:Date.now()};
    if(currentUser) updateNote(currentUser.uid, note.id, update).catch(error => {console.error(error); showToast('Update failed');});
    else { Object.assign(note, update); persistLocal(); }
  });
}
function openEditNote(note){
  if(!requireAuth()) return;
  editingNoteId = note.id; editColor = note.color || 'yellow';
  document.getElementById('editNoteTitleInput').value = note.title || '';
  setEditorValue(document.getElementById('editNoteTextInput'), note.richText, note.text);
  selectColor(editColor, true);
  document.getElementById('editNoteBackdrop').classList.add('show');
  document.getElementById('editNoteTextInput').focus();
}
function closeEditNote(){ document.getElementById('editNoteBackdrop').classList.remove('show'); editingNoteId = null; }
function saveEditNote(){
  if(!requireAuth()) return;
  const editor = document.getElementById('editNoteTextInput');
  const text = editorText(editor);
  if(!text) return;
  const note = data.notes.find(item => item.id === editingNoteId);
  if(!note) return;
  const update = {title:document.getElementById('editNoteTitleInput').value.trim(), text, richText:editorHtml(editor), color:editColor, updatedAt:Date.now()};
  openConfirmation('Save these changes to the note?', () => {
    if(currentUser) updateNote(currentUser.uid, note.id, update).then(() => showToast('Note updated')).catch(error => {console.error(error); showToast('Update failed');});
    else { Object.assign(note, update); persistLocal(); showToast('Note updated'); }
    closeEditNote();
  });
}
function openDeleteNote(note){ if(!requireAuth()) return; deletingNoteId = note.id; document.getElementById('deleteNoteMsg').textContent = 'Delete "' + (note.title || 'Untitled note') + '"? This cannot be undone.'; document.getElementById('deleteNoteBackdrop').classList.add('show'); }
function closeDeleteNote(){ document.getElementById('deleteNoteBackdrop').classList.remove('show'); deletingNoteId = null; }
function deleteNote(){
  if(!requireAuth()) return;
  const id = deletingNoteId; if(!id) return;
  if(currentUser) deleteNoteFromRepository(currentUser.uid, id).then(() => {closeDeleteNote(); showToast('Note deleted');}).catch(error => {console.error(error); showToast('Delete failed');});
  else { data.notes = data.notes.filter(note => note.id !== id); closeDeleteNote(); persistLocal(); showToast('Note deleted'); }
}

document.getElementById('openAddNoteBtn').addEventListener('click', openAddNoteDialog);
document.getElementById('closeAddNoteBtn').addEventListener('click', event => {
  event.preventDefault();
  event.stopPropagation();
  closeAddNoteDialog();
}, true);
document.addEventListener('keydown', event => {
  if(event.key === 'Escape' && document.getElementById('addNoteBackdrop').classList.contains('show')){
    closeAddNoteDialog();
  }
});
document.getElementById('addNoteBtn').onclick = addNote;
document.getElementById('noteTextInput').addEventListener('keydown', event => { if(event.key === 'Enter' && (event.ctrlKey || event.metaKey)) addNote(); });
const notesGrid = document.getElementById('notesGrid');
window.addEventListener('resize', () => {
  if(document.documentElement.classList.contains('data-loading')) renderNoteSkeletons(notesGrid);
});
let draggedNoteId = null;
const rearrangeNotesBtn = document.getElementById('rearrangeNotesBtn');
rearrangeNotesBtn.addEventListener('click', () => {
  rearrangeNotes = !rearrangeNotes;
  rearrangeNotesBtn.setAttribute('aria-label', rearrangeNotes ? 'Stop rearranging notes' : 'Rearrange notes');
  rearrangeNotesBtn.title = rearrangeNotes ? 'Stop rearranging notes' : 'Rearrange notes';
  rearrangeNotesBtn.setAttribute('aria-pressed', String(rearrangeNotes));
  renderNotes();
  if(rearrangeNotes && (activeFilter !== 'all' || noteSearchQuery)) showToast('Clear search and switch to All notes to rearrange');
});
notesGrid.addEventListener('dragstart', event => {
  const card = event.target.closest('.sticky-note[draggable="true"]');
  if(!card || !rearrangeNotes || activeFilter !== 'all' || noteSearchQuery || !currentUser) return;
  draggedNoteId = card.dataset.noteId;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggedNoteId);
  card.classList.add('dragging');
});
notesGrid.addEventListener('dragover', event => {
  const card = event.target.closest('.sticky-note[draggable="true"]');
  if(!card || !draggedNoteId) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
});
notesGrid.addEventListener('drop', async event => {
  const card = event.target.closest('.sticky-note[draggable="true"]');
  if(!card || !rearrangeNotes || !draggedNoteId || activeFilter !== 'all' || noteSearchQuery || !currentUser) return;
  event.preventDefault();
  const notes = sortByPosition((data.notes || []).filter(note => (note.groupId || DEFAULT_NOTE_GROUP.id) === activeNoteGroupId));
  const draggedIndex = notes.findIndex(note => note.id === draggedNoteId);
  const targetIndex = notes.findIndex(note => note.id === card.dataset.noteId);
  if(draggedIndex < 0 || targetIndex < 0 || draggedIndex === targetIndex) return;
  [notes[draggedIndex], notes[targetIndex]] = [notes[targetIndex], notes[draggedIndex]];
  try{
    await reorderNotes(currentUser.uid, notes.map(note => note.id));
    notes.forEach((note, position) => { note.position = position; });
    renderNotes();
  }catch(error){
    console.error(error);
    showToast('Could not save note order');
  }
});
notesGrid.addEventListener('dragend', () => {
  draggedNoteId = null;
  notesGrid.querySelectorAll('.dragging').forEach(card => card.classList.remove('dragging'));
});
function editorForNode(node){
  const element = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
  return element && element.closest('.rich-editor');
}
document.addEventListener('selectionchange', () => {
  const selection = window.getSelection();
  const editor = editorForNode(selection && selection.anchorNode);
  if(editor && selection.rangeCount){
    savedEditor = editor;
    savedEditorRange = selection.getRangeAt(0).cloneRange();
  }
});
function restoreEditorSelection(){
  if(!savedEditor || !savedEditorRange) return false;
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(savedEditorRange);
  savedEditor.focus();
  return true;
}
async function copySelectedText(){
  if(!restoreEditorSelection()) return;
  const text = window.getSelection().toString();
  if(!text){ showToast('Select text to copy'); return; }
  try{
    if(!navigator.clipboard) throw new Error('Clipboard API unavailable');
    await navigator.clipboard.writeText(text);
    showToast('Text copied successfully');
  }catch(error){
    const copied = document.execCommand('copy');
    showToast(copied ? 'Text copied successfully' : 'Copy failed');
  }
}
async function pasteText(){
  if(!restoreEditorSelection()) return;
  try{
    if(navigator.clipboard){
      const text = await navigator.clipboard.readText();
      if(text) document.execCommand('insertText', false, text);
      return;
    }
    if(!document.execCommand('paste')) showToast('Paste permission is blocked by the browser');
  }catch(error){
    const pasted = document.execCommand('paste');
    if(!pasted) showToast('Paste permission is blocked by the browser');
  }
}
function updateFormatButtons(){
  const selection = window.getSelection();
  const editor = editorForNode(selection && selection.anchorNode);
  document.querySelectorAll('[data-format]').forEach(button => {
    const command = button.dataset.format;
    const active = Boolean(editor && selection && selection.rangeCount && document.queryCommandState(command));
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}
document.addEventListener('selectionchange', updateFormatButtons);
document.querySelectorAll('[data-format]').forEach(button => button.addEventListener('mousedown', event => event.preventDefault()));
document.querySelectorAll('[data-format]').forEach(button => button.addEventListener('click', () => {
  document.execCommand(button.dataset.format, false, null);
  updateFormatButtons();
}));
document.querySelectorAll('.rich-editor').forEach(editor => editor.addEventListener('keydown', event => {
  if(!event.ctrlKey && !event.metaKey) return;
  const key = event.key.toLowerCase();
  if(!['b','i','u'].includes(key)) return;
  event.preventDefault();
  document.execCommand(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline', false, null);
  updateFormatButtons();
}));
document.querySelectorAll('[data-editor-action]').forEach(button => {
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', () => button.dataset.editorAction === 'copy' ? copySelectedText() : pasteText());
});
document.querySelectorAll('.rich-editor').forEach(editor => editor.addEventListener('contextmenu', event => event.preventDefault()));
document.querySelectorAll('[data-color]').forEach(button => button.onclick = () => selectColor(button.dataset.color));
document.querySelectorAll('[data-edit-color]').forEach(button => button.onclick = () => selectColor(button.dataset.editColor, true));
document.querySelectorAll('.filter-btn[data-filter]').forEach(button => button.addEventListener('click', () => {
  activeFilter = button.dataset.filter;
  document.querySelectorAll('.filter-btn[data-filter]').forEach(item => {
    item.classList.toggle('active', item === button);
    item.setAttribute('aria-pressed', String(item === button));
  });
  renderNotes();
  if(rearrangeNotes && activeFilter !== 'all') showToast('Switch to All notes to rearrange');
}));
const noteSearchControl = document.getElementById('noteSearchControl');
const noteSearchInput = document.getElementById('noteSearchInput');
const noteSearchToggleBtn = document.getElementById('noteSearchToggleBtn');
function closeNoteSearch(){
  noteSearchControl.classList.remove('open');
  noteSearchToggleBtn.setAttribute('aria-expanded', 'false');
  noteSearchToggleBtn.setAttribute('aria-label', 'Open search');
  noteSearchInput.setAttribute('aria-hidden', 'true');
  noteSearchInput.tabIndex = -1;
  noteSearchInput.value = '';
  noteSearchQuery = '';
  renderNotes();
  noteSearchToggleBtn.focus();
}
noteSearchToggleBtn.addEventListener('click', () => {
  if(noteSearchControl.classList.contains('open')) return closeNoteSearch();
  if(rearrangeNotes){
    rearrangeNotes = false;
    rearrangeNotesBtn.setAttribute('aria-pressed', 'false');
    rearrangeNotesBtn.setAttribute('aria-label', 'Rearrange notes');
    rearrangeNotesBtn.title = 'Rearrange notes';
  }
  noteSearchControl.classList.add('open');
  noteSearchToggleBtn.setAttribute('aria-expanded', 'true');
  noteSearchToggleBtn.setAttribute('aria-label', 'Close search');
  noteSearchInput.setAttribute('aria-hidden', 'false');
  noteSearchInput.tabIndex = 0;
  requestAnimationFrame(() => noteSearchInput.focus());
  renderNotes();
});
document.getElementById('noteSearchCloseBtn').addEventListener('click', closeNoteSearch);
noteSearchInput.addEventListener('keydown', event => { if(event.key === 'Escape') closeNoteSearch(); });
noteSearchInput.addEventListener('input', event => {
  noteSearchQuery = event.target.value.trim().toLocaleLowerCase();
  renderNotes();
});
document.getElementById('markAllNotesBtn').addEventListener('click', () => {
  if(!requireAuth()) return;
  const notes = (data.notes || []).filter(note => (note.groupId || DEFAULT_NOTE_GROUP.id) === activeNoteGroupId);
  if(!notes.length){ showToast('There are no notes to update'); return; }
  const wantRead = notes.some(note => !note.read);
  openConfirmation(wantRead ? 'Mark all notes as read?' : 'Mark all notes as unread?', async () => {
    try{
      const updatedAt = Date.now();
      if(currentUser) await Promise.all(notes.map(note => updateNote(currentUser.uid, note.id, {read:wantRead, updatedAt})));
      notes.forEach(note => { note.read = wantRead; note.updatedAt = updatedAt; });
      renderNotes();
      showToast(wantRead ? 'All notes marked as read' : 'All notes marked as unread');
    }catch(error){
      console.error(error);
      showToast('Could not update all notes');
    }
  });
});
document.getElementById('cancelEditNoteBtn').onclick = closeEditNote;
document.getElementById('saveEditNoteBtn').onclick = saveEditNote;
document.getElementById('cancelNoteGroupBtn').onclick = closeNoteGroupModal;
document.getElementById('saveNoteGroupBtn').onclick = saveNoteGroup;
document.getElementById('noteGroupNameInput').addEventListener('keydown', event => {
  if(event.key === 'Enter'){
    event.preventDefault();
    saveNoteGroup();
  }
});
document.getElementById('noteGroupModalBackdrop').addEventListener('click', event => {
  if(event.target.id === 'noteGroupModalBackdrop') closeNoteGroupModal();
});
document.getElementById('cancelDeleteNoteGroupBtn').onclick = closeDeleteNoteGroupModal;
document.getElementById('confirmDeleteNoteGroupBtn').onclick = deleteNoteGroup;
document.getElementById('deleteNoteGroupBackdrop').addEventListener('click', event => {
  if(event.target.id === 'deleteNoteGroupBackdrop') closeDeleteNoteGroupModal();
});
document.getElementById('cancelDeleteNoteBtn').onclick = closeDeleteNote;
document.getElementById('confirmDeleteNoteBtn').onclick = deleteNote;
document.getElementById('cancelConfirmActionBtn').onclick = closeConfirmation;
document.getElementById('confirmActionBtn').onclick = () => { const action = pendingConfirmation; closeConfirmation(); if(action) action(); };
document.getElementById('editNoteBackdrop').onclick = event => { if(event.target.id === 'editNoteBackdrop') closeEditNote(); };
document.getElementById('deleteNoteBackdrop').onclick = event => { if(event.target.id === 'deleteNoteBackdrop') closeDeleteNote(); };
document.getElementById('confirmActionBackdrop').onclick = event => { if(event.target.id === 'confirmActionBackdrop') closeConfirmation(); };
const dataMenuBtn = document.getElementById('dataMenuBtn');
if(dataMenuBtn) dataMenuBtn.onclick = event => {
  event.stopPropagation();
  const menu = document.getElementById('dataMenu');
  const isOpen = menu.classList.toggle('show');
  document.getElementById('dataMenuBtn').setAttribute('aria-expanded', String(isOpen));
};
const exportBtn = document.getElementById('exportBtn');
if(exportBtn) exportBtn.onclick = () => {
  if(!requireAuth()) return;
  const blob = new Blob([JSON.stringify(data, null, 2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'word-nest-backup-' + new Date().toISOString().slice(0,10) + '.json';
  link.click();
  URL.revokeObjectURL(url);
  showToast('Backup is downloaded');
};
const importBtn = document.getElementById('importBtn');
if(importBtn) importBtn.onclick = () => { if(requireAuth()) document.getElementById('importFile').click(); };
const importFile = document.getElementById('importFile');
if(importFile) importFile.onchange = event => {
  const file = event.target.files[0];
  if(!file) return;
  const reader = new FileReader();
  reader.onload = async loadEvent => {
    try{
      const imported = JSON.parse(loadEvent.target.result);
      if(!imported.groups || !imported.words){ showToast('The file is not in correct format'); return; }
      const account = await getAccountData(currentUser.uid) || {};
      const localGroups = normalizeNoteGroups(account);
      const importedGroups = Array.isArray(imported.noteGroups) ? imported.noteGroups : Object.values(imported.noteGroups || {});
      const groupIdMap = new Map();
      noteGroupsPersisted = Object.keys(account.noteGroups || {}).length > 0;
      if(!noteGroupsPersisted) await addNoteGroup(currentUser.uid, {...DEFAULT_NOTE_GROUP});
      for(const importedGroup of importedGroups){
        if(!importedGroup || !importedGroup.id || !importedGroup.name) continue;
        let destination = localGroups.find(group => group.name.toLocaleLowerCase() === importedGroup.name.trim().toLocaleLowerCase());
        if(!destination){
          destination = {id:createId('ng'), name:importedGroup.name.trim()};
          await addNoteGroup(currentUser.uid, destination);
          localGroups.push(destination);
        }
        groupIdMap.set(importedGroup.id, destination.id);
      }
      const importedNotes = (imported.notes || []).map(note => ({
        ...note,
        groupId:groupIdMap.get(note.groupId) || DEFAULT_NOTE_GROUP.id
      }));
      pendingNoteImport = createNoteImportPlan(importedNotes, normalizeNotes(account));
      data.noteGroups = localGroups;
      noteGroupsPersisted = true;
      renderNoteGroups();
      if(pendingNoteImport.conflicts.length) {
        renderNoteMergeModal();
        document.getElementById('notesMergeBackdrop').classList.add('show');
      } else applyNoteImport([]);
    }catch(error){ console.error(error); showToast('Import failed'); }
    event.target.value = '';
  };
  reader.readAsText(file);
};
function renderNoteMergeModal(){
  const list = document.getElementById('notesMergeList');
  list.innerHTML = '';
  pendingNoteImport.conflicts.forEach((conflict, index) => {
    const item = document.createElement('div');
    item.className = 'merge-item';
    item.innerHTML = '<p class="mi-word">' + escapeHtml(conflict.imported.title || 'Untitled note') + '</p>' +
      '<div class="merge-options">' +
      '<label><input type="radio" name="notes_merge_' + index + '" value="keep_existing" checked> keep existing</label>' +
      '<label><input type="radio" name="notes_merge_' + index + '" value="keep_new"> replace with imported</label>' +
      '<label><input type="radio" name="notes_merge_' + index + '" value="keep_both"> keep both</label>' +
      '</div>';
    list.appendChild(item);
  });
}
async function applyNoteImport(choices){
  if(!pendingNoteImport || !currentUser) return;
  try{
    await importNotes(currentUser.uid, pendingNoteImport, choices);
    pendingNoteImport = null;
    document.getElementById('notesMergeBackdrop').classList.remove('show');
    showToast('Notes imported without removing existing notes');
  }catch(error){ console.error(error); showToast('Import failed'); }
}
document.getElementById('cancelNotesMergeBtn').onclick = () => { pendingNoteImport = null; document.getElementById('notesMergeBackdrop').classList.remove('show'); };
document.getElementById('confirmNotesMergeBtn').onclick = () => {
  if(!pendingNoteImport) return;
  const choices = pendingNoteImport.conflicts.map((_, index) => document.querySelector('input[name="notes_merge_' + index + '"]:checked')?.value || 'keep_existing');
  applyNoteImport(choices);
};

function showAuthModal(mode){ document.getElementById('authModalBackdrop').classList.add('show'); document.getElementById('authModalBackdrop').dataset.mode = mode; document.getElementById('authModalTitle').textContent = mode === 'signup' ? 'Sign up' : 'Login'; document.getElementById('confirmAuthBtn').textContent = mode === 'signup' ? 'Sign up' : 'Login'; document.getElementById('authEmail').focus(); }
function closeAuthModal(){ document.getElementById('authModalBackdrop').classList.remove('show'); }
document.getElementById('cancelAuthBtn').onclick = closeAuthModal;
document.getElementById('authModalBackdrop').onclick = event => { if(event.target.id === 'authModalBackdrop') closeAuthModal(); };
document.getElementById('confirmAuthBtn').onclick = async () => { const email = document.getElementById('authEmail').value.trim(); const password = document.getElementById('authPassword').value; if(!email || !password){showToast('Provide email and password'); return;} try{ const mode = document.getElementById('authModalBackdrop').dataset.mode; if(mode === 'signup') await signUpWithEmail(email, password); else await signInWithEmail(email, password); closeAuthModal(); showToast('Signed in'); }catch(error){console.error(error); showToast(error.message || 'Auth error');} };
onAuthStateChanged(async user => {
  currentUser = user;
  if(user){
    showAuthenticatedShell(user);
    startUserSync(user.uid).catch(error => {
      console.error(error);
      finishDataLoading();
      showToast('Could not load your notes');
    });
  }else{
    showUnauthorized();
    window.location.replace('home.html');
    return;
  }
});

document.addEventListener('click', () => {
  const menu = document.getElementById('dataMenu');
  if(menu) menu.classList.remove('show');
  const toggle = document.getElementById('dataMenuBtn');
  if(toggle) toggle.setAttribute('aria-expanded', 'false');
});

renderNoteGroups();
renderNotes();
