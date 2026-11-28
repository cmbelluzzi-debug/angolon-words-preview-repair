'use strict';

const DB_NAME = 'AngolonWordsDB';
const DB_VERSION = 1;
const STORE = 'sets';
const LEGACY_KEY = 'angolonWordsV0';
const LESSON_PROGRESS_KEY = 'angolonLessonProgressV1';
const LANGUAGE_KEY = 'angolonLanguageV1';
const APP_VERSION = '2026.10.07';
let sets = [];
let currentSetId = null;
let draftItems = [];
let editorMode = 'new';
let practice = null;
let lessonRun = null;
let learningLanguage = readLocalText(LANGUAGE_KEY, 'en') === 'hu' ? 'hu' : 'en';
let lessonProgress = readLocalJson(LESSON_PROGRESS_KEY, {});

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
const nowIso = () => new Date().toISOString();
const esc = (value = '') => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const normalize = value => String(value || '').trim().toLocaleLowerCase().replace(/[.!?]+$/, '');
const currentSet = () => sets.find(set => set.id === currentSetId);
const i18n = (en, hu) => ({ en, hu });
const textFor = value => typeof value === 'string' ? value : (value?.[learningLanguage] || value?.en || '');
const statusKey = value => ['new','learning','needs-practice','known'].includes(value) ? value : 'new';
const statusLabel = value => ({
  new: i18n('New','Új'), learning: i18n('Learning','Tanulás alatt'),
  'needs-practice': i18n('Needs practice','Gyakorolni kell'), known: i18n('Known','Tudom')
}[statusKey(value)]);

function readLocalJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; }
  catch (_) { return fallback; }
}

function readLocalText(key, fallback) { try { return localStorage.getItem(key) || fallback; } catch (_) { return fallback; } }
function saveLessonProgress() { try { localStorage.setItem(LESSON_PROGRESS_KEY, JSON.stringify(lessonProgress)); } catch (_) { /* Lessons still work without persistent progress. */ } }
function lessonStatus(id) { return statusKey(lessonProgress[id]?.status); }
function wordStatus(item) { return statusKey(item?.status); }
function needsPracticeItems(set) { return (set?.items || []).filter(item => wordStatus(item) === 'needs-practice'); }
function needsPracticeCount() { return sets.reduce((total, set) => total + needsPracticeItems(set).length, 0); }
function languageSwitch(onchange) {
  return `<div class="language-switch" aria-label="Explanation language"><span>${learningLanguage === 'hu' ? 'Magyarázat' : 'Explanation'}</span><div class="segmented"><button class="${learningLanguage === 'en' ? 'active' : ''}" onclick="setLearningLanguage('en',${onchange})">EN</button><button class="${learningLanguage === 'hu' ? 'active' : ''}" onclick="setLearningLanguage('hu',${onchange})">HU</button></div></div>`;
}
function setLearningLanguage(language, rerender) {
  learningLanguage = language === 'hu' ? 'hu' : 'en';
  try { localStorage.setItem(LANGUAGE_KEY, learningLanguage); } catch (_) { /* Keep the current-session choice. */ }
  rerender();
}

function blankItem(seed = {}) {
  const timestamp = nowIso();
  return {
    id: seed.id || uid(), en: seed.en || '', hu: seed.hu || '', definition: seed.definition || seed.def || '',
    exampleEn: seed.exampleEn || seed.example || '', exampleHu: seed.exampleHu || '',
    alternateAnswers: Array.isArray(seed.alternateAnswers) ? seed.alternateAnswers : [], picture: seed.picture || '', status: statusKey(seed.status),
    createdAt: seed.createdAt || timestamp, updatedAt: timestamp
  };
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeRequest(mode, callback) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = callback(tx.objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
  });
}

const dbAll = () => storeRequest('readonly', store => store.getAll());
const dbPut = set => storeRequest('readwrite', store => store.put(set));
const dbDelete = id => storeRequest('readwrite', store => store.delete(id));

function statusSummary(items = []) {
  const counts = { new:0, learning:0, 'needs-practice':0, known:0 };
  items.forEach(item => counts[wordStatus(item)] += 1);
  return `<div class="status-summary">${Object.entries(counts).map(([status,count]) => `<span class="status-chip ${status}"><b>${count}</b> ${textFor(statusLabel(status))}</span>`).join('')}</div>`;
}

async function markCurrentWordStatus(status) {
  const set = currentSet(), item = practiceItem();
  if (!set || !item) return;
  item.status = statusKey(status); item.updatedAt = nowIso(); set.updatedAt = nowIso();
  try { await dbPut(set); } catch (_) { /* Practice continues even if storage is temporarily unavailable. */ }
}

async function loadSets() {
  sets = (await dbAll()).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  if (!sets.length) await migrateLegacy();
}

async function migrateLegacy() {
  try {
    const legacy = JSON.parse(localStorage.getItem(LEGACY_KEY));
    if (!legacy?.sets?.length) return;
    for (const old of legacy.sets) {
      const createdAt = old.created ? new Date(old.created).toISOString() : nowIso();
      const set = { id: uid(), name: old.name || defaultSetName(), createdAt, updatedAt: nowIso(), items: (old.words || []).map(blankItem) };
      await dbPut(set); sets.push(set);
    }
    toast('Your earlier Angolon Words sets were imported.');
  } catch (_) { /* Ignore unreadable legacy data without touching it. */ }
}

function show(html, title = '') {
  const view = $('#view');
  view.innerHTML = html;
  if (title) document.title = `${title} · Angolon Words`; else document.title = 'Angolon Words';
  window.scrollTo({ top: 0, behavior: 'instant' });
  view.focus({ preventScroll: true });
}

let toastTimer;
function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function home() {
  show(`<p class="tagline">Build your English. One word at a time.</p>
    <button class="menu-card primary" onclick="chooseSet()"><span class="menu-icon">▤</span><span><h3>Study My Words</h3><p>Start practicing</p></span><span class="chev">›</span></button>
    <button class="menu-card" onclick="addWords()"><span class="menu-icon">＋</span><span><h3>Add Words</h3><p>Type, paste, or add a picture</p></span><span class="chev">›</span></button>
    <button class="menu-card" onclick="mySets()"><span class="menu-icon">▰</span><span><h3>My Sets</h3><p>View and manage saved words</p></span><span class="chev">›</span></button>
    <button class="menu-card" onclick="wordsToPractice()"><span class="menu-icon">↻</span><span><h3>Words to Practice</h3><p>${needsPracticeCount()} ${needsPracticeCount() === 1 ? 'word needs' : 'words need'} more practice</p></span><span class="chev">›</span></button>
    <button class="menu-card" onclick="miniLessons()"><span class="menu-icon">✦</span><span><h3>Mini Lessons</h3><p>Real mistakes. Quick fixes.</p></span><span class="chev">›</span></button>
    <div class="home-more"><button class="menu-card compact" onclick="learningMethod()"><span class="menu-icon">↻</span><span><h3>How Angolon Works</h3><p>Use it. Notice it. Meet it again.</p></span><span class="chev">›</span></button>
    <button class="menu-card compact" onclick="realLifeEnglish()"><span class="menu-icon">◎</span><span><h3>Use English for Real</h3><p>Ideas beyond school</p></span><span class="chev">›</span></button></div>`);
}

function learningMethod() {
  show(`<button class="back" onclick="home()">‹ Home</button>${languageSwitch('learningMethod')}<div class="card method-card"><p class="eyebrow">${textFor(i18n('The Angolon learning loop','Az Angolon tanulási kör'))}</p><h2>${textFor(i18n('Use English for something real','Használd az angolt valódi dolgokra'))}</h2>
    <div class="learning-loop"><span>${textFor(i18n('Talk about things you care about.','Beszélj arról, ami érdekel.'))}</span><span>${textFor(i18n('Notice useful words and mistakes.','Vedd észre a hasznos szavakat és hibákat.'))}</span><span>${textFor(i18n('Practise briefly.','Gyakorolj röviden.'))}</span><span>${textFor(i18n('Meet them again later.','Találkozz velük később újra.'))}</span><span>${textFor(i18n('Use them again and see your progress.','Használd őket újra, és lásd a fejlődésedet.'))}</span></div>
    <p class="notice">${textFor(i18n('You do not need hundreds of disconnected words for a test. A few useful words, used again and again, can become yours.','Nem kell több száz, egymástól független szót bemagolnod egy dolgozatra. Néhány hasznos szó, amit újra és újra használsz, tényleg a tiéd lehet.'))}</p></div>`, 'How Angolon Works');
}

function realLifeEnglish() {
  const ideas = [
    i18n('Play a game in English and notice the words you need.','Játssz angolul, és figyeld meg, mely szavakra van szükséged.'),
    i18n('Build or program something using an English guide.','Építs vagy programozz valamit egy angol útmutató alapján.'),
    i18n('Learn photography from English videos and creators.','Tanulj fotózni angol videókból és alkotóktól.'),
    i18n('Use helpful AI tools in English to make or understand something.','Használj hasznos AI-eszközöket angolul, hogy létrehozz vagy megérts valamit.'),
    i18n('Watch English content about something you already love.','Nézz angol tartalmat valamiről, amit már most szeretsz.'),
    i18n('Change one app, game, or device to English.','Állíts át egy appot, játékot vagy eszközt angolra.'),
    i18n('Create something in English: a caption, video, guide, or small project.','Készíts valamit angolul: képaláírást, videót, útmutatót vagy kis projektet.'),
    i18n('Communicate safely: use moderated spaces, protect personal details, and ask a trusted adult when unsure.','Beszélgess biztonságosan: használj moderált közösségeket, ne adj meg személyes adatokat, és kérj segítséget egy megbízható felnőttől, ha bizonytalan vagy.')
  ];
  show(`<button class="back" onclick="home()">‹ Home</button>${languageSwitch('realLifeEnglish')}<p class="eyebrow">${textFor(i18n('Ideas, not homework','Ötletek, nem házi feladat'))}</p><h2>${textFor(i18n('Use English for real','Használd az angolt valódi helyzetekben'))}</h2><p class="lead">${textFor(i18n('Pick one that sounds fun or useful. Even ten minutes counts.','Válassz olyat, ami érdekesnek vagy hasznosnak tűnik. Már tíz perc is számít.'))}</p><div class="idea-list">${ideas.map((idea,index) => `<div class="card idea-card"><span>${index+1}</span><p>${esc(textFor(idea))}</p></div>`).join('')}</div>`, 'Use English for Real');
}

function addWords(tab = 'paste') {
  show(`<button class="back" onclick="home()">‹ Home</button><div class="card"><p class="eyebrow">Create a vocabulary set</p><h2>Add Words</h2>
    <div class="segmented" role="tablist" aria-label="Add words method">
      <button class="${tab === 'paste' ? 'active' : ''}" onclick="addWords('paste')">Paste List</button>
      <button class="${tab === 'type' ? 'active' : ''}" onclick="startManual(false)">Type One</button>
      <button class="${tab === 'picture' ? 'active' : ''}" onclick="startManual(true)">Add Picture</button>
    </div>
    <p>Paste one pair per line. English is required; Hungarian is optional.</p>
    <label for="paste-list">Word list</label><textarea id="paste-list" placeholder="earthquake = földrengés\nstorage = tárhely\ngoalkeeper = kapus\nphotography = fényképezés\ncommunity service = közösségi szolgálat"></textarea>
    <p class="hint">Accepted separators: =, tab, semicolon, or an unambiguous comma.</p>
    <button class="btn" onclick="previewPaste()">Preview Words</button></div>`, 'Add Words');
}

function parseList(text) {
  const lines = String(text).split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  return lines.map(line => {
    const separator = line.includes('=') ? '=' : line.includes('\t') ? '\t' : line.includes(';') ? ';' : (line.match(/,/g) || []).length === 1 ? ',' : null;
    if (!separator) return blankItem({ en: line });
    const parts = line.split(separator); return blankItem({ en: (parts.shift() || '').trim(), hu: parts.join(separator === '\t' ? ' ' : separator).trim() });
  }).filter(item => item.en);
}

function previewPaste() {
  const items = parseList($('#paste-list').value);
  if (!items.length) return toast('Paste at least one English word first.');
  draftItems = items; editorMode = 'new'; renderEditor(defaultSetName());
}

function startManual(pictureFirst) {
  draftItems = [blankItem()]; editorMode = 'new'; renderEditor(defaultSetName());
  if (pictureFirst) setTimeout(() => $('#picture-0')?.click(), 50);
}

function defaultSetName() { return `My Words ${new Date().toLocaleDateString('en-US')}`; }

function renderEditor(name = '') {
  show(`<button class="back" onclick="${editorMode === 'edit' ? `openSet('${currentSetId}')` : 'addWords()'}">‹ ${editorMode === 'edit' ? 'Set' : 'Add Words'}</button>
    <div class="card"><p class="eyebrow">${editorMode === 'edit' ? 'Edit set' : 'Preview before saving'}</p><h2>${editorMode === 'edit' ? 'Edit Words' : 'Preview Your Words'}</h2>
      <label for="set-name">Set name</label><input id="set-name" value="${esc(name)}" autocomplete="off">
      <div id="word-editors">${draftItems.map(editorItemHtml).join('')}</div>
      <div class="actions"><button class="btn secondary" onclick="addDraftItem()">＋ Add Word</button><button class="btn" onclick="saveEditor()">${editorMode === 'edit' ? 'Save Changes' : 'Save Set'}</button></div>
    </div>`, editorMode === 'edit' ? 'Edit Set' : 'Preview');
}

function editorItemHtml(item, index) {
  return `<section class="word-editor" data-index="${index}"><div class="word-head"><strong>Word ${index + 1}</strong><button class="btn danger small" onclick="removeDraftItem(${index})" aria-label="Delete word ${index + 1}">Delete</button></div>
    <div class="details-grid">
      <div><label class="compact-label">English *</label><input class="field-en" value="${esc(item.en)}" autocomplete="off"></div>
      <div><label class="compact-label">Hungarian</label><input class="field-hu" value="${esc(item.hu)}" autocomplete="off"></div>
      <div class="wide"><label class="compact-label">English definition</label><input class="field-definition" value="${esc(item.definition)}"></div>
      <div class="wide"><label class="compact-label">English example</label><input class="field-example-en" value="${esc(item.exampleEn)}"></div>
      <div class="wide"><label class="compact-label">Hungarian example</label><input class="field-example-hu" value="${esc(item.exampleHu)}"></div>
      <div class="wide"><label class="compact-label">Alternate accepted answers <span class="hint">(comma separated)</span></label><input class="field-alts" value="${esc(item.alternateAnswers.join(', '))}"></div>
    </div>
    <label class="compact-label" for="picture-${index}">Picture (optional)</label><input id="picture-${index}" type="file" accept="image/*" onchange="pictureChanged(this,${index})">
    ${item.picture ? `<div class="picture-preview"><img class="thumb" src="${item.picture}" alt="Picture for ${esc(item.en || `word ${index + 1}`)}"><span class="stack"><button class="btn secondary small" onclick="$('#picture-${index}').click()">Replace</button><button class="btn danger small" onclick="removePicture(${index})">Remove</button></span></div>` : '<p class="hint">On a phone, the picker can offer the camera or photo library.</p>'}
  </section>`;
}

function collectDraft() {
  $$('.word-editor').forEach(section => {
    const i = Number(section.dataset.index), old = draftItems[i] || blankItem();
    draftItems[i] = { ...old, en: $('.field-en', section).value.trim(), hu: $('.field-hu', section).value.trim(), definition: $('.field-definition', section).value.trim(), exampleEn: $('.field-example-en', section).value.trim(), exampleHu: $('.field-example-hu', section).value.trim(), alternateAnswers: $('.field-alts', section).value.split(',').map(x => x.trim()).filter(Boolean), updatedAt: nowIso() };
  });
  return draftItems.filter(item => item.en);
}

function addDraftItem() { const name = $('#set-name').value; collectDraft(); draftItems.push(blankItem()); renderEditor(name); }
function removeDraftItem(index) { const name = $('#set-name').value; collectDraft(); draftItems.splice(index, 1); if (!draftItems.length) draftItems.push(blankItem()); renderEditor(name); }
function removePicture(index) { const name = $('#set-name').value; collectDraft(); draftItems[index].picture = ''; renderEditor(name); }

async function pictureChanged(input, index) {
  if (!input.files?.[0]) return;
  collectDraft();
  try { draftItems[index].picture = await resizeImage(input.files[0]); renderEditor($('#set-name').value); toast('Picture added and compressed for this device.'); }
  catch (_) { toast('That picture could not be added. Try another image.'); }
}

function resizeImage(file) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('Not an image'));
    const reader = new FileReader();
    reader.onload = () => {
      const image = new Image();
      image.onload = () => {
        const max = 1200, scale = Math.min(1, max / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas'); canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', .78));
      };
      image.onerror = reject; image.src = reader.result;
    };
    reader.onerror = reject; reader.readAsDataURL(file);
  });
}

async function saveEditor() {
  const items = collectDraft(), name = $('#set-name').value.trim() || defaultSetName();
  if (!items.length) return toast('Add at least one English word.');
  try {
    if (editorMode === 'edit') {
      const existing = currentSet(); Object.assign(existing, { name, items, updatedAt: nowIso() }); await dbPut(existing);
    } else {
      const set = { id: uid(), name, items, createdAt: nowIso(), updatedAt: nowIso() }; await dbPut(set); sets.unshift(set); currentSetId = set.id;
    }
    await loadSets(); mySets(); toast(editorMode === 'edit' ? 'Changes saved.' : 'Set saved on this device.');
  } catch (_) { toast('This browser could not save the set. Export a backup if possible.'); }
}

function mySets() {
  show(`<button class="back" onclick="home()">‹ Home</button><p class="eyebrow">Your vocabulary</p><h2>My Sets</h2>
    <div class="card needs-practice-card"><h3>Words to Practice</h3><p>${needsPracticeCount() ? `${needsPracticeCount()} ${needsPracticeCount() === 1 ? 'word is' : 'words are'} ready to practise again.` : 'Words you miss will appear here automatically.'}</p><button class="btn secondary" onclick="wordsToPractice()">Open Words to Practice</button></div>
    ${sets.length ? sets.map(set => `<div class="card set-card"><div class="set-info">${set.items.some(x => x.picture) ? `<img class="thumb" src="${set.items.find(x => x.picture).picture}" alt="">` : ''}<h3>${esc(set.name)}</h3><div class="meta">${set.items.length} ${set.items.length === 1 ? 'word' : 'words'}</div>${statusSummary(set.items)}</div><div class="set-actions"><button class="btn secondary" onclick="viewSetWords('${set.id}')">View Words</button><button class="btn" onclick="openSet('${set.id}')">Open</button></div></div>`).join('') : `<div class="card empty"><h3>No saved sets yet</h3><p>Add a few words to begin.</p><button class="btn" onclick="addWords()">Add Words</button></div>`}
    <div class="card"><h3>Backup</h3><p>Export every set—including pictures—to JSON. Imports are validated and merged, so existing sets are not replaced.</p><div class="row"><button class="btn secondary" onclick="exportBackup()">Export Backup</button><label class="btn secondary file-label">Import Backup<input type="file" accept="application/json,.json" onchange="importBackup(this.files[0])"></label></div></div>`, 'My Sets');
}

function wordListHtml(items) {
  return `<div class="vocab-list">${items.map(item => `<div class="vocab-row"><strong>${esc(item.en)}</strong><span>${esc(item.hu || item.definition || '—')}</span></div>`).join('')}</div>`;
}

function viewSetWords(id) {
  currentSetId = id; const set = currentSet(); if (!set) return mySets();
  show(`<button class="back" onclick="mySets()">‹ Back to My Sets</button><p class="eyebrow">View words</p><h2>${esc(set.name)}</h2><p class="lead">English and Hungarian together.</p>${wordListHtml(set.items)}<button class="btn" style="width:100%;margin-top:14px" onclick="openSet('${set.id}')">Open Set</button>`, `View ${set.name}`);
}

function wordsToPractice() {
  const groups = sets.map(set => ({ set, items:needsPracticeItems(set) })).filter(group => group.items.length);
  show(`<button class="back" onclick="home()">‹ Home</button><p class="eyebrow">Repeat problem words</p><h2>Words to Practice</h2><p class="lead">Words you miss stay here until you practise them successfully.</p>${groups.length ? groups.map(({set,items}) => `<div class="card"><span class="pill">${items.length} ${items.length === 1 ? 'word' : 'words'}</span><h3>${esc(set.name)}</h3>${wordListHtml(items)}<button class="btn" style="width:100%;margin-top:14px" onclick="startNeedPractice('${set.id}')">Practice These Words</button></div>`).join('') : `<div class="card empty"><h3>No problem words right now</h3><p>When a word is marked Needs Practice, it will appear here.</p><button class="btn" onclick="chooseSet()">Study My Words</button></div>`}`, 'Words to Practice');
}

function startNeedPractice(id) {
  currentSetId = id;
  startPractice('flash', 'hu-en', true);
}

function openSet(id) {
  currentSetId = id; const set = currentSet(); if (!set) return mySets();
  show(`<button class="back" onclick="mySets()">‹ My Sets</button><div class="card"><span class="pill">${set.items.length} ${set.items.length === 1 ? 'word' : 'words'}</span><h2>${esc(set.name)}</h2>
    ${statusSummary(set.items)}
    <button class="menu-card primary" onclick="modeMenu()"><span class="menu-icon">▶</span><span><h3>Practice</h3><p>Choose a mode and direction</p></span><span class="chev">›</span></button>
    <button class="menu-card" onclick="viewSetWords('${set.id}')"><span class="menu-icon">≡</span><span><h3>View Words</h3><p>See English and Hungarian together</p></span><span class="chev">›</span></button>
    <button class="menu-card" onclick="editSet()"><span class="menu-icon">✎</span><span><h3>Edit Words</h3><p>Rename, add pictures, or update details</p></span><span class="chev">›</span></button>
    <div class="row"><button class="btn secondary" onclick="exportOneSet('${set.id}')">Export Set</button><button class="btn danger" onclick="deleteSetPrompt('${set.id}')">Delete Set</button></div></div>`, set.name);
}

function editSet() { const set = currentSet(); draftItems = set.items.map(item => ({ ...item })); editorMode = 'edit'; renderEditor(set.name); }

async function deleteSetPrompt(id) {
  const set = sets.find(x => x.id === id); if (!set || !confirm(`Delete “${set.name}”? This cannot be undone unless you exported a backup.`)) return;
  await dbDelete(id); sets = sets.filter(x => x.id !== id); mySets(); toast('Set deleted.');
}

function chooseSet() {
  if (!sets.length) return addWords();
  show(`<button class="back" onclick="home()">‹ Home</button><p class="eyebrow">Study</p><h2>Choose a Set</h2>${sets.map(set => `<button class="menu-card" onclick="currentSetId='${set.id}';modeMenu()"><span class="menu-icon">${set.items.length}</span><span><h3>${esc(set.name)}</h3><p>${set.items.length} ${set.items.length === 1 ? 'word' : 'words'} · ${set.items.filter(item => wordStatus(item) === 'known').length} known</p></span><span class="chev">›</span></button>`).join('')}`, 'Choose a Set');
}

function modeMenu(direction = 'hu-en') {
  const set = currentSet(); if (!set) return mySets();
  show(`<button class="back" onclick="openSet('${set.id}')">‹ ${esc(set.name)}</button><p class="eyebrow">Practice</p><h2>Choose a Practice Mode</h2>
    <div class="card"><h3>Direction</h3><div class="segmented" style="grid-template-columns:1fr 1fr"><button class="${direction === 'hu-en' ? 'active' : ''}" onclick="modeMenu('hu-en')">Hungarian → English</button><button class="${direction === 'en-hu' ? 'active' : ''}" onclick="modeMenu('en-hu')">English → Hungarian</button></div></div>
    ${[['flash','▤','Flashcards','Reveal the answer at your pace'],['choice','✓','Multiple Choice','Choose the matching answer'],['type','⌨','Type the Answer','Retrieve it from memory'],['sentence','✎','Use It in a Sentence','Write, copy, or share—no automatic checking']].map(([mode,icon,title,copy]) => `<button class="menu-card" onclick="startPractice('${mode}','${direction}')"><span class="menu-icon">${icon}</span><span><h3>${title}</h3><p>${copy}</p></span><span class="chev">›</span></button>`).join('')}`, 'Practice');
}

function shuffled(values) { return [...values].sort(() => Math.random() - .5); }
function startPractice(mode, direction, onlyNeedsPractice = false) {
  const set = currentSet(), available = set.items.map((item, i) => ({ item, i })).filter(entry => !onlyNeedsPractice || wordStatus(entry.item) === 'needs-practice').map(entry => entry.i);
  if (!available.length) return onlyNeedsPractice ? wordsToPractice() : modeMenu(direction);
  practice = { mode, direction, onlyNeedsPractice, index: 0, order: shuffled(available), revealed: false, locked: false }; renderPractice();
}
function practiceItem() { return currentSet().items[practice.order[practice.index]]; }
function promptAnswer(item) { return practice.direction === 'hu-en' ? [item.hu || item.definition || '(No Hungarian meaning)', item.en] : [item.en, item.hu || item.definition || '(No Hungarian meaning)']; }
function practiceShell(body) {
  const set = currentSet(), complete = practice.index, total = practice.order.length;
  show(`<button class="back" onclick="${practice.onlyNeedsPractice ? 'wordsToPractice()' : `modeMenu('${practice.direction}')`}">‹ ${practice.onlyNeedsPractice ? 'Words to Practice' : 'Practice Modes'}</button><div class="progress-label"><span>${esc(set.name)}</span><span>${Math.min(complete + 1,total)} / ${total}</span></div><div class="progress"><i style="width:${Math.round(complete / total * 100)}%"></i></div>${body}`, 'Practice');
}
function renderPractice() {
  if (practice.index >= practice.order.length) return practiceDone();
  const item = practiceItem(), [prompt, answer] = promptAnswer(item), picture = item.picture ? `<img class="practice-image" src="${item.picture}" alt="Picture for ${esc(item.en)}">` : '';
  if (practice.mode === 'flash') return practiceShell(`<div class="card practice-card">${picture}<span class="status-chip ${wordStatus(item)}">${textFor(statusLabel(wordStatus(item)))}</span><p>${practice.direction === 'hu-en' ? 'Think of the English.' : 'Think of the Hungarian.'}</p><div class="prompt">${esc(prompt)}</div>${practice.revealed ? `<div class="answer">${esc(answer)}</div>${item.exampleEn ? `<div class="example"><b>Example:</b> ${esc(item.exampleEn)}</div>` : ''}<div class="row"><button class="btn secondary" onclick="advancePractice('needs-practice')">Again Later</button><button class="btn" onclick="advancePractice('known')">Got It</button></div>` : `<button class="btn" onclick="practice.revealed=true;renderPractice()">Show Answer</button>`}</div>`);
  if (practice.mode === 'choice') return renderChoice(item, prompt, answer, picture);
  if (practice.mode === 'type') return practiceShell(`<div class="card practice-card">${picture}<p>Type the ${practice.direction === 'hu-en' ? 'English' : 'Hungarian'} for:</p><div class="prompt">${esc(prompt)}</div><label for="typed-answer">Your answer</label><input id="typed-answer" autocomplete="off" autocapitalize="none" onkeydown="if(event.key==='Enter')checkTyped()"><div id="answer-status" class="status"></div><div class="row"><button class="btn secondary" onclick="showHint()">Show Hint</button><button class="btn" onclick="checkTyped()">Check Answer</button></div></div>`);
  renderSentence(item, picture);
}

function renderChoice(item, prompt, answer, picture) {
  const alternatives = currentSet().items.filter(x => x.id !== item.id).map(x => promptAnswer(x)[1]).filter(Boolean);
  const choices = shuffled([...new Set([answer, ...shuffled(alternatives).slice(0, 3)])]);
  practiceShell(`<div class="card practice-card">${picture}<p>Choose the ${practice.direction === 'hu-en' ? 'English' : 'Hungarian'} answer:</p><div class="prompt">${esc(prompt)}</div><div id="choice-list">${choices.map(choice => `<button class="choice" onclick="pickChoice(this,'${encodeURIComponent(choice)}','${encodeURIComponent(answer)}')">${esc(choice)}</button>`).join('')}</div><div id="answer-status" class="status"></div></div>`);
}

async function pickChoice(button, chosen, expected) {
  if (practice.locked) return; practice.locked = true;
  const ok = decodeURIComponent(chosen) === decodeURIComponent(expected); $$('.choice').forEach(x => x.disabled = true); button.classList.add(ok ? 'correct' : 'wrong');
  $('#answer-status').innerHTML = ok ? 'Correct ✓' : `Expected answer: <b>${esc(decodeURIComponent(expected))}</b>`;
  await markCurrentWordStatus(ok ? 'learning' : 'needs-practice');
  setTimeout(nextPractice, 850);
}

function acceptedAnswers(item, expected) { return [expected, ...(item.alternateAnswers || [])].map(normalize); }
async function checkTyped() {
  if (practice.locked) return; const item = practiceItem(), expected = promptAnswer(item)[1], answer = $('#typed-answer').value, status = $('#answer-status');
  if (acceptedAnswers(item, expected).includes(normalize(answer))) { practice.locked = true; status.className = 'status ok'; status.textContent = 'Correct ✓'; await markCurrentWordStatus('learning'); setTimeout(nextPractice, 650); }
  else { await markCurrentWordStatus('needs-practice'); status.className = 'status err'; status.innerHTML = `Not quite. Expected answer: <b>${esc(expected)}</b><br><button class="btn secondary small" onclick="nextPractice()">Continue</button>`; }
}
function showHint() { const expected = promptAnswer(practiceItem())[1]; markCurrentWordStatus('needs-practice'); $('#answer-status').textContent = `Hint: ${expected.slice(0,1)}${'•'.repeat(Math.max(0, expected.length - 1))}`; }

function renderSentence(item, picture) {
  practiceShell(`<div class="card">${picture}<p class="eyebrow">Use It in a Sentence</p><h2>${esc(item.en)}</h2>${item.hu ? `<p class="answer">${esc(item.hu)}</p>` : ''}<p>Write your own sentence using <b>${esc(item.en)}</b>.</p><label for="sentence">Your sentence</label><textarea id="sentence" placeholder="Type your sentence here…"></textarea><div id="example-box"></div>
    <div class="row"><button class="btn secondary" onclick="showExample()">Show Example</button><button class="btn secondary" onclick="copySentence()">Copy Sentence</button></div><button class="btn ghost" style="width:100%;margin-top:10px" onclick="shareSentence()">Share / Send to Chris for Feedback</button>
    <div class="notice" style="margin-top:13px">Angolon Words does not automatically check whether your sentence is correct.</div><div class="row" style="margin-top:15px"><button class="btn secondary" onclick="advancePractice('needs-practice')">Practice Again Later</button><button class="btn" onclick="advancePractice('learning')">Next Word</button></div></div>`);
}
function sentencePayload() { const item = practiceItem(), sentence = $('#sentence').value.trim(); return sentence ? `Angolon Words — Sentence Feedback\nWord: ${item.en}\nMy sentence: ${sentence}` : ''; }
function showExample() { const item = practiceItem(); $('#example-box').innerHTML = `<div class="example"><b>Example:</b><br>${esc(item.exampleEn || `Try a simple sentence that clearly shows the meaning of “${item.en}”.`)}</div>`; }
async function copyText(text) { try { await navigator.clipboard.writeText(text); toast('Copied. You can paste it into a message.'); } catch (_) { window.prompt('Copy this message:', text); } }
function copySentence() { const text = sentencePayload(); if (!text) return toast('Write a sentence first.'); copyText(text); }
async function shareSentence() { const text = sentencePayload(); if (!text) return toast('Write a sentence first.'); if (navigator.share) { try { await navigator.share({ title: 'Angolon Words — Sentence Feedback', text }); } catch (error) { if (error.name !== 'AbortError') copyText(text); } } else copyText(text); }
function nextPractice() { practice.index += 1; practice.revealed = false; practice.locked = false; renderPractice(); }
async function advancePractice(status) { await markCurrentWordStatus(status); nextPractice(); }
function practiceDone() { const completed = practice.order.length; practiceShell(`<div class="card practice-card"><p class="eyebrow">Practice complete</p><h2>Nice work!</h2><p>You completed ${completed} ${completed === 1 ? 'word' : 'words'}.</p>${statusSummary(currentSet().items)}<div class="stack">${practice.onlyNeedsPractice ? `<button class="btn" onclick="wordsToPractice()">Back to Words to Practice</button>` : `<button class="btn" onclick="startPractice('${practice.mode}','${practice.direction}')">Practice Again</button><button class="btn secondary" onclick="modeMenu('${practice.direction}')">Choose Another Mode</button>`}<button class="btn ghost" onclick="mySets()">My Sets</button></div></div>`); }

function downloadJson(data, filename) { const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 500); }
function exportBackup() { downloadJson({ format: 'angolon-words-backup', version: 1, exportedAt: nowIso(), sets }, 'angolon-words-backup.json'); }
function exportOneSet(id) { const set = sets.find(x => x.id === id); downloadJson({ format: 'angolon-words-set', version: 1, set }, `${set.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'angolon-set'}.json`); }
function validSet(value) { return value && typeof value.name === 'string' && Array.isArray(value.items || value.words) && (value.items || value.words).every(item => item && typeof (item.en || '') === 'string'); }
async function importBackup(file) {
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text()); let incoming = parsed.format === 'angolon-words-set' ? [parsed.set] : parsed.sets;
    if (!Array.isArray(incoming) || !incoming.length || !incoming.every(validSet)) throw new Error('invalid');
    for (const raw of incoming) {
      const set = { id: uid(), name: raw.name.trim() || defaultSetName(), createdAt: raw.createdAt || nowIso(), updatedAt: nowIso(), items: (raw.items || raw.words).map(blankItem) };
      await dbPut(set);
    }
    await loadSets(); mySets(); toast(`${incoming.length} ${incoming.length === 1 ? 'set' : 'sets'} imported. Existing data was kept.`);
  } catch (_) { toast('Import stopped: that file is not a valid Angolon Words backup.'); }
}

const LESSONS = [
  { id:'v-w', title:i18n('V vs W: Teeth or No Teeth?','V vagy W: foggal vagy fog nélkül?'), goal:i18n('Feel the mouth position, then test it.','Érezd a szád helyzetét, aztán próbáld ki.'), steps:[
    {type:'info',prompt:i18n('V: teeth touch the lip','V: a fogad hozzáér az ajkadhoz'),answer:i18n('Touch your top teeth to your lower lip and use your voice: /v/.','Érintsd a felső fogad az alsó ajkadhoz, és adj hangot: /v/.')},
    {type:'info',prompt:i18n('W: no teeth on the lip','W: a fogad nem ér az ajkadhoz'),answer:i18n('Round your lips and start the sound: /w/.','Kerekítsd az ajkad, és indítsd a hangot: /w/.')},
    {type:'choice',prompt:'west',choices:['V — teeth','W — no teeth'],answer:'W — no teeth',explain:i18n('West starts with /w/.','A west elején /w/ hang van.')},
    {type:'repeat',prompt:i18n('Say the pair slowly','Mondd lassan a szópárt'),answer:'vest / west · vet / wet',explain:i18n('Feel the difference in your mouth.','Figyeld meg a különbséget a szádban.')} ]},
  { id:'indirect-questions', title:i18n('“What is that?” inside a sentence','„What is that?” egy mondaton belül'), goal:i18n('Fix one very common word-order mistake.','Javíts ki egy nagyon gyakori szórendi hibát.'), steps:[
    {type:'info',prompt:'I don’t know what is that.',answer:'I don’t know what that is.',explain:i18n('After “I don’t know…”, use normal statement order: that is.','Az „I don’t know…” után kijelentő szórend jön: that is.')},
    {type:'reveal',prompt:'What time is it?',answer:'Do you know what time it is?',explain:i18n('The question becomes part of a longer sentence.','A kérdés egy hosszabb mondat része lesz.')},
    {type:'choice',prompt:i18n('Choose the natural sentence.','Válaszd ki a természetes mondatot.'),choices:['I wonder where he is.','I wonder where is he.'],answer:'I wonder where he is.'} ]},
  { id:'very-much', title:i18n('“I like it very”','„I like it very”'), goal:i18n('Finish this useful phrase naturally.','Fejezd be természetesen ezt a hasznos kifejezést.'), steps:[
    {type:'info',prompt:'I like it very.',answer:'I like it very much.',explain:i18n('Very normally needs another word. Here, the phrase is “very much”.','A very után általában kell még egy szó. Itt a helyes kifejezés: „very much”.')},
    {type:'reveal',prompt:i18n('One more natural option','Még egy természetes lehetőség'),answer:'I really like it.'},
    {type:'choice',prompt:i18n('Which sentence is complete?','Melyik mondat teljes?'),choices:['I like this song very.','I like this song very much.'],answer:'I like this song very much.'} ]},
  { id:'take-photos', title:i18n('Take Photos, Not Make Photos','Take photos, nem make photos'), goal:i18n('Use the natural English verb.','Használd a természetes angol igét.'), steps:[
    {type:'info',prompt:'make photos',answer:'take photos / take pictures',explain:i18n('English uses “take” when you use a camera.','Angolul a „take” igét használjuk, amikor fényképezünk.')},
    {type:'reveal',prompt:i18n('Real example','Valódi példa'),answer:'I like taking photos of nature.'},
    {type:'choice',prompt:i18n('Choose the natural sentence.','Válaszd ki a természetes mondatot.'),choices:['Can you take a picture?','Can you make a picture?'],answer:'Can you take a picture?'} ]},
  { id:'photography', title:i18n('Photography: Find the Strong Beat','Photography: találd meg a hangsúlyt'), goal:i18n('Say the word with natural stress.','Mondd természetes hangsúllyal.'), steps:[
    {type:'info',prompt:'photography',answer:'fə-TOG-rə-fee',explain:i18n('The strong beat is TOG, the second syllable.','A hangsúly a második szótagon van: TOG.')},
    {type:'repeat',prompt:i18n('Tap the rhythm, then say it','Kopogd le a ritmust, aztán mondd ki'),answer:'fə — TOG — rə — fee'},
    {type:'choice',prompt:i18n('Where is the strong beat?','Hol van a hangsúly?'),choices:['PHO-to-gra-phy','pho-TOG-ra-phy','pho-to-gra-PHY'],answer:'pho-TOG-ra-phy'} ]},
  { id:'double-negatives', title:i18n('Double Negatives','Kettős tagadás'), goal:i18n('Say one clear negative, not two.','Egyértelműen tagadj egyszer, ne kétszer.'), steps:[
    {type:'info',prompt:'I never don’t lie.',answer:'I never lie. / I don’t lie.',explain:i18n('In standard English, two negatives can confuse the meaning or sound positive. Use one clear negative.','A standard angolban két tagadás összezavarhatja a jelentést, vagy akár állításnak is hangozhat. Használj egy egyértelmű tagadást.')},
    {type:'reveal',prompt:'I don’t know nothing.',answer:'I don’t know anything.'},
    {type:'choice',prompt:i18n('Choose the clear sentence.','Válaszd ki az egyértelmű mondatot.'),choices:['She never says anything.','She never says nothing.'],answer:'She never says anything.'} ]},
  { id:'three-coffees', title:i18n('Three Coffees','Három kávé'), goal:i18n('Count drinks naturally.','Számold természetesen az italokat.'), steps:[
    {type:'info',prompt:'three coffee',answer:'three coffees',explain:i18n('When we mean cups or drinks, coffee can be countable.','Ha csészéket vagy adagokat értünk, a coffee megszámlálható lehet.')},
    {type:'reveal',prompt:i18n('Put it in a sentence','Tedd mondatba'),answer:'I had three coffees.'},
    {type:'choice',prompt:i18n('You ordered two drinks.','Két italt rendeltél.'),choices:['We ordered two coffees.','We ordered two coffee.'],answer:'We ordered two coffees.'} ]},
  { id:'much-many', title:i18n('Much or Many?','Much vagy many?'), goal:i18n('Count it—or don’t.','Meg tudod számolni, vagy nem?'), steps:[
    {type:'info',prompt:i18n('Countable plural → many','Megszámlálható többes szám → many'),answer:'many games · many photos · many ideas'},
    {type:'info',prompt:i18n('Uncountable → much','Nem megszámlálható → much'),answer:'much time · much water · much homework'},
    {type:'choice',prompt:i18n('Choose the natural sentence.','Válaszd ki a természetes mondatot.'),choices:['I have many games.','I have much games.'],answer:'I have many games.',explain:i18n('Games are countable and plural.','A games megszámlálható és többes számú.')} ]},
  { id:'what-that', title:i18n('What or That?','What vagy that?'), goal:i18n('Connect the idea with “that”.','Kapcsold össze a gondolatot a „that” szóval.'), steps:[
    {type:'info',prompt:'I have everything what I need.',answer:'I have everything that I need.',explain:i18n('After “everything”, use “that” to connect the next idea.','Az „everything” után a „that” kapcsolja hozzá a következő gondolatot.')},
    {type:'reveal',prompt:i18n('Another example','Még egy példa'),answer:'This is the book that I wanted.'},
    {type:'choice',prompt:i18n('Choose the complete sentence.','Válaszd ki a helyes mondatot.'),choices:['That is everything that we need.','That is everything what we need.'],answer:'That is everything that we need.'} ]},
  { id:'letters', title:i18n('Useful English Letter Names','Hasznos angol betűnevek'), goal:i18n('Spell names and email addresses clearly.','Betűzd érthetően a neveket és e-mail-címeket.'), steps:[
    {type:'reveal',prompt:'J · Y · U',answer:'jay · why · you'},
    {type:'choice',prompt:i18n('Which name is W?','Mi a W neve?'),choices:['double-u','vey','ess','ay'],answer:'double-u'},
    {type:'reveal',prompt:'@  and  .',answer:'@ = at · . = dot'},
    {type:'repeat',prompt:i18n('Spell your first name in English.','Betűzd el angolul a keresztneved.'),answer:i18n('Say each letter slowly.','Mondd lassan, betűnként.')} ]},
  { id:'rhymes', title:i18n('Rhyming: Keep the Ending','Rímek: tartsd meg a szó végét'), goal:i18n('Change the first sound and listen.','Változtasd meg az első hangot, és figyelj.'), steps:[
    {type:'info',prompt:i18n('Keep the ending. Change the beginning.','Tartsd meg a szó végét. Változtasd meg az elejét.'),answer:'cat → hat → mat'},
    {type:'choice',prompt:i18n('Which word belongs to the -at family?','Melyik szó tartozik az -at családba?'),choices:['pet','hat','wet','jet'],answer:'hat'},
    {type:'repeat',prompt:i18n('Say the contrasts','Mondd ki a párokat'),answer:'bat / bet · pat / pet · wet / vet'} ]},
  { id:'describe', title:i18n('Describe the Word','Írd körül a szót'), goal:i18n('Keep talking when a word is missing.','Folytasd a beszélgetést akkor is, ha nem jut eszedbe egy szó.'), steps:[
    {type:'info',prompt:i18n('You do not know the word?','Nem tudod a szót?'),answer:i18n('Describe it with English you already know.','Írd körül azzal az angollal, amit már tudsz.')},
    {type:'reveal',prompt:'chair',answer:'It is something that you sit on.'},
    {type:'repeat',prompt:'umbrella',answer:'It is something you use when it rains.',explain:i18n('Simple English is enough. Keep going.','Az egyszerű angol is elég. Csak folytasd.')} ]},
  { id:'everyday-corrections', title:i18n('Two Everyday Corrections','Két hétköznapi javítás'), goal:i18n('Make two common phrases sound natural.','Tegyél természetessé két gyakori kifejezést.'), steps:[
    {type:'choice',prompt:i18n('Homework is not plural.','A homework nem többes számú.'),choices:['I do my homework.','I do my homeworks.'],answer:'I do my homework.'},
    {type:'choice',prompt:i18n('This is your first meeting.','Most találkoztok először.'),choices:['Nice to meet you.','Nice to see you again.'],answer:'Nice to meet you.'},
    {type:'choice',prompt:i18n('You have met before.','Már találkoztatok korábban.'),choices:['Nice to meet you.','Nice to see you again.'],answer:'Nice to see you again.'} ]}
];

function miniLessons() {
  const lessonItems = LESSONS.map(lesson => ({ status: lessonStatus(lesson.id) }));
  show(`<button class="back" onclick="home()">‹ Home</button>${languageSwitch('miniLessons')}<p class="eyebrow">${textFor(i18n('30–90 second practice','30–90 másodperces gyakorlás'))}</p><h2>${textFor(i18n('Mini Lessons','Minileckék'))}</h2><p class="lead">${textFor(i18n('Real mistakes, one clear idea, then a quick check.','Valódi hibák, egy világos ötlet, majd egy gyors ellenőrzés.'))}</p>${statusSummary(lessonItems)}<button class="menu-card alphabet-card" onclick="alphabetLesson()"><span class="menu-icon">ABC</span><span><h3>${textFor(i18n('The English Alphabet','Az angol ábécé'))}</h3><p>${textFor(i18n('Tap A–Z and hear every letter name.','Koppints az A–Z betűkre, és hallgasd meg a nevüket.'))}</p></span><span class="chev">›</span></button>${LESSONS.map((lesson,i) => `<button class="menu-card lesson-card" onclick="startLesson('${lesson.id}')"><span class="menu-icon">${i+1}</span><span><span class="status-chip ${lessonStatus(lesson.id)}">${textFor(statusLabel(lessonStatus(lesson.id)))}</span><h3>${esc(textFor(lesson.title))}</h3><p>${esc(textFor(lesson.goal))}</p></span><span class="chev">›</span></button>`).join('')}`, 'Mini Lessons');
}

function alphabetLesson() {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  show(`<button class="back" onclick="miniLessons()">‹ ${textFor(i18n('Mini Lessons','Minileckék'))}</button>${languageSwitch('alphabetLesson')}<p class="eyebrow">${textFor(i18n('Listen and repeat','Hallgasd meg és ismételd'))}</p><h2>${textFor(i18n('The English Alphabet','Az angol ábécé'))}</h2><p class="lead">${textFor(i18n('Tap a letter to hear its English name.','Koppints egy betűre, hogy halld az angol nevét.'))}</p><div class="alphabet-grid" aria-label="English alphabet">${letters.map(letter => `<button onclick="speakLetter('${letter}')" aria-label="Hear letter ${letter}">${letter}</button>`).join('')}</div><div id="alphabet-current" class="alphabet-current" aria-live="polite">${textFor(i18n('Choose a letter.','Válassz egy betűt.'))}</div>`, 'English Alphabet');
}

function speakLetter(letter) {
  const status = $('#alphabet-current');
  if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) { status.textContent = textFor(i18n('Speech is not available in this browser.','A beszédhang nem érhető el ebben a böngészőben.')); return; }
  const utterance = new SpeechSynthesisUtterance(letter); utterance.lang = 'en-US'; utterance.rate = .72; utterance.pitch = 1.05;
  const voice = speechSynthesis.getVoices().find(item => /^en[-_]/i.test(item.lang)); if (voice) utterance.voice = voice;
  speechSynthesis.cancel(); speechSynthesis.speak(utterance); status.innerHTML = `<strong>${letter}</strong> · ${textFor(i18n('Listen and repeat.','Hallgasd meg és ismételd.'))}`;
}
function startLesson(id) {
  const lesson = LESSONS.find(x => x.id === id); if (!lesson) return miniLessons();
  if (lessonStatus(id) === 'new') { lessonProgress[id] = { ...(lessonProgress[id] || {}), status:'learning', lastPracticed:nowIso() }; saveLessonProgress(); }
  lessonRun = { lesson, index: 0, revealed: false, chosen: '', mistakes: 0, finished: false }; renderLesson();
}
function finishLesson() {
  const { lesson, mistakes } = lessonRun;
  if (!lessonRun.finished) {
    const previous = lessonProgress[lesson.id] || {};
    lessonProgress[lesson.id] = { status: mistakes ? 'needs-practice' : 'known', attempts:(previous.attempts || 0) + 1, lastPracticed:nowIso() };
    lessonRun.finished = true; saveLessonProgress();
  }
  return show(`<button class="back" onclick="miniLessons()">‹ ${textFor(i18n('Mini Lessons','Minileckék'))}</button><div class="card practice-card"><p class="eyebrow">${textFor(i18n('Lesson complete','Lecke kész'))}</p><span class="status-chip ${lessonStatus(lesson.id)}">${textFor(statusLabel(lessonStatus(lesson.id)))}</span><h2>${esc(textFor(lesson.title))}</h2><p>${textFor(lessonRun.mistakes ? i18n('Good practice. This lesson will stay in Needs Practice so it is easy to find again.','Jó gyakorlás volt. Ez a lecke a Gyakorolni kell csoportban marad, így könnyű lesz újra megtalálni.') : i18n('Nice work. You completed every quick check.','Szép munka. Minden gyors ellenőrzést megoldottál.'))}</p><div class="stack"><button class="btn" onclick="startLesson('${lesson.id}')">${textFor(i18n('Repeat Lesson','Lecke ismétlése'))}</button><button class="btn secondary" onclick="miniLessons()">${textFor(i18n('Choose Another Lesson','Másik lecke választása'))}</button><button class="btn ghost" onclick="home()">Home</button></div></div>`, 'Lesson Complete');
}
function renderLesson() {
  const {lesson,index,revealed,chosen} = lessonRun;
  if (index >= lesson.steps.length) return finishLesson();
  const step = lesson.steps[index], progress = Math.round(index / lesson.steps.length * 100);
  let interaction = '';
  if (step.type === 'choice') interaction = `<div>${step.choices.map(choice => `<button class="choice ${chosen === choice ? (choice === step.answer ? 'correct':'wrong') : ''}" ${chosen ? 'disabled' : ''} onclick="answerLesson('${encodeURIComponent(choice)}')">${esc(choice)}</button>`).join('')}</div>${chosen ? `<div class="reveal"><b>${chosen === step.answer ? textFor(i18n('Correct ✓','Helyes ✓')) : `${textFor(i18n('Answer','Helyes válasz'))}: ${esc(step.answer)}`}</b>${step.explain ? `<p>${esc(textFor(step.explain))}</p>` : ''}</div><button class="btn" onclick="nextLesson()">${textFor(i18n('Continue','Tovább'))}</button>` : ''}`;
  else interaction = revealed ? `<div class="reveal"><strong>${esc(textFor(step.answer))}</strong>${step.explain ? `<p>${esc(textFor(step.explain))}</p>` : ''}</div><button class="btn" onclick="nextLesson()">${textFor(i18n('Continue','Tovább'))}</button>` : `<button class="btn" onclick="lessonRun.revealed=true;renderLesson()">${textFor(step.type === 'info' ? i18n('Show the fix','Mutasd a javítást') : step.type === 'repeat' ? i18n('Ready to repeat','Jöhet az ismétlés') : i18n('Tap to reveal','Koppints a válaszhoz'))}</button>`;
  show(`<button class="back" onclick="miniLessons()">‹ ${textFor(i18n('Mini Lessons','Minileckék'))}</button>${languageSwitch('renderLesson')}<div class="progress-label"><span>${esc(textFor(lesson.title))}</span><span>${index+1} / ${lesson.steps.length}</span></div><div class="progress"><i style="width:${progress}%"></i></div><div class="card lesson-step"><div class="lesson-number">${textFor(i18n('STEP','LÉPÉS'))} ${index+1}</div><div class="prompt">${esc(textFor(step.prompt))}</div>${interaction}</div>`, textFor(lesson.title));
}
function answerLesson(encoded) {
  lessonRun.chosen = decodeURIComponent(encoded);
  if (lessonRun.chosen !== lessonRun.lesson.steps[lessonRun.index].answer) lessonRun.mistakes += 1;
  renderLesson();
}
function nextLesson() { lessonRun.index += 1; lessonRun.revealed = false; lessonRun.chosen = ''; renderLesson(); }

window.AngolonTest = { parseList, normalize, validSet, lessons: LESSONS, loadSets: async () => { await loadSets(); return sets; } };

(async function init() {
  if (!('indexedDB' in window)) return show('<div class="card"><h2>Browser storage is unavailable</h2><p>Angolon Words needs a modern browser with IndexedDB enabled.</p></div>');
  try { await loadSets(); home(); } catch (_) { show('<div class="card"><h2>Storage could not open</h2><p>Try leaving private browsing mode or checking browser storage settings.</p></div>'); }
})();