import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';

const SUPABASE_JS = 'https://esm.sh/@supabase/supabase-js@2';
const PAGE_SIZE = 20;
const AUTHOR = 'id,username,display_name,flair,role,avatar_style,avatar_path';
const STAFF = ['owner', 'admin', 'moderator'];
const categories = ['All', 'General', 'Style & Culture', 'Health & Fitness', 'Relationships', 'Off Topic'];
const categoryDescriptions = { 'General': 'Talk, news, and community updates.', 'Style & Culture': 'Clothing, grooming, and personal style.', 'Health & Fitness': 'Training, nutrition, and wellbeing.', 'Relationships': 'Dating, friendship, and social life.', 'Off Topic': 'Everything else worth discussing.' };
const avatarIcons = { monogram: '', moon: '☾', flame: '♨', rose: '✿', mirror: '◈', star: '✦', key: '⌘', eclipse: '◉' };

let db = null, user = null, profile = null, sessionStarted = false;
let activeCategory = 'All', allThreads = [], currentThread = null, authMode = 'login', visibleCount = PAGE_SIZE;
let reputationById = {}, savedThreadIds = new Set();
// Counters used to ignore replies from older, slower requests.
let feedRequest = 0, threadRequest = 0, membersRequest = 0;

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const loading = text => `<div class="loading">${esc(text)}</div>`;
const skeleton = rows => '<div class="skeleton" aria-label="Loading"><i></i><i></i><i></i></div>'.repeat(rows);
const readStore = key => { try { return localStorage.getItem(key); } catch { return null; } };
const writeStore = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage blocked */ } };
const isStaff = () => STAFF.includes(profile?.role);

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function open(selector) {
  closeAll();
  const modal = $(selector);
  modal.classList.add('open');
  document.body.classList.add('modal-open');
  // Only jump into a text field on devices with a mouse, so phones don't pop the keyboard.
  const target = matchMedia('(pointer:fine)').matches ? modal.querySelector('input:not([type=file]):not(:disabled),textarea') : null;
  requestAnimationFrame(() => (target || modal.querySelector('.x'))?.focus({ preventScroll: true }));
}
function closeAll() {
  $$('.modal.open').forEach(m => m.classList.remove('open'));
  document.body.classList.remove('modal-open');
}
const isOpen = selector => $(selector).classList.contains('open');

function showMessage(selector, error, ok = false) {
  const el = $(selector);
  el.textContent = error?.message || String(error);
  el.classList.toggle('success', ok);
}

// Runs an action once: blocks double clicks and shows a spinner on the button.
async function busy(button, action) {
  if (button?.disabled) return;
  if (button) { button.disabled = true; button.classList.add('is-busy'); }
  try {
    await action();
  } catch (error) {
    console.error(error);
    toast('Something went wrong. Check your connection and try again.');
  } finally {
    if (button) { button.disabled = false; button.classList.remove('is-busy'); }
  }
}

/* ---------- member display ---------- */
function roleKey(role) { return STAFF.includes(role) ? role : 'member'; }
function roleLabel(role) { return { owner: 'Owner', admin: 'Admin', moderator: 'Moderator' }[role] || 'Member'; }
function roleBadge(role) { const key = roleKey(role); return `<span class="role-chip role-${key}">${esc(roleLabel(key))}</span>`; }
function initials(p) { return (p?.display_name || p?.username || '?').slice(0, 2).toUpperCase(); }
function repFor(id) { return reputationById[id] || { reputation: 0, tier: 'Newcomer' }; }

function avatarMarkup(p, extra = '') {
  const kind = Object.hasOwn(avatarIcons, p?.avatar_style) ? p.avatar_style : 'monogram';
  const img = p?.avatar_path && db ? db.storage.from('afterhours-profile-pics-v1').getPublicUrl(p.avatar_path).data.publicUrl : null;
  return `<span class="avatar avatar-${kind} avatar-frame-${roleKey(p?.role)} ${extra}" aria-label="${esc(p?.display_name || 'Member')} avatar">${img ? `<img src="${esc(img)}" alt="" width="64" height="64" loading="lazy" decoding="async">` : esc(avatarIcons[kind] || initials(p))}</span>`;
}
function nameMarkup(p) {
  const tier = repFor(p?.id).tier.toLowerCase();
  return `<strong class="member-name role-${roleKey(p?.role)} tier-${esc(tier)}" data-tier="${esc(p?.id)}">${esc(p?.display_name || p?.username || 'Member')}</strong>${roleBadge(p?.role)}${p?.flair ? `<span class="custom-flair">${esc(p.flair)}</span>` : ''}`;
}
function repMarkup(id) {
  const score = repFor(id);
  return `<span class="rep-label" data-rep="${esc(id)}">${score.reputation} rep · ${esc(score.tier)}</span>`;
}

// Fetches reputation and updates what is already on screen, without redrawing lists.
async function loadReputation(ids) {
  if (!ids.length) return;
  const { data, error } = await db.from('member_reputation').select('id,reputation,tier').in('id', ids);
  if (error) return;
  for (const row of data || []) {
    reputationById[row.id] = row;
    $$(`[data-rep="${row.id}"]`).forEach(el => { el.textContent = `${row.reputation} rep · ${row.tier}`; });
    $$(`[data-tier="${row.id}"]`).forEach(el => {
      [...el.classList].filter(c => c.startsWith('tier-')).forEach(c => el.classList.remove(c));
      el.classList.add(`tier-${row.tier.toLowerCase()}`);
    });
  }
}

/* ---------- theme ---------- */
function applyTheme(theme, save = true) {
  const selected = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = selected;
  $('#theme-toggle').textContent = selected === 'dark' ? 'Light mode' : 'Dark mode';
  $('#theme-toggle').setAttribute('aria-pressed', String(selected === 'light'));
  $('meta[name="theme-color"]')?.setAttribute('content', selected === 'light' ? '#e8e4da' : '#111315');
  if (save) writeStore('afterhours-theme', selected);
}

/* ---------- session ---------- */
function renderIdentity() {
  $('#identity').innerHTML = user
    ? `<button class="button subtle account-trigger" id="profile-open">${avatarMarkup(profile, 'avatar-small')}<span>${esc(profile?.display_name || profile?.username || 'Account')} <small>${esc(roleLabel(profile?.role))}</small></span></button><button class="button red" id="messages-open">Inbox</button>`
    : '<button class="button subtle" id="login-open">Sign in</button><button class="button red" id="register-open">Join</button>';
  $('#account-card').hidden = Boolean(user);
  $('#admin-link').hidden = !(user && isStaff());
}

// The single place that reacts to sign in / sign out. Token refreshes are ignored.
async function syncSession(nextUser) {
  if (sessionStarted && nextUser?.id === user?.id) return;
  sessionStarted = true;
  user = nextUser;
  profile = null;
  currentThread = null;
  threadRequest++;
  savedThreadIds = new Set();
  // Never leave one account's private data on screen for the next.
  ['#inbox', '#admin-content', '#thread-detail', '#saved-threads', '#profile-summary'].forEach(s => { $(s).innerHTML = ''; });
  $('#message-form').reset();
  closeAll();
  renderIdentity();
  await Promise.all([user ? loadProfile() : null, loadThreads()]);
  loadMembers();
}

async function loadProfile() {
  const id = user.id;
  const { data, error } = await db.from('profiles').select('*').eq('id', id).single();
  if (user?.id !== id) return;
  if (error) { toast('Could not load your account.'); return; }
  profile = data;
  renderIdentity();
  loadReputation([id]);
}

/* ---------- feed ---------- */
function likeLabel(t) {
  const liked = t.likes?.some(l => l.user_id === user?.id);
  return `${liked ? '♥' : '♡'} ${t.likes?.length || 0} LIKE`;
}
function actionButtons(t) {
  const liked = t.likes?.some(l => l.user_id === user?.id);
  const saved = savedThreadIds.has(t.id);
  return `<button data-like="${t.id}" class="${liked ? 'is-on' : ''}">${likeLabel(t)}</button><button data-save="${t.id}" class="${saved ? 'is-on' : ''}">${saved ? 'SAVED' : 'SAVE'}</button><button data-report="${t.id}">REPORT</button>`;
}
function threadCard(t) {
  return `<article class="thread">${avatarMarkup(t.author)}<div><h3><button class="title-link" data-thread="${t.id}">${esc(t.title)}</button></h3><div class="meta">${nameMarkup(t.author)}<span>@${esc(t.author?.username || 'member')}</span>${repMarkup(t.author?.id)}<span>${new Date(t.created_at).toLocaleDateString()}</span><span>${esc(t.category)}</span>${t.pinned ? '<span class="pinned-label">PINNED</span>' : ''}</div><p class="excerpt">${esc(t.body.slice(0, 280))}</p><div class="thread-actions"><button data-thread="${t.id}">OPEN DISCUSSION</button>${user ? actionButtons(t) : `<span>♡ ${t.likes?.length || 0} LIKES</span>`}</div></div><div class="thread-stats">${t.reply_count} REPLIES</div></article>`;
}

function filteredThreads() {
  const q = $('#search').value.trim().toLowerCase();
  let list = allThreads;
  if (activeCategory !== 'All') list = list.filter(t => t.category === activeCategory);
  if (q) list = list.filter(t => `${t.title} ${t.body} ${t.author?.username || ''}`.toLowerCase().includes(q));
  if ($('#sort').value === 'popular') list = [...list].sort((a, b) => (b.likes?.length || 0) - (a.likes?.length || 0));
  return list;
}
function renderFeed(animate = true) {
  const list = filteredThreads();
  const host = $('#feed-list');
  host.classList.toggle('animate', animate);
  if (!list.length) {
    host.innerHTML = loading($('#search').value.trim() ? 'No matching discussions.' : 'No discussions yet. Start one.');
    return;
  }
  host.innerHTML = list.slice(0, visibleCount).map(threadCard).join('')
    + (list.length > visibleCount ? '<button class="button load-more" data-more>Show more discussions</button>' : '');
}
function resetFeed() { visibleCount = PAGE_SIZE; renderFeed(); }

function newestFirst() { return [...allThreads].sort((a, b) => b.created_at.localeCompare(a.created_at)); }
function renderBoards() {
  const newest = newestFirst();
  $('#board-list').innerHTML = categories.slice(1).map(c => {
    const list = newest.filter(t => t.category === c), latest = list[0];
    return `<button class="board-row" data-board-category="${esc(c)}"><span class="board-mark">${esc(c.slice(0, 1))}</span><span class="board-info"><strong>${esc(c)}</strong><small>${esc(categoryDescriptions[c])}</small></span><span class="board-latest">${latest ? `<strong>${esc(latest.title)}</strong><small>by ${esc(latest.author?.display_name || latest.author?.username || 'Member')} · ${new Date(latest.created_at).toLocaleDateString()}</small>` : '<small>No discussions yet</small>'}</span><span class="board-count">${list.length}<small>threads</small></span></button>`;
  }).join('');
}
function renderLatest() {
  const list = newestFirst().slice(0, 5);
  $('#latest-list').innerHTML = list.length
    ? list.map(t => `<button class="latest-item" data-thread="${t.id}"><strong>${esc(t.title)}</strong><small>@${esc(t.author?.username || 'member')} · ${esc(t.category)}</small></button>`).join('')
    : '<span class="loading">No discussions yet.</span>';
}

async function loadThreads() {
  const request = ++feedRequest;
  const firstLoad = !allThreads.length;
  const { data, error, count } = await db.from('discussions')
    .select(`*,author:profiles!discussions_author_id_fkey(${AUTHOR}),likes(user_id),reply_count:replies(count)`, { count: 'exact' })
    .order('pinned', { ascending: false }).order('created_at', { ascending: false }).limit(100);
  if (request !== feedRequest) return;
  if (error) {
    $('#feed-list').innerHTML = '<div class="loading">The forum is temporarily unavailable.<br><button class="button" data-retry>Try again</button></div>';
    return;
  }
  allThreads = (data || []).map(t => ({ ...t, reply_count: t.reply_count?.[0]?.count || 0 }));
  $('#thread-count').textContent = count ?? allThreads.length;
  // Show the posts straight away; reputation and saved state fill in after.
  renderFeed(firstLoad);
  renderBoards();
  renderLatest();
  loadReputation([...new Set(allThreads.map(t => t.author?.id).filter(Boolean))]);
  loadSavedState(request);
}
async function loadSavedState(request) {
  if (!user || !allThreads.length) return;
  const { data, error } = await db.from('saved_discussions').select('discussion_id').eq('user_id', user.id).in('discussion_id', allThreads.map(t => t.id));
  if (error || request !== feedRequest) return;
  savedThreadIds = new Set((data || []).map(row => row.discussion_id));
  savedThreadIds.forEach(paintSaved);
}

async function loadMembers() {
  const request = ++membersRequest;
  const { data, error, count } = await db.from('profiles').select('id,username,display_name,bio,flair,role,avatar_style,avatar_path', { count: 'exact' }).order('created_at', { ascending: false }).limit(30);
  if (request !== membersRequest) return;
  $('#member-count').textContent = error ? '—' : count;
  if (error) { $('#members-list').textContent = 'Member directory is temporarily unavailable.'; return; }
  $('#members-list').innerHTML = data.map(p => `<div class="member-pill">${avatarMarkup(p)}<span>${nameMarkup(p)}<br><span class="member-handle">@${esc(p.username)}</span><br>${repMarkup(p.id)}${p.bio ? `<small class="member-bio">${esc(p.bio)}</small>` : ''}</span>${user && p.id !== user.id ? `<button class="text-button" data-message-user="${esc(p.username)}">Message</button>` : ''}</div>`).join('');
  loadReputation(data.map(p => p.id));
}

/* ---------- single discussion ---------- */
function threadDetail(t) {
  const replies = t.replies || [];
  return `<span class="eyebrow">${esc(t.category)} ${t.locked ? '· LOCKED' : ''}</span><h2>${esc(t.title)}</h2><div class="author-line">${avatarMarkup(t.author)}<div>${nameMarkup(t.author)}<div class="meta"><span>@${esc(t.author?.username || 'member')}</span>${repMarkup(t.author?.id)}<span>${new Date(t.created_at).toLocaleString()}</span></div></div></div><p class="excerpt thread-body">${esc(t.body)}</p>${user ? `<div class="thread-actions">${actionButtons(t)}${isStaff() ? `<button data-state="${t.id}" data-pinned="${!t.pinned}" data-locked="${t.locked}">${t.pinned ? 'UNPIN' : 'PIN'}</button><button data-state="${t.id}" data-pinned="${t.pinned}" data-locked="${!t.locked}">${t.locked ? 'UNLOCK' : 'LOCK'}</button><button data-delete="${t.id}">DELETE THREAD</button>` : ''}</div>` : ''}<h3 class="reply-heading">Replies (${replies.length})</h3>${replies.map(r => `<div class="reply"><div class="author-line">${avatarMarkup(r.author, 'avatar-small')}<div>${nameMarkup(r.author)}<div class="meta"><span>@${esc(r.author?.username || 'member')}</span><span>${new Date(r.created_at).toLocaleString()}</span></div></div></div><p>${esc(r.body)}</p>${user ? `<button class="text-button" data-report-reply="${r.id}">Report reply</button>` : ''}</div>`).join('')}${user && !t.locked ? '<form class="reply-form" id="reply-form"><label>Your reply<textarea id="reply-body" rows="4" maxlength="6000" required></textarea></label><button class="button red">Post reply</button></form>' : ''}${!user ? '<button class="button red wide" data-auth="login">Sign in to reply</button>' : ''}`;
}

async function showThread(id) {
  if (!db) return;
  const request = ++threadRequest;
  const refreshing = currentThread?.id === id && isOpen('#thread-modal');
  if (!refreshing) {
    // Open instantly with a placeholder instead of waiting for the network.
    currentThread = null;
    $('#thread-detail').innerHTML = skeleton(3);
    open('#thread-modal');
  }
  const { data, error } = await db.from('discussions')
    .select(`*,author:profiles!discussions_author_id_fkey(${AUTHOR}),likes(user_id),replies(*,author:profiles!replies_author_id_fkey(${AUTHOR}))`)
    .eq('id', id).order('created_at', { referencedTable: 'replies' }).single();
  if (request !== threadRequest || !isOpen('#thread-modal')) return;
  if (error) { toast('Could not open this discussion.'); if (!refreshing) closeAll(); return; }
  currentThread = data;
  const draft = refreshing ? $('#reply-body')?.value : '';
  $('#thread-detail').innerHTML = threadDetail(data);
  if (draft && $('#reply-body')) $('#reply-body').value = draft;
  loadReputation([data.author?.id].filter(Boolean));
}

/* ---------- likes and saves (screen updates first, server second) ---------- */
function copiesOf(id) {
  return [allThreads.find(t => t.id === id), currentThread?.id === id ? currentThread : null].filter(Boolean);
}
function paintLike(id) {
  const t = copiesOf(id)[0];
  if (!t) return;
  const liked = t.likes.some(l => l.user_id === user?.id);
  $$(`[data-like="${id}"]`).forEach(b => { b.textContent = likeLabel(t); b.classList.toggle('is-on', liked); });
}
function paintSaved(id) {
  const saved = savedThreadIds.has(id);
  $$(`[data-save="${id}"]`).forEach(b => { b.textContent = saved ? 'SAVED' : 'SAVE'; b.classList.toggle('is-on', saved); });
}
function setLiked(id, userId, liked) {
  copiesOf(id).forEach(t => {
    t.likes = t.likes.filter(l => l.user_id !== userId);
    if (liked) t.likes.push({ user_id: userId });
  });
  paintLike(id);
}

async function toggleLike(id) {
  if (!user) { openAuth('login'); return; }
  const userId = user.id;
  const was = copiesOf(id)[0]?.likes.some(l => l.user_id === userId) || false;
  setLiked(id, userId, !was);
  const { error } = was
    ? await db.from('likes').delete().eq('discussion_id', id).eq('user_id', userId)
    : await db.from('likes').insert({ discussion_id: id, user_id: userId });
  if (error) { setLiked(id, userId, was); toast('Could not update your like.'); }
}

async function toggleSaved(id) {
  if (!user) { openAuth('login'); return; }
  const was = savedThreadIds.has(id);
  const set = on => { if (on) savedThreadIds.add(id); else savedThreadIds.delete(id); paintSaved(id); };
  set(!was);
  const { error } = was
    ? await db.from('saved_discussions').delete().eq('discussion_id', id).eq('user_id', user.id)
    : await db.from('saved_discussions').insert({ discussion_id: id, user_id: user.id });
  if (error) { set(was); toast('Could not update saved discussions.'); return; }
  toast(was ? 'Removed from saved discussions.' : 'Saved for later.');
}

/* ---------- sign in / sign up ---------- */
function openAuth(mode) {
  authMode = mode;
  const signup = mode === 'signup';
  $('#username-wrap').hidden = !signup;
  $('#name-wrap').hidden = !signup;
  // Disabled fields are skipped by form validation, so hidden fields can't block sign in.
  $('#username').disabled = !signup;
  $('#username').required = signup;
  $('#password').autocomplete = signup ? 'new-password' : 'current-password';
  $('#auth-title').textContent = signup ? 'Join the community.' : 'Welcome back.';
  $('#auth-submit').textContent = signup ? 'Create account' : 'Sign in';
  $('#auth-switch').textContent = signup ? 'Already have an account? Sign in' : 'Need an account? Join AFTERHOURS';
  showMessage('#auth-error', '');
  open('#auth-modal');
}

async function submitAuth(event) {
  event.preventDefault();
  if (!db) { showMessage('#auth-error', 'Still connecting. Try again in a moment.'); return; }
  await busy($('#auth-submit'), async () => {
    showMessage('#auth-error', '');
    const signup = authMode === 'signup';
    const username = $('#username').value.trim().toLowerCase();
    const email = $('#email').value.trim(), password = $('#password').value;
    const { data, error } = signup
      ? await db.auth.signUp({ email, password, options: { data: { username, display_name: $('#display-name').value.trim() || username } } })
      : await db.auth.signInWithPassword({ email, password });
    if (error) { showMessage('#auth-error', error); return; }
    if (signup && !data.session) { showMessage('#auth-error', 'Check your email to confirm your account, then sign in.', true); return; }
    $('#auth-form').reset();
    closeAll();
    toast(signup ? 'Welcome to AFTERHOURS.' : 'Signed in.');
  });
}

/* ---------- account ---------- */
async function loadSavedThreads() {
  $('#saved-threads').innerHTML = '<span class="member-handle">Loading saved discussions…</span>';
  const { data, error } = await db.from('saved_discussions').select('discussion_id,created_at,discussion:discussions(id,title,category)').eq('user_id', user.id).order('created_at', { ascending: false }).limit(20);
  const rows = (data || []).filter(x => x.discussion);
  $('#saved-threads').innerHTML = error
    ? '<span class="member-handle">Saved discussions could not be loaded.</span>'
    : rows.length
      ? rows.map(x => `<button class="saved-thread" data-thread="${x.discussion.id}"><strong>${esc(x.discussion.title)}</strong><small>${esc(x.discussion.category)}</small></button>`).join('')
      : '<span class="member-handle">No saved discussions yet.</span>';
}

function openAccountCenter() {
  if (!user || !profile) { toast('Your account is still loading.'); return; }
  $('#profile-display-name').value = profile.display_name || '';
  $('#profile-bio').value = profile.bio || '';
  $('#profile-flair').value = profile.flair || '';
  $('#profile-avatar').value = profile.avatar_path ? 'custom' : profile.avatar_style || 'monogram';
  $('#profile-avatar-file').value = '';
  $('#profile-theme').value = document.documentElement.dataset.theme || 'dark';
  const score = repFor(user.id);
  $('#profile-summary').innerHTML = `${avatarMarkup(profile, 'avatar-large')}<div>${nameMarkup(profile)}<div class="member-handle">@${esc(profile.username)}</div><div class="rep-label">${score.reputation} reputation · ${esc(score.tier)}</div></div>`;
  showMessage('#profile-error', '');
  loadSavedThreads();
  open('#profile-modal');
}

async function imageBlob(file) {
  if (!['image/png', 'image/jpeg'].includes(file.type)) throw new Error('Choose a PNG or JPG image.');
  if (file.size > 2 * 1024 * 1024) throw new Error('Choose an image under 2 MB.');
  const bitmap = await createImageBitmap(file);
  if (bitmap.width * bitmap.height > 20000000) { bitmap.close(); throw new Error('That image is too large to process. Choose a smaller picture.'); }
  const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d', { alpha: file.type === 'image/png' }).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not process this picture.')), file.type, file.type === 'image/jpeg' ? .85 : undefined));
}

async function uploadAvatar(file) {
  const blob = await imageBlob(file);
  const path = `${user.id}/${crypto.randomUUID()}.${file.type === 'image/png' ? 'png' : 'jpg'}`;
  const { error } = await db.storage.from('afterhours-profile-pics-v1').upload(path, blob, { contentType: file.type, cacheControl: '31536000', upsert: false });
  if (error) throw error;
  return path;
}

async function saveProfile(event) {
  event.preventDefault();
  await busy(event.submitter, async () => {
    showMessage('#profile-error', '');
    const bucket = () => db.storage.from('afterhours-profile-pics-v1');
    const oldPath = profile.avatar_path || null;
    const file = $('#profile-avatar-file').files[0], style = $('#profile-avatar').value;
    let newPath = null;
    try {
      if (file) newPath = await uploadAvatar(file);
      else if (style === 'custom' && !oldPath) throw new Error('Choose a PNG or JPG file for your profile picture.');
      const updates = { display_name: $('#profile-display-name').value.trim(), bio: $('#profile-bio').value.trim(), flair: $('#profile-flair').value.trim() || null, avatar_style: file ? 'custom' : style, avatar_path: file ? newPath : style === 'custom' ? oldPath : null };
      const { data, error } = await db.from('profiles').update(updates).eq('id', user.id).select('*').single();
      if (error) throw error;
      profile = data;
      applyTheme($('#profile-theme').value);
      closeAll();
      renderIdentity();
      toast('Account saved.');
      if (oldPath && oldPath !== data.avatar_path) await bucket().remove([oldPath]);
      loadThreads();
      loadMembers();
    } catch (error) {
      if (newPath && profile?.avatar_path !== newPath) await bucket().remove([newPath]);
      showMessage('#profile-error', error);
    }
  });
}

/* ---------- reports, messages, moderation ---------- */
async function report(type, id) {
  if (!user) { openAuth('login'); return; }
  const reason = prompt('Briefly tell the moderators what needs attention:')?.trim();
  if (!reason) return;
  const row = { reporter_id: user.id, reason };
  row[type === 'reply' ? 'reply_id' : 'discussion_id'] = id;
  const { error } = await db.from('reports').insert(row);
  toast(error?.message || 'Report sent to moderators.');
}

function openInbox(toUser) {
  if (!user) { openAuth('login'); return; }
  if (toUser) $('#to-user').value = toUser;
  showMessage('#message-error', '');
  open('#messages-modal');
  loadInbox();
}
async function loadInbox() {
  const id = user.id;
  if (!$('#inbox').childElementCount) $('#inbox').innerHTML = skeleton(2);
  const { data, error } = await db.from('messages').select('*,sender:profiles!messages_sender_id_fkey(username,display_name),recipient:profiles!messages_recipient_id_fkey(username,display_name)').or(`sender_id.eq.${id},recipient_id.eq.${id}`).order('created_at', { ascending: false }).limit(80);
  if (user?.id !== id) return;
  $('#inbox').innerHTML = error
    ? `<p class="error">${esc(error.message)}</p>`
    : data.length
      ? data.map(m => `<div class="inbox-item"><strong>${m.sender_id === id ? 'To' : 'From'} @${esc((m.sender_id === id ? m.recipient : m.sender)?.username || 'member')}</strong><br>${esc(m.body)}<br><span class="member-handle">${new Date(m.created_at).toLocaleString()}</span></div>`).join('')
      : '<p class="loading">No messages yet.</p>';
}
async function sendMessage(event) {
  event.preventDefault();
  await busy(event.submitter, async () => {
    const body = $('#message-text').value.trim();
    if (!body) return;
    const { data: target, error: findError } = await db.from('profiles').select('id').eq('username', $('#to-user').value.trim().replace(/^@/, '').toLowerCase()).single();
    if (findError) { showMessage('#message-error', 'Could not find that member.'); return; }
    const { error } = await db.from('messages').insert({ sender_id: user.id, recipient_id: target.id, body });
    if (error) { showMessage('#message-error', error); return; }
    $('#message-text').value = '';
    showMessage('#message-error', 'Message sent.', true);
    loadInbox();
  });
}

async function adminLoad() {
  if (!$('#admin-content').childElementCount) $('#admin-content').innerHTML = skeleton(3);
  const [reportResult, peopleResult] = await Promise.all([
    db.from('reports').select('*,reporter:profiles!reports_reporter_id_fkey(username),discussions(title),replies(body)').eq('status', 'open').order('created_at'),
    db.from('profiles').select('id,username,display_name,role').order('created_at', { ascending: false }).limit(50)
  ]);
  if (!user) return;
  if (reportResult.error || peopleResult.error) { $('#admin-content').innerHTML = '<p class="error">Could not load the moderation desk.</p>'; return; }
  const reports = reportResult.data || [], people = peopleResult.data || [];
  $('#admin-content').innerHTML = `<h3>Open reports (${reports.length})</h3>${reports.map(r => `<div class="admin-row"><span>@${esc(r.reporter?.username)} · ${esc(r.reason)} · ${esc(r.discussions?.title || r.replies?.body || '')}</span><span><button class="button" data-resolve="${r.id}" data-status="resolved">Resolve</button> <button class="button" data-resolve="${r.id}" data-status="dismissed">Dismiss</button></span></div>`).join('') || '<p class="loading">No open reports.</p>'}<h3 class="admin-heading">Members</h3>${people.map(p => `<div class="admin-row"><span>@${esc(p.username)} · ${esc(p.display_name)} · ${esc(roleLabel(p.role))}</span>${p.id !== user.id && ['owner', 'admin'].includes(profile?.role) ? `<span><select data-role="${p.id}"><option value="member" ${p.role === 'member' ? 'selected' : ''}>Member</option><option value="moderator" ${p.role === 'moderator' ? 'selected' : ''}>Moderator</option></select> <button class="button" data-remove-member="${p.id}">Remove</button></span>` : ''}</div>`).join('')}`;
}

/* ---------- events ---------- */
function selectCategory(category) {
  activeCategory = category;
  $$('.chip').forEach(chip => chip.classList.toggle('active', chip.dataset.category === category));
  resetFeed();
}

async function handleClick(e) {
  const hit = selector => e.target.closest(selector);
  let el;
  if (hit('#theme-toggle')) { applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); return; }
  if (hit('[data-close]') || e.target.classList.contains('modal')) { closeAll(); return; }
  if (hit('#login-open')) { openAuth('login'); return; }
  if (hit('#register-open,#side-join')) { openAuth('signup'); return; }
  if ((el = hit('[data-auth]'))) { openAuth(el.dataset.auth); return; }
  if (hit('#auth-switch')) { openAuth(authMode === 'login' ? 'signup' : 'login'); return; }
  if (hit('#start-topic')) { if (user) open('#compose-modal'); else openAuth('login'); return; }
  if ((el = hit('[data-category]'))) { selectCategory(el.dataset.category); return; }
  if ((el = hit('[data-board-category]'))) { selectCategory(el.dataset.boardCategory); $('#discussions').scrollIntoView({ block: 'start' }); return; }
  if (hit('#messages-nav')) { e.preventDefault(); openInbox(); return; }
  if (hit('[data-more]')) {
    const shown = visibleCount;
    visibleCount += PAGE_SIZE;
    $('[data-more]').remove();
    const list = filteredThreads();
    $('#feed-list').insertAdjacentHTML('beforeend', list.slice(shown, visibleCount).map(threadCard).join('')
      + (list.length > visibleCount ? '<button class="button load-more" data-more>Show more discussions</button>' : ''));
    return;
  }

  // Everything below talks to the server.
  if (!db) return;
  if ((el = hit('[data-retry]'))) { await busy(el, loadThreads); return; }
  if ((el = hit('[data-save]'))) { await busy(el, () => toggleSaved(el.dataset.save)); return; }
  if ((el = hit('[data-like]'))) { await busy(el, () => toggleLike(el.dataset.like)); return; }
  if ((el = hit('[data-thread]'))) { await showThread(el.dataset.thread); return; }
  if ((el = hit('[data-report]'))) { await busy(el, () => report('discussion', el.dataset.report)); return; }
  if ((el = hit('[data-report-reply]'))) { await busy(el, () => report('reply', el.dataset.reportReply)); return; }
  if ((el = hit('#messages-open,[data-message-user]'))) { openInbox(el.dataset.messageUser); return; }
  if (hit('#profile-open')) { openAccountCenter(); return; }
  if ((el = hit('#signout-button'))) {
    await busy(el, async () => {
      const { error } = await db.auth.signOut();
      toast(error ? 'Could not sign out.' : 'Signed out.');
    });
    return;
  }
  if ((el = hit('[data-state]'))) {
    await busy(el, async () => {
      const { state, pinned, locked } = el.dataset;
      const { error } = await db.rpc('set_discussion_state', { target: state, is_pinned: pinned === 'true', is_locked: locked === 'true' });
      toast(error?.message || 'Discussion updated.');
      await showThread(state);
      loadThreads();
    });
    return;
  }
  if ((el = hit('[data-delete]'))) {
    if (!confirm('Delete this discussion and its replies?')) return;
    await busy(el, async () => {
      const { error } = await db.from('discussions').delete().eq('id', el.dataset.delete);
      if (error) { toast(error.message); return; }
      toast('Discussion deleted.');
      closeAll();
      loadThreads();
    });
    return;
  }
  if ((el = hit('[data-remove-member]'))) {
    if (!confirm('Remove this member and their content?')) return;
    await busy(el, async () => {
      const { error } = await db.rpc('remove_member', { target: el.dataset.removeMember });
      toast(error?.message || 'Member removed.');
      await adminLoad();
      loadThreads();
      loadMembers();
    });
    return;
  }
  if ((el = hit('[data-resolve]'))) {
    await busy(el, async () => {
      const { error } = await db.rpc('resolve_report', { target: el.dataset.resolve, new_status: el.dataset.status });
      toast(error?.message || 'Report updated.');
      await adminLoad();
    });
    return;
  }
  if (hit('#admin-link')) { e.preventDefault(); open('#admin-modal'); adminLoad(); }
}

async function handleSubmit(e) {
  if (e.target.id === 'compose-form') {
    e.preventDefault();
    const form = e.target;
    await busy(e.submitter, async () => {
      showMessage('#compose-error', '');
      const title = $('#post-title').value.trim(), body = $('#post-body').value.trim();
      if (!title || !body) { showMessage('#compose-error', 'Add a title and some text.'); return; }
      const { error } = await db.from('discussions').insert({ author_id: user.id, title, body, category: $('#post-category').value });
      if (error) { showMessage('#compose-error', error); return; }
      form.reset();
      closeAll();
      toast('Discussion published.');
      await loadThreads();
    });
  }
  if (e.target.id === 'reply-form') {
    e.preventDefault();
    const id = currentThread?.id;
    await busy(e.submitter, async () => {
      const body = $('#reply-body').value.trim();
      if (!id || !body) return;
      const { error } = await db.from('replies').insert({ discussion_id: id, author_id: user.id, body });
      if (error) { toast(error.message); return; }
      $('#reply-body').value = '';
      toast('Reply posted.');
      await showThread(id);
      loadThreads();
    });
  }
}

function setup() {
  applyTheme(readStore('afterhours-theme') || 'dark', false);
  $('#categories').innerHTML = categories.map(c => `<button class="chip ${c === 'All' ? 'active' : ''}" data-category="${esc(c)}">${esc(c)}</button>`).join('');
  $('#post-category').innerHTML = categories.slice(1).map(c => `<option>${esc(c)}</option>`).join('');

  document.addEventListener('click', handleClick);
  document.addEventListener('submit', handleSubmit);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });
  $('#auth-form').addEventListener('submit', submitAuth);
  $('#profile-form').addEventListener('submit', saveProfile);
  $('#message-form').addEventListener('submit', sendMessage);
  $('#profile-avatar-file').addEventListener('change', e => { if (e.target.files[0]) $('#profile-avatar').value = 'custom'; });

  let searchTimer;
  $('#search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(resetFeed, 150); });
  $('#sort').addEventListener('change', resetFeed);

  $('#admin-content').addEventListener('change', async e => {
    if (!e.target.matches('[data-role]')) return;
    const { error } = await db.rpc('set_member_role', { target: e.target.dataset.role, new_role: e.target.value });
    toast(error?.message || 'Role updated.');
    adminLoad();
  });
}

async function start() {
  setup(); // the page is usable before the Supabase library has downloaded
  try {
    const { createClient } = await import(SUPABASE_JS);
    db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { flowType: 'pkce', autoRefreshToken: true, persistSession: true, detectSessionInUrl: true } });
  } catch (error) {
    console.error(error);
    $('#feed-list').innerHTML = loading('Could not connect. Check your internet and reload the page.');
    return;
  }
  // setTimeout: calling Supabase directly inside this callback can freeze the client.
  db.auth.onAuthStateChange((_event, session) => setTimeout(() => syncSession(session?.user || null), 0));
}

start();
