const ARTICLE_PAGE_SIZE = 30;
const FOREGROUND_SYNC_POLL_INTERVAL_MS = 3_000;
const BACKGROUND_SYNC_POLL_INTERVAL_MS = 15 * 60_000;
const DEFAULT_TITLE = 'feedss';
const STATIC_FAVICON = '/static/favicon.svg';
const NARROW_READER = window.matchMedia('(max-width: 760px)');
const READING_PANEL_MIN = 25;
const READING_PANEL_MAX = 75;
const HN_ITEM_API = 'https://hacker-news.firebaseio.com/v0/item/';
const HN_COMMENT_LIMIT = 60;
const HN_COMMENT_TAGS = new Set(['a', 'b', 'blockquote', 'br', 'code', 'em', 'i', 'p', 'pre', 'strong']);
const SELECTED_GROUP_STORAGE_KEY = `feedss:selected-group:${document.body.dataset.userId || 'unknown'}`;

function storedGroupID() {
	try {
		const groupID = Number(localStorage.getItem(SELECTED_GROUP_STORAGE_KEY));
		return Number.isSafeInteger(groupID) && groupID > 0 ? groupID : null;
	} catch {
		return null;
	}
}

function rememberGroup(groupID) {
	if (!Number.isSafeInteger(groupID) || groupID <= 0) return;
	try {
		localStorage.setItem(SELECTED_GROUP_STORAGE_KEY, String(groupID));
	} catch {
		// Browser storage may be unavailable; group selection should still work.
	}
}

const state = {
  groups: [],
  feeds: [],
  articles: [],
	articleTotal: 0,
	articleOffset: 0,
	hasMoreArticles: false,
	hideReadArticles: false,
	articleSnapshotUnreadCount: 0,
	readThroughOrderIndex: null,
	readThroughID: null,
	articlesLoading: false,
	subscriptionMetadataLoading: false,
	syncLoading: false,
	syncRevision: 0,
  selectedGroupId: storedGroupID(),
	selectedFeedId: null,
  viewMode: 'group',
	searchQuery: '',
	searchFeedId: null,
	searchGroupId: null,
	defaultDisplayMode: 'headline',
	defaultSortOrder: 'desc',
	linkOpenTarget: 'tab',
	readingPanelLayout: 'right',
	readingPanelOpener: null,
	readingPanelSizes: { right: 50, bottom: 50 },
	releaseCheckEnabled: true,
	releaseCheckIncludePrereleases: false,
	selectedArticleIndex: -1,
  articleRequest: 0,
	expandedGroupIds: new Set(),
	expandedArticleIds: new Set(),
	feedPendingDeletion: null,
	feedDeletionReturnDialog: null,
	editingFeedId: null,
	editingGroupId: null,
	groupPendingDeletion: null,
	discoveredFeedURL: '',
};

if ('serviceWorker' in navigator) {
	window.addEventListener('load', () => {
		navigator.serviceWorker.register('/service-worker.js').catch(error => {
			console.warn('Service worker registration failed:', error);
		});
	});
}

const elements = {};
let syncPollTimer = null;
let statusTimer = null;
let readingPanelRequest = null;
const STATUS_DURATION_MS = 6_000;

function mobileMenuIsAvailable() {
	return NARROW_READER.matches;
}

function closeMobileMenus() {
	document.body.classList.remove('mobile-nav-open', 'mobile-actions-open', 'search-open');
	elements.mobileNavToggle?.setAttribute('aria-expanded', 'false');
	elements.mobileActionsToggle?.setAttribute('aria-expanded', 'false');
	elements.searchViewButton?.setAttribute('aria-expanded', 'false');
}

function toggleMobileMenu(menu) {
	if (!mobileMenuIsAvailable()) return;
	const className = menu === 'nav' ? 'mobile-nav-open' : 'mobile-actions-open';
	const willOpen = !document.body.classList.contains(className);
	closeMobileMenus();
	if (!willOpen) return;
	document.body.classList.add(className);
	const toggle = menu === 'nav' ? elements.mobileNavToggle : elements.mobileActionsToggle;
	toggle?.setAttribute('aria-expanded', 'true');
	requestAnimationFrame(() => {
		if (menu === 'nav') {
			document.getElementById('mobile-nav-close')?.focus();
		} else {
			elements.appActions?.querySelector('button:not([hidden]), a:not([hidden])')?.focus();
		}
	});
}

function toggleSearch() {
	const willOpen = !document.body.classList.contains('search-open');
	closeMobileMenus();
	if (!willOpen) return;
	showSearch();
}

function showSearch() {
	closeMobileMenus();
	document.body.classList.add('search-open');
	elements.searchViewButton.setAttribute('aria-expanded', 'true');
	requestAnimationFrame(() => elements.articleSearch.select());
}

function openAddFeed() {
	closeMobileMenus();
	setFormError(elements.feedFormError);
	clearDiscoveredFeeds();
	elements.feedModal.showModal();
	elements.feedURL.focus();
}

function closeAddFeed() {
	elements.feedModal.close();
	clearDiscoveredFeeds();
	setFormError(elements.feedFormError);
}

function setStatus(message = '', type = 'info') {
  clearTimeout(statusTimer);
  elements.statusMessage.textContent = message;
  elements.status.className = `status${type === 'error' ? ' error' : ''}`;
  elements.status.hidden = !message;
  if (message) scheduleStatusDismissal();
}

function scheduleStatusDismissal() {
  clearTimeout(statusTimer);
  if (elements.status.hidden || elements.status.matches(':hover, :focus-within')) return;
  statusTimer = setTimeout(() => setStatus(), STATUS_DURATION_MS);
}

function setFormError(element, message = '') {
  element.textContent = message;
  element.hidden = !message;
}

async function request(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  if (response.redirected && new URL(response.url).pathname === '/login') {
    window.location.assign('/login');
    throw new Error('Your session has expired.');
  }
  if (!response.ok) {
    const detail = (await response.text()).trim();
    throw new Error(detail || `Request failed (${response.status})`);
  }
  return response;
}

async function fetchJson(url, options) {
  return (await request(url, options)).json();
}

async function loadSettings() {
  const settings = await fetchJson('/api/settings');
	applySettings(settings);
}

async function loadUsers() {
	if (!elements.userList) return;
	const users = await fetchJson('/api/users');
	elements.userList.replaceChildren();
	users.forEach(user => {
		const row = document.createElement('div');
		row.className = 'user-row';
		const name = document.createElement('span');
		name.textContent = user.username;
		const stateLabel = document.createElement('span');
		stateLabel.className = 'user-state';
		stateLabel.textContent = user.is_admin ? 'Administrator' : (user.must_change_password ? 'Temporary password' : 'Active');
		row.append(name, stateLabel);
		elements.userList.appendChild(row);
	});
}

async function addUserAccount() {
	setFormError(elements.newUserError);
	const username = elements.newUserUsername.value.trim();
	const temporaryPassword = elements.newUserPassword.value;
	if (!username || !temporaryPassword) {
		setFormError(elements.newUserError, 'Username and temporary password are required.');
		return;
	}
	elements.addUserAccount.disabled = true;
	try {
		await fetchJson('/api/users', {
			method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ username, temporary_password: temporaryPassword }),
		});
		elements.newUserUsername.value = '';
		elements.newUserPassword.value = '';
		await loadUsers();
		setStatus(`${username} can now sign in with their temporary password.`);
	} catch (error) {
		setFormError(elements.newUserError, error.message);
	} finally {
		elements.addUserAccount.disabled = false;
	}
}

async function openAccount() {
	setFormError(elements.accountError);
	elements.accountCurrentPassword.value = '';
	elements.accountNewPassword.value = '';
	elements.accountConfirmPassword.value = '';
	try {
		const account = await fetchJson('/api/account');
		elements.accountUsername.value = account.username || '';
		elements.accountModal.showModal();
		elements.accountUsername.focus();
	} catch (error) {
		setStatus(`Could not load account: ${error.message}`, 'error');
	}
}

async function saveAccount() {
	setFormError(elements.accountError);
	const username = elements.accountUsername.value.trim();
	const currentPassword = elements.accountCurrentPassword.value;
	const newPassword = elements.accountNewPassword.value;
	const confirmation = elements.accountConfirmPassword.value;
	if (newPassword !== confirmation) {
		setFormError(elements.accountError, 'New passwords do not match.');
		return;
	}
	elements.saveAccount.disabled = true;
	try {
		await fetchJson('/api/account', {
			method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				username, current_password: currentPassword, new_password: newPassword, confirm_password: confirmation,
			}),
		});
		elements.accountModal.close();
		setStatus('Account updated.');
	} catch (error) {
		setFormError(elements.accountError, error.message);
	} finally {
		elements.saveAccount.disabled = false;
	}
}

function applySettings(settings) {
	state.linkOpenTarget = settings.link_open_target === 'panel' ? 'panel' : 'tab';
	state.readingPanelLayout = settings.reading_panel_layout === 'bottom' ? 'bottom' : 'right';
	elements.settingsLinkTarget.value = state.linkOpenTarget;
	elements.settingsPanelLayout.value = state.readingPanelLayout;
	applyReadingPanelLayout();
	if (state.linkOpenTarget !== 'panel') closeReadingPanel(false);
	state.defaultDisplayMode = settings.default_display_mode || 'headline';
	state.defaultSortOrder = settings.default_sort_order || 'desc';
  elements.settingsRefresh.value = settings.refresh_interval_min ?? 15;
  elements.settingsMax.value = settings.max_articles_per_feed ?? 500;
  elements.settingsDisplay.value = settings.default_display_mode || 'headline';
  elements.settingsSort.value = settings.default_sort_order || 'desc';
  elements.settingsAuto.checked = Boolean(settings.auto_refresh_enabled);
	state.releaseCheckEnabled = Boolean(settings.release_check_enabled);
	state.releaseCheckIncludePrereleases = Boolean(settings.release_check_include_prereleases);
	elements.settingsReleaseCheck.checked = state.releaseCheckEnabled;
	elements.settingsReleaseChannel.value = state.releaseCheckIncludePrereleases ? 'prerelease' : 'stable';
}

async function loadGroups() {
  const data = await fetchJson('/api/groups');
  state.groups = Array.isArray(data) ? data : [];
  if (!state.groups.some(group => group.id === state.selectedGroupId)) {
    state.selectedGroupId = state.groups[0]?.id ?? null;
		if (state.selectedGroupId !== null) rememberGroup(state.selectedGroupId);
  }
	state.expandedGroupIds = new Set(
		[...state.expandedGroupIds].filter(id => state.groups.some(group => group.id === id)),
	);
	renderSubscriptions();
	updateBrowserUnreadBadge();
}

async function loadFeeds() {
  const data = await fetchJson('/api/feeds');
  state.feeds = Array.isArray(data) ? data : [];
  const visibleFeeds = getVisibleFeeds();
	if (state.viewMode === 'feed' && !visibleFeeds.some(feed => feed.id === state.selectedFeedId)) {
    state.selectedFeedId = visibleFeeds[0]?.id ?? null;
  }
	renderSubscriptions();
	if (state.viewMode === 'group' && state.selectedGroupId !== null) {
		const group = state.groups.find(item => item.id === state.selectedGroupId);
		await loadGroupArticles(state.selectedGroupId, { hideRead: sourceHasUnread(group) });
	} else if (state.selectedFeedId) {
		const feed = state.feeds.find(item => item.id === state.selectedFeedId);
		await loadArticles(state.selectedFeedId, { hideRead: sourceHasUnread(feed) });
	} else {
    state.articles = [];
	state.articleTotal = 0;
	state.articleOffset = 0;
    renderArticles();
  }
}

async function refreshSubscriptionMetadata() {
	if (state.subscriptionMetadataLoading) return false;
	state.subscriptionMetadataLoading = true;
	try {
		const [groups, feeds] = await Promise.all([
			fetchJson('/api/groups'),
			fetchJson('/api/feeds'),
		]);
		state.groups = Array.isArray(groups) ? groups : [];
		state.feeds = Array.isArray(feeds) ? feeds : [];
		const imageSizes = new Map(state.feeds.map(feed => [String(feed.id), feed.image_size]));
		elements.articlePane.querySelectorAll('.article[data-feed-id]').forEach(article => {
			article.dataset.imageSize = imageSizes.get(article.dataset.feedId) || 'standard';
		});
		state.expandedGroupIds = new Set(
			[...state.expandedGroupIds].filter(id => state.groups.some(group => group.id === id)),
		);
		renderSubscriptions();
		updateArticleControls();
		return true;
	} catch {
		// Background metadata polling should never interrupt reading.
		return false;
	} finally {
		state.subscriptionMetadataLoading = false;
	}
}

function applySyncedArticleStates(syncedArticles) {
	const syncedByID = new Map((Array.isArray(syncedArticles) ? syncedArticles : []).map(article => [Number(article.id), article]));
	for (const article of state.articles) {
		const synced = syncedByID.get(Number(article.id));
		if (!synced) continue;
		article.is_read = Boolean(synced.is_read);
		article.is_saved = Boolean(synced.is_saved);
		const articleElement = elements.articlePane.querySelector(`[data-article-id="${article.id}"]`);
		articleElement?.classList.toggle('read', article.is_read);
		articleElement?.classList.toggle('unread', !article.is_read);
		if (article.is_read) articleElement?.querySelector('.mark-read')?.remove();
		const saveButton = articleElement?.querySelector('.save-article');
		if (saveButton) {
			saveButton.classList.toggle('saved', article.is_saved);
			saveButton.textContent = article.is_saved ? '★' : '☆';
			saveButton.setAttribute('aria-label', `${article.is_saved ? 'Remove from saved' : 'Save'}: ${article.title || 'Untitled article'}`);
			saveButton.title = article.is_saved ? 'Remove from saved' : 'Save article';
		}
	}
	updateArticleControls();
}

async function establishSyncBaseline() {
	const data = await fetchJson('/api/sync');
	state.syncRevision = Math.max(0, Number(data?.revision) || 0);
}

async function synchronizeClient() {
	if (state.syncLoading) return;
	state.syncLoading = true;
	try {
		const articleIDs = state.articles.slice(0, 500).map(article => article.id).join(',');
		const query = new URLSearchParams({ since: String(state.syncRevision) });
		if (articleIDs) query.set('article_ids', articleIDs);
		const data = await fetchJson(`/api/sync?${query}`);
		if (data.articles_changed) applySyncedArticleStates(data.articles);
		if (data.subscriptions_changed && !await refreshSubscriptionMetadata()) return;
		if (data.articles_changed) {
			if (state.viewMode === 'unread') state.articleTotal = totalUnreadCount();
			if (state.viewMode === 'saved') state.articleTotal = Math.max(0, Number(data.saved_count) || 0);
			if (state.viewMode === 'recent') state.articleTotal = Math.max(0, Number(data.recently_read_count) || 0);
			updateArticleControls();
		}
		state.syncRevision = Math.max(state.syncRevision, Number(data.revision) || 0);
	} catch {
		// Synchronization retries on the next poll and never interrupts reading.
	} finally {
		state.syncLoading = false;
	}
}

function syncPollInterval(background = document.hidden || !document.hasFocus()) {
	return background
		? BACKGROUND_SYNC_POLL_INTERVAL_MS
		: FOREGROUND_SYNC_POLL_INTERVAL_MS;
}

function scheduleSyncPoll() {
	if (syncPollTimer !== null) window.clearTimeout(syncPollTimer);
	syncPollTimer = window.setTimeout(async () => {
		await synchronizeClient();
		scheduleSyncPoll();
	}, syncPollInterval());
}

function startSyncPolling() {
	const handleAttentionChange = () => {
		const focused = !document.hidden && document.hasFocus();
		scheduleSyncPoll();
		if (focused) void synchronizeClient();
	};
	scheduleSyncPoll();
	window.addEventListener('focus', handleAttentionChange);
	window.addEventListener('blur', scheduleSyncPoll);
	document.addEventListener('visibilitychange', handleAttentionChange);
}

function captureArticleSnapshot(data, articles, source, hideRead) {
	const explicitOrder = Number(data?.read_through_order_index);
	const explicitID = Number(data?.read_through_id);
	let boundary = Number.isFinite(explicitOrder) && Number.isFinite(explicitID)
		? { order_index: explicitOrder, id: explicitID }
		: null;
	if (!boundary && articles.length) {
		boundary = {
			order_index: Math.max(...articles.map(article => Number(article.order_index))),
			id: Math.max(...articles.map(article => Number(article.id))),
		};
	}
	state.readThroughOrderIndex = boundary?.order_index ?? null;
	state.readThroughID = boundary?.id ?? null;
	state.articleSnapshotUnreadCount = hideRead
		? state.articleTotal
		: (Number(source?.unread_count) || articles.filter(article => !article.is_read).length);
}

function reconcileVisibleUnreadCount(source) {
	if (!state.hideReadArticles || !source || state.articleTotal <= (Number(source.unread_count) || 0)) return;
	const increase = state.articleTotal - (Number(source.unread_count) || 0);
	source.unread_count = state.articleTotal;
	if (state.viewMode === 'feed') {
		const group = state.groups.find(item => item.id === source.group_id);
		if (group) group.unread_count = (Number(group.unread_count) || 0) + increase;
	}
	renderSubscriptions();
}

async function loadGroupArticles(groupID, { hideRead = false } = {}) {
	const requestID = ++state.articleRequest;
	const group = state.groups.find(item => item.id === groupID);
	elements.readerLabel.textContent = 'Current group';
	elements.feedHeader.textContent = group?.name || 'Loading group';
	state.articleTotal = 0;
	state.articleOffset = 0;
	state.hasMoreArticles = false;
	state.hideReadArticles = hideRead;
	state.readThroughOrderIndex = null;
	state.readThroughID = null;
	state.articleSnapshotUnreadCount = 0;
	elements.articlePane.innerHTML = '<div class="empty-state">Loading articles...</div>';
	updateArticleControls();
	try {
		const unreadOnly = hideRead ? '&unread_only=1' : '';
		const data = await fetchJson(`/api/articles?group_id=${encodeURIComponent(groupID)}&limit=${ARTICLE_PAGE_SIZE}${unreadOnly}`);
		if (requestID !== state.articleRequest) return;
		state.articles = Array.isArray(data?.articles) ? data.articles : [];
		state.articleOffset = state.articles.length;
		state.articleTotal = Number.isFinite(data?.total) ? data.total : state.articles.length;
		captureArticleSnapshot(data, state.articles, group, hideRead);
		state.hasMoreArticles = typeof data?.has_more === 'boolean'
			? data.has_more : state.articles.length < state.articleTotal;
		state.selectedArticleIndex = -1;
		state.expandedArticleIds = new Set(
			state.articles.filter(article => getArticleDisplayMode(article) !== 'headline').map(article => article.id),
		);
		elements.articlePane.scrollTop = 0;
		reconcileVisibleUnreadCount(group);
		renderArticles();
	} catch (error) {
		if (requestID !== state.articleRequest) return;
		state.articles = [];
		state.articleTotal = 0;
		state.articleOffset = 0;
		state.hasMoreArticles = false;
		renderArticles();
		setStatus(`Could not load group articles: ${error.message}`, 'error');
	}
}

async function loadArticles(feedID, { hideRead = false } = {}) {
  const requestID = ++state.articleRequest;
  const feed = state.feeds.find(item => item.id === feedID);
	elements.readerLabel.textContent = 'Current feed';
  elements.feedHeader.textContent = feed?.title || 'Loading feed';
	state.articleTotal = 0;
	state.articleOffset = 0;
	state.hasMoreArticles = false;
	state.hideReadArticles = hideRead;
	state.readThroughOrderIndex = null;
	state.readThroughID = null;
	state.articleSnapshotUnreadCount = 0;
  elements.articlePane.innerHTML = '<div class="empty-state">Loading articles...</div>';
  updateArticleControls();
  try {
    const unreadOnly = hideRead ? '&unread_only=1' : '';
    const data = await fetchJson(`/api/articles?feed_id=${encodeURIComponent(feedID)}&limit=${ARTICLE_PAGE_SIZE}${unreadOnly}`);
    if (requestID !== state.articleRequest) return;
	state.articles = Array.isArray(data?.articles) ? data.articles : [];
	state.articleOffset = state.articles.length;
	state.articleTotal = Number.isFinite(data?.total) ? data.total : state.articles.length;
	captureArticleSnapshot(data, state.articles, feed, hideRead);
	state.hasMoreArticles = typeof data?.has_more === 'boolean'
		? data.has_more : state.articles.length < state.articleTotal;
		state.selectedArticleIndex = -1;
	state.expandedArticleIds = new Set(
	  state.articles.filter(article => getArticleDisplayMode(article) !== 'headline').map(article => article.id),
	);
	elements.articlePane.scrollTop = 0;
	reconcileVisibleUnreadCount(feed);
    renderArticles();
  } catch (error) {
    if (requestID !== state.articleRequest) return;
    state.articles = [];
	state.articleTotal = 0;
	state.articleOffset = 0;
	state.hasMoreArticles = false;
    renderArticles();
    setStatus(`Could not load articles: ${error.message}`, 'error');
  }
}

const globalViewLabels = {
	unread: { label: 'Library', title: 'All unread' },
	saved: { label: 'Library', title: 'Saved articles' },
	recent: { label: 'Library', title: 'Recently read' },
};

async function loadGlobalArticles(view) {
	const requestID = ++state.articleRequest;
	const viewLabel = globalViewLabels[view];
	elements.readerLabel.textContent = viewLabel.label;
	elements.feedHeader.textContent = viewLabel.title;
	state.articleTotal = 0;
	state.articleOffset = 0;
	state.hasMoreArticles = false;
	state.hideReadArticles = false;
	elements.articlePane.innerHTML = `<div class="empty-state">Loading ${viewLabel.title.toLowerCase()}...</div>`;
	updateArticleControls();
	try {
		const data = await fetchJson(`/api/articles?view=${encodeURIComponent(view)}&limit=${ARTICLE_PAGE_SIZE}`);
		if (requestID !== state.articleRequest) return;
		state.articles = Array.isArray(data?.articles) ? data.articles : [];
		state.articleOffset = state.articles.length;
		state.articleTotal = Number.isFinite(data?.total) ? data.total : state.articles.length;
		state.hasMoreArticles = typeof data?.has_more === 'boolean' ? data.has_more : state.articles.length < state.articleTotal;
		state.selectedArticleIndex = -1;
		state.expandedArticleIds = new Set();
		elements.articlePane.scrollTop = 0;
		renderArticles();
	} catch (error) {
		if (requestID !== state.articleRequest) return;
		state.articles = [];
		state.articleTotal = 0;
		state.hasMoreArticles = false;
		renderArticles();
		setStatus(`Could not load ${viewLabel.title.toLowerCase()}: ${error.message}`, 'error');
	}
}

async function loadSavedArticles() {
	return loadGlobalArticles('saved');
}

function searchScopeParameters() {
	if (state.searchFeedId !== null) return `&feed_id=${encodeURIComponent(state.searchFeedId)}`;
	if (state.searchGroupId !== null) return `&group_id=${encodeURIComponent(state.searchGroupId)}`;
	return '';
}

async function loadSearchResults() {
	const requestID = ++state.articleRequest;
	elements.readerLabel.textContent = state.searchFeedId !== null
		? 'Search in feed' : (state.searchGroupId !== null ? 'Search in group' : 'Search all articles');
	elements.feedHeader.textContent = `Results for “${state.searchQuery}”`;
	state.articleTotal = 0;
	state.articleOffset = 0;
	state.hasMoreArticles = false;
	state.hideReadArticles = false;
	elements.articlePane.innerHTML = '<div class="empty-state">Searching articles...</div>';
	updateArticleControls();
	try {
		const data = await fetchJson(`/api/search?q=${encodeURIComponent(state.searchQuery)}&limit=${ARTICLE_PAGE_SIZE}${searchScopeParameters()}`);
		if (requestID !== state.articleRequest) return;
		state.articles = Array.isArray(data?.articles) ? data.articles : [];
		state.articleOffset = state.articles.length;
		state.articleTotal = Number.isFinite(data?.total) ? data.total : state.articles.length;
		state.hasMoreArticles = typeof data?.has_more === 'boolean' ? data.has_more : state.articles.length < state.articleTotal;
		state.selectedArticleIndex = -1;
		state.expandedArticleIds = new Set();
		elements.articlePane.scrollTop = 0;
		renderArticles();
	} catch (error) {
		if (requestID !== state.articleRequest) return;
		state.articles = [];
		state.articleTotal = 0;
		state.hasMoreArticles = false;
		renderArticles();
		setStatus(`Could not search articles: ${error.message}`, 'error');
	}
}

function selectGlobalView(view) {
	state.selectedGroupId = null;
	state.selectedFeedId = null;
	state.viewMode = view;
	state.articles = [];
	renderSubscriptions();
	void loadGlobalArticles(view);
}

function selectSavedArticles() {
	selectGlobalView('saved');
}

function submitSearch() {
	const query = elements.articleSearch.value.trim();
	if (!query) return;
	const currentScope = elements.searchScope.querySelector('input:checked')?.value === 'current';
	state.searchFeedId = currentScope && state.viewMode === 'feed' ? state.selectedFeedId : null;
	state.searchGroupId = currentScope && state.viewMode === 'group' ? state.selectedGroupId : null;
	state.searchQuery = query;
	state.selectedGroupId = null;
	state.selectedFeedId = null;
	state.viewMode = 'search';
	state.articles = [];
	closeMobileMenus();
	renderSubscriptions();
	void loadSearchResults();
}

function getVisibleFeeds() {
  return state.selectedGroupId === null
    ? state.feeds
    : state.feeds.filter(feed => feed.group_id === state.selectedGroupId);
}

function sourceHasUnread(source) {
	return (Number(source?.unread_count) || 0) > 0;
}

function createNavButton(className, label, active, onClick, count) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `${className}${active ? ' active' : ''}`;
  if (active) button.setAttribute('aria-current', 'true');
  const text = document.createElement('span');
  text.textContent = label;
  button.appendChild(text);
  if (count !== undefined) {
    const badge = document.createElement('span');
    badge.className = 'nav-count';
    badge.textContent = String(count);
    button.appendChild(badge);
  }
  button.addEventListener('click', onClick);
  return button;
}

function renderSubscriptions() {
	const sidebar = elements.subscriptionList.closest('.sidebar');
	const scrollTop = sidebar?.scrollTop || 0;
	elements.savedViewButton.classList.toggle('active', state.viewMode === 'saved');
	if (state.viewMode === 'saved') elements.savedViewButton.setAttribute('aria-current', 'page');
	else elements.savedViewButton.removeAttribute('aria-current');
	for (const [view, button] of [['unread', elements.unreadViewButton], ['recent', elements.recentViewButton]]) {
		button.classList.toggle('active', state.viewMode === view);
		if (state.viewMode === view) button.setAttribute('aria-current', 'page');
		else button.removeAttribute('aria-current');
	}
	elements.searchViewButton.classList.toggle('active', state.viewMode === 'search');
	if (state.viewMode === 'search') elements.searchViewButton.setAttribute('aria-current', 'page');
	else elements.searchViewButton.removeAttribute('aria-current');
  elements.subscriptionList.replaceChildren();
  if (!state.groups.length) {
    elements.subscriptionList.innerHTML = '<p class="nav-empty">No subscriptions yet.</p>';
		if (sidebar) sidebar.scrollTop = scrollTop;
    return;
  }
  for (const group of state.groups) {
    const groupElement = document.createElement('div');
    groupElement.className = 'subscription-group';
    const expanded = state.expandedGroupIds.has(group.id);
		const groupRow = document.createElement('div');
		groupRow.className = `group-row${state.viewMode === 'group' && group.id === state.selectedGroupId ? ' active' : ''}`;
		const toggleButton = document.createElement('button');
		toggleButton.type = 'button';
		toggleButton.className = 'group-toggle';
		toggleButton.setAttribute('aria-expanded', String(expanded));
		toggleButton.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${group.name}`);
		toggleButton.addEventListener('click', () => toggleGroup(group.id));
    const groupButton = createNavButton(
			'group-item', group.name, state.viewMode === 'group' && group.id === state.selectedGroupId,
			() => selectGroup(group.id), group.unread_count || 0,
    );
		groupRow.append(toggleButton, groupButton);
		groupElement.appendChild(groupRow);

    if (expanded) {
      const feedList = document.createElement('div');
      feedList.className = 'group-feeds';
      const feeds = state.feeds.filter(feed => feed.group_id === group.id);
      if (!feeds.length) {
        feedList.innerHTML = '<p class="nav-empty">No feeds in this group.</p>';
      }
      for (const feed of feeds) {
		const feedButton = createNavButton(
          'feed-item', feed.title || feed.url, feed.id === state.selectedFeedId,
          () => selectFeed(feed.id), feed.unread_count || 0,
		);
		if (feed.last_refresh_error) {
			feedButton.classList.add('has-error');
			const warning = document.createElement('span');
			warning.className = 'feed-warning';
			warning.textContent = '⚠';
			warning.setAttribute('aria-label', 'Update failed');
			warning.title = feed.last_refresh_error;
			feedButton.insertBefore(warning, feedButton.lastChild);
		}
		feedList.appendChild(feedButton);
      }
      groupElement.appendChild(feedList);
    }
    elements.subscriptionList.appendChild(groupElement);
  }
	if (sidebar) sidebar.scrollTop = scrollTop;
	const problemCount = state.feeds.filter(feed => feed.last_refresh_error).length;
	elements.problemFeedsButton.hidden = problemCount === 0;
	elements.problemFeedsButton.textContent = problemCount === 1 ? '1 problem feed' : `${problemCount} problem feeds`;
	updateBrowserUnreadBadge();
}

function totalUnreadCount() {
	return state.groups.reduce((sum, group) => sum + (Number(group.unread_count) || 0), 0);
}

function formatFaviconUnreadCount(count) {
	if (count < 1000) return String(count);
	const divisor = count < 1_000_000 ? 1000 : 1_000_000;
	const suffix = count < 1_000_000 ? 'k' : 'm';
	const scaled = count / divisor;
	const compact = scaled < 10 ? Number(scaled.toFixed(1)) : Math.floor(scaled);
	return `${compact}${suffix}`;
}

function roundedRectPath(context, x, y, width, height, radius) {
	context.beginPath();
	context.moveTo(x + radius, y);
	context.lineTo(x + width - radius, y);
	context.quadraticCurveTo(x + width, y, x + width, y + radius);
	context.lineTo(x + width, y + height - radius);
	context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
	context.lineTo(x + radius, y + height);
	context.quadraticCurveTo(x, y + height, x, y + height - radius);
	context.lineTo(x, y + radius);
	context.quadraticCurveTo(x, y, x + radius, y);
	context.closePath();
}

function updateBrowserUnreadBadge() {
	const unread = totalUnreadCount();
	document.title = DEFAULT_TITLE;
	const favicon = elements.favicon || document.getElementById('favicon');
	if (!favicon) return;
	if (unread <= 0) {
		favicon.type = 'image/svg+xml';
		favicon.removeAttribute('sizes');
		favicon.href = STATIC_FAVICON;
		return;
	}
	const canvas = document.createElement('canvas');
	canvas.width = 64;
	canvas.height = 64;
	const context = canvas.getContext('2d');
	if (!context) return;
	context.clearRect(0, 0, 64, 64);
	roundedRectPath(context, 1, 1, 62, 62, 13);
	context.fillStyle = '#176b4d';
	context.fill();
	const badgeText = formatFaviconUnreadCount(unread);
	const fontSize = badgeText.length <= 1 ? 40 : (badgeText.length === 2 ? 34 : (badgeText.length === 3 ? 27 : 22));
	context.fillStyle = '#ffffff';
	context.font = `800 ${fontSize}px Arial, sans-serif`;
	context.textAlign = 'center';
	context.textBaseline = 'middle';
	context.fillText(badgeText, 32, 34);
	favicon.type = 'image/png';
	favicon.sizes = '64x64';
	favicon.href = canvas.toDataURL('image/png');
}

function selectGroup(groupID) {
	const group = state.groups.find(item => item.id === groupID);
  state.selectedGroupId = groupID;
	rememberGroup(groupID);
	state.selectedFeedId = null;
	state.viewMode = 'group';
  state.articles = [];
	state.articleTotal = 0;
	state.articleOffset = 0;
	state.hasMoreArticles = false;
  renderSubscriptions();
	loadGroupArticles(groupID, { hideRead: sourceHasUnread(group) });
}

function toggleGroup(groupID) {
  if (state.expandedGroupIds.has(groupID)) {
    state.expandedGroupIds.delete(groupID);
    renderSubscriptions();
    return;
  }
	state.expandedGroupIds.add(groupID);
	renderSubscriptions();
}

function selectFeed(feedID) {
  const feed = state.feeds.find(item => item.id === feedID);
  if (feed) {
    state.selectedGroupId = feed.group_id;
		rememberGroup(feed.group_id);
  }
  state.selectedFeedId = feedID;
	state.viewMode = 'feed';
  renderSubscriptions();
  loadArticles(feedID, { hideRead: sourceHasUnread(feed) });
}

function safeExternalURL(rawURL, baseURL = window.location.origin) {
  if (!rawURL) return '';
  try {
    const parsed = new URL(rawURL, baseURL);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

function proxiedImageURL(rawURL, baseURL) {
	const url = safeExternalURL(rawURL, baseURL);
	return url ? `/api/image?url=${encodeURIComponent(url)}` : '';
}

function siteFaviconURL(rawURL) {
	const url = safeExternalURL(rawURL);
	if (!url) return '';
	try {
		const siteURL = new URL(url);
		return `/api/favicon?url=${encodeURIComponent(siteURL.origin)}`;
	} catch {
		return '';
	}
}

function createSiteIcon(article) {
    const feed = state.feeds.find(item => item.id === article.feed_id);
    const feedIconURL = siteFaviconURL(feed?.url);
    const articleIconURL = siteFaviconURL(article.link);
    if (!feedIconURL && !articleIconURL) return null;

    const icon = document.createElement('img');
    icon.className = 'article-site-icon';
    icon.alt = '';
    icon.loading = 'lazy';
    icon.addEventListener('error', () => {
        if (articleIconURL && icon.getAttribute('src') !== articleIconURL) {
            icon.src = articleIconURL;
        } else {
            icon.remove();
        }
    });
    icon.src = feedIconURL || articleIconURL;
    return icon;
}

function sanitizeHTML(rawHTML, baseURL, { includeImages = true } = {}) {
  const parsed = new DOMParser().parseFromString(rawHTML || '', 'text/html');
  parsed.querySelectorAll('script, style, iframe, object, embed, form, input, button, picture source').forEach(node => node.remove());
  if (!includeImages) parsed.querySelectorAll('img, picture').forEach(node => node.remove());
  parsed.querySelectorAll('img').forEach(image => {
    const lazySource = image.getAttribute('data-src') || image.getAttribute('data-original');
    if (lazySource) image.setAttribute('src', lazySource);
  });
  parsed.body.querySelectorAll('*').forEach(node => {
    for (const attribute of [...node.attributes]) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith('on') || name === 'style' || name === 'srcdoc') node.removeAttribute(attribute.name);
			if (name === 'srcset') node.removeAttribute(attribute.name);
      if (['href', 'src', 'poster'].includes(name)) {
				const safeURL = (node.tagName === 'IMG' && name === 'src') || name === 'poster'
					? proxiedImageURL(attribute.value, baseURL)
					: safeExternalURL(attribute.value, baseURL);
        if (safeURL) node.setAttribute(attribute.name, safeURL);
        else node.removeAttribute(attribute.name);
      }
    }
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
    if (node.tagName === 'IMG') node.setAttribute('loading', 'lazy');
  });
  return parsed.body.innerHTML;
}

function createArticleLink(label, rawURL) {
  const url = safeExternalURL(rawURL);
  if (!url) return null;
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = label;
  return link;
}

function getArticleDisplayMode(article) {
	const inGroup = state.viewMode === 'group';
	const feedID = inGroup ? article.feed_id : state.selectedFeedId;
	const feed = state.feeds.find(item => item.id === feedID);
	return feed?.display_mode || (inGroup ? state.defaultDisplayMode : 'headline');
}

function removeDuplicateCommentsLink(body, commentsLink) {
	const commentsURL = safeExternalURL(commentsLink);
	if (!commentsURL) return;
	body.querySelectorAll('a').forEach(link => {
		if (safeExternalURL(link.getAttribute('href')) !== commentsURL) return;
		const parent = link.parentElement;
		link.remove();
		if (parent && parent !== body && !parent.textContent.trim() && !parent.querySelector('img, video, audio')) {
			parent.remove();
		}
	});
}

function articleImageFallbackURL(article) {
	try {
		const url = new URL(article.link);
		if (['http:', 'https:'].includes(url.protocol) && article.id) {
			return `/api/article-image?id=${encodeURIComponent(article.id)}`;
		}
	} catch { /* Invalid article links have no page fallback. */ }
	return '';
}

function createArticleContent(article) {
	const content = document.createElement('div');
	content.className = 'article-content';
	const links = document.createElement('div');
	links.className = 'article-links';
	const articleLink = createArticleLink('Open original', article.link);
	const commentsLink = createArticleLink('Comments', article.comments_link);
	if (articleLink) links.appendChild(articleLink);
	if (commentsLink) links.appendChild(commentsLink);
	if (!article.is_read) {
		const readButton = document.createElement('button');
		readButton.type = 'button';
		readButton.className = 'text-button mark-read';
		readButton.textContent = 'Mark read';
		readButton.addEventListener('click', () => markArticleRead(article));
		links.appendChild(readButton);
	}
	if (links.childElementCount) content.appendChild(links);

	const body = document.createElement('div');
	body.className = 'article-body';
	const displayMode = getArticleDisplayMode(article);
	const includePreviewImages = displayMode !== 'headline';
	const articleSource = displayMode === 'full'
		? (article.content || article.description) : (article.description || article.content);
	body.innerHTML = sanitizeHTML(articleSource, article.link, { includeImages: includePreviewImages }) || '<p>No preview is available.</p>';
	// Summary feeds can carry images only in content:encoded. Keep the
	// summary text while adding its full-content images to the preview.
	if (includePreviewImages && !body.querySelector('img') && article.content && article.content !== articleSource) {
		const full = document.createElement('div');
		full.innerHTML = sanitizeHTML(article.content, article.link);
		body.prepend(...full.querySelectorAll('img:not(.emoji):not(.wp-smiley)'));
	}
	const imageFallback = includePreviewImages ? articleImageFallbackURL(article) : '';
	if (!body.querySelector('img') && imageFallback) {
		const image = document.createElement('img');
		image.className = 'article-image-pending';
		image.addEventListener('load', () => {
			image.classList.remove('article-image-pending');
			body.prepend(image);
		}, { once: true });
		image.src = imageFallback;
		image.alt = article.title;
		image.loading = 'lazy';
		body.appendChild(image);
	}
	body.querySelectorAll('img').forEach(image => {
		// Retry a transient proxy failure once. A broken feed image can then
		// fall back to the lead image on its original page.
		let retried = false;
		image.addEventListener('error', () => {
			if (!retried) {
				retried = true;
				const retry = new URL(image.src);
				retry.searchParams.set('retry', Date.now());
				image.src = retry.href;
			} else if (imageFallback && new URL(image.src).pathname !== '/api/article-image') {
				image.src = imageFallback;
			} else {
				image.remove();
			}
		});
	});
	removeDuplicateCommentsLink(body, article.comments_link);
	if (body.textContent.trim() || body.querySelector('img, video, audio')) content.appendChild(body);

	const mediaURL = safeExternalURL(article.media_url);
	if (mediaURL && displayMode === 'full') {
		const video = document.createElement('video');
		video.controls = true;
		video.src = mediaURL;
		content.appendChild(video);
	}
	return content;
}

async function toggleArticleSaved(article) {
	const wasSaved = Boolean(article.is_saved);
	article.is_saved = !wasSaved;
	if (state.viewMode === 'saved' && wasSaved) {
		state.articles = state.articles.filter(item => item.id !== article.id);
		state.articleTotal = Math.max(0, state.articleTotal - 1);
		state.selectedArticleIndex = -1;
	}
	renderArticles();
	try {
		await fetchJson('/api/articles/saved', {
			method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ article_id: article.id, saved: article.is_saved }),
		});
	} catch (error) {
		article.is_saved = wasSaved;
		if (state.viewMode === 'saved' && wasSaved && !state.articles.some(item => item.id === article.id)) {
			state.articles.push(article);
			state.articleTotal += 1;
		}
		renderArticles();
		setStatus(`Could not update saved article: ${error.message}`, 'error');
	}
}

function renderArticles() {
  const feed = state.feeds.find(item => item.id === state.selectedFeedId);
	const group = state.groups.find(item => item.id === state.selectedGroupId);
	const source = state.viewMode === 'group' ? group : feed;
	if (globalViewLabels[state.viewMode]) elements.feedHeader.textContent = globalViewLabels[state.viewMode].title;
	else if (state.viewMode === 'search') elements.feedHeader.textContent = `Results for “${state.searchQuery}”`;
	else elements.feedHeader.textContent = source?.name || source?.title || 'Select a subscription';
  elements.articlePane.replaceChildren();
	if (!source && ![...Object.keys(globalViewLabels), 'search'].includes(state.viewMode)) {
		elements.articlePane.innerHTML = '<div class="empty-state">Add or choose a subscription to start reading.</div>';
    updateArticleControls();
    return;
  }
  if (!state.articles.length) {
		const emptyMessages = {
			unread: 'You are all caught up.',
			saved: 'No saved articles yet. Use the star on an article to keep it here.',
			recent: 'Articles you read from now on will appear here.',
			search: 'No articles matched this search.',
		};
		const message = emptyMessages[state.viewMode] || 'No articles are available here yet.';
		elements.articlePane.innerHTML = `<div class="empty-state">${message}</div>`;
    updateArticleControls();
    return;
  }

  state.articles.forEach((article, index) => {
    const expanded = state.expandedArticleIds.has(article.id);
    const articleElement = document.createElement('article');
    articleElement.className = `article${article.is_read ? ' read' : ' unread'}${index === state.selectedArticleIndex ? ' selected' : ''}`;
    articleElement.dataset.articleId = String(article.id);
    articleElement.dataset.feedId = String(article.feed_id);
    articleElement.dataset.imageSize = state.feeds.find(item => item.id === article.feed_id)?.image_size || 'standard';

    const header = document.createElement('div');
    header.className = 'article-header';
    header.setAttribute('aria-expanded', String(expanded));
    const articleURL = safeExternalURL(article.link);
    const title = document.createElement(articleURL ? 'a' : 'span');
    title.className = 'article-title';
    title.textContent = article.title || 'Untitled article';
		if (articleURL) {
			title.href = articleURL;
			title.target = '_blank';
			title.rel = 'noopener noreferrer';
		}
		const headingRow = document.createElement('div');
		headingRow.className = 'article-heading-row';
		const saveButton = document.createElement('button');
		saveButton.type = 'button';
		saveButton.className = `save-article${article.is_saved ? ' saved' : ''}`;
		saveButton.textContent = article.is_saved ? '★' : '☆';
		saveButton.setAttribute('aria-label', `${article.is_saved ? 'Remove from saved' : 'Save'}: ${article.title || 'Untitled article'}`);
		saveButton.title = article.is_saved ? 'Remove from saved' : 'Save article';
		saveButton.addEventListener('click', event => {
			event.stopPropagation();
			void toggleArticleSaved(article);
		});
		headingRow.append(title, saveButton);
    const meta = document.createElement('span');
    meta.className = 'article-meta';
    const date = article.published_at ? new Date(article.published_at) : null;
		const dateText = date && !Number.isNaN(date.valueOf()) ? date.toLocaleString() : '';
		const metaText = document.createElement('span');
		metaText.textContent = state.viewMode === 'group'
			? [article.feed_title, dateText].filter(Boolean).join(' - ')
			: (dateText || article.feed_title || feed.title);
		const siteIcon = createSiteIcon(article);
		if (siteIcon) meta.appendChild(siteIcon);
		meta.appendChild(metaText);
		header.append(headingRow, meta);
    articleElement.appendChild(header);

    if (expanded) {
		articleElement.appendChild(createArticleContent(article));
    }
		articleElement.addEventListener('click', event => {
			if (event.target.closest('a, .text-button, video, audio')) return;
			activateArticle(article, index);
		});
    elements.articlePane.appendChild(articleElement);
  });
  updateArticleControls();
	queueMicrotask(maybeLoadMoreArticles);
}

function updateArticleControls() {
	const total = state.articleTotal;
	const source = state.viewMode === 'group'
		? state.groups.find(item => item.id === state.selectedGroupId)
		: state.feeds.find(item => item.id === state.selectedFeedId);
	const unread = source?.unread_count ?? 0;
	elements.articleCount.textContent = `${total} article${total === 1 ? '' : 's'}`;
	elements.markAllRead.disabled = !source || unread === 0;
	elements.feedSettingsButton.hidden = state.viewMode !== 'feed' || state.selectedFeedId === null;
	elements.groupSettingsButton.hidden = state.viewMode !== 'group' || state.selectedGroupId === null;
}

async function moveArticle(offset) {
  if (!state.articles.length) return;
	if (state.selectedArticleIndex < 0 && offset < 0) return;
	if (offset > 0 && state.selectedArticleIndex === state.articles.length - 1 && state.hasMoreArticles) {
		await loadMoreArticles();
	}
	const nextIndex = state.selectedArticleIndex < 0
		? 0
		: Math.max(0, Math.min(state.selectedArticleIndex + offset, state.articles.length - 1));
  if (nextIndex === state.selectedArticleIndex) return;
	const article = state.articles[nextIndex];
	activateArticle(article, nextIndex);
}

function activateArticle(article, index) {
	const previous = elements.articlePane.querySelector('.article.selected');
	if (previous) previous.classList.remove('selected');
	state.selectedArticleIndex = index;
	state.expandedArticleIds.add(article.id);
	const target = elements.articlePane.querySelector(`[data-article-id="${article.id}"]`);
	if (!target) return;
	target.classList.add('selected');
	const header = target.querySelector('.article-header');
	header?.setAttribute('aria-expanded', 'true');
	if (!target.querySelector('.article-content')) target.appendChild(createArticleContent(article));
	target.querySelectorAll('img').forEach(image => {
		image.loading = 'eager';
	});
	target.scrollIntoView({ block: 'start' });
	markArticleRead(article);
}

async function loadMoreArticles() {
	if (state.articlesLoading || !state.hasMoreArticles || !state.articles.length) return false;
	state.articlesLoading = true;
	const requestID = state.articleRequest;
	let url;
	if (globalViewLabels[state.viewMode]) {
		url = `/api/articles?view=${encodeURIComponent(state.viewMode)}&limit=${ARTICLE_PAGE_SIZE}&offset=${state.articleOffset}`;
	} else if (state.viewMode === 'search') {
		url = `/api/search?q=${encodeURIComponent(state.searchQuery)}&limit=${ARTICLE_PAGE_SIZE}&offset=${state.articleOffset}${searchScopeParameters()}`;
	} else {
		const parameter = state.viewMode === 'group' ? 'group_id' : 'feed_id';
		const id = state.viewMode === 'group' ? state.selectedGroupId : state.selectedFeedId;
		const lastArticle = state.articles[state.articles.length - 1];
		const cursor = Number.isFinite(Number(lastArticle.order_index))
			? `&cursor_order_index=${encodeURIComponent(lastArticle.order_index)}&cursor_id=${encodeURIComponent(lastArticle.id)}`
			: `&offset=${state.articleOffset}`;
		const unreadOnly = state.hideReadArticles ? '&unread_only=1' : '';
		url = `/api/articles?${parameter}=${encodeURIComponent(id)}&limit=${ARTICLE_PAGE_SIZE}${cursor}${unreadOnly}`;
	}
	try {
		const data = await fetchJson(url);
		if (requestID !== state.articleRequest) return false;
		const received = Array.isArray(data?.articles) ? data.articles : [];
		state.articleOffset += received.length;
		const existingIDs = new Set(state.articles.map(article => article.id));
		const articles = received.filter(article => !existingIDs.has(article.id));
		state.articles.push(...articles);
		state.hasMoreArticles = typeof data?.has_more === 'boolean'
			? data.has_more : received.length === ARTICLE_PAGE_SIZE;
		for (const article of articles) {
			if (getArticleDisplayMode(article) !== 'headline') state.expandedArticleIds.add(article.id);
		}
		return articles.length > 0;
	} catch (error) {
		setStatus(`Could not load more articles: ${error.message}`, 'error');
		return false;
	} finally {
		state.articlesLoading = false;
		if (requestID === state.articleRequest) {
			const scrollTop = elements.articlePane.scrollTop;
			renderArticles();
			elements.articlePane.scrollTop = scrollTop;
		}
	}
}

function maybeLoadMoreArticles() {
	if (state.articlesLoading || !state.hasMoreArticles) return;
	const remaining = elements.articlePane.scrollHeight - elements.articlePane.scrollTop - elements.articlePane.clientHeight;
	if (remaining <= Math.max(400, elements.articlePane.clientHeight * 0.75)) void loadMoreArticles();
}

async function refreshCurrentView() {
	elements.articlePane.scrollTop = 0;
	if (state.viewMode === 'group' && state.selectedGroupId !== null) {
		await loadGroupArticles(state.selectedGroupId, { hideRead: true });
	} else if (state.viewMode === 'feed' && state.selectedFeedId !== null) {
		await loadArticles(state.selectedFeedId, { hideRead: true });
	} else if (globalViewLabels[state.viewMode]) {
		await loadGlobalArticles(state.viewMode);
	} else if (state.viewMode === 'search') {
		await loadSearchResults();
	}
}

function adjustUnreadCounts(feed, amount) {
	feed.unread_count = Math.max(0, (feed.unread_count || 0) + amount);
	const group = state.groups.find(item => item.id === feed.group_id);
	if (group) group.unread_count = Math.max(0, (group.unread_count || 0) + amount);
	renderSubscriptions();
}

async function markArticleRead(article) {
	if (article.is_read) return;
	const feed = state.feeds.find(item => item.id === article.feed_id);
	article.is_read = true;
	if (feed) adjustUnreadCounts(feed, -1);
	const articleElement = elements.articlePane.querySelector(`[data-article-id="${article.id}"]`);
	articleElement?.classList.remove('unread');
	articleElement?.classList.add('read');
	articleElement?.querySelector('.mark-read')?.remove();
	updateArticleControls();
	try {
		await fetchJson('/api/articles/read', {
			method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ article_id: article.id }),
		});
	} catch (error) {
		article.is_read = false;
		if (feed) adjustUnreadCounts(feed, 1);
		articleElement?.classList.remove('read');
		articleElement?.classList.add('unread');
		if (articleElement?.querySelector('.article-content')) renderArticles();
		setStatus(`Could not mark article read: ${error.message}`, 'error');
	}
}

function requestMarkAllRead() {
	const source = state.viewMode === 'group'
		? state.groups.find(item => item.id === state.selectedGroupId)
		: state.feeds.find(item => item.id === state.selectedFeedId);
	if (!source || (Number(source.unread_count) || 0) === 0) return;
	const name = source.name || source.title || 'the current view';
	elements.markAllReadSummary.textContent = `Mark unread articles currently in ${name} as read? Newer articles won't be affected.`;
	elements.markAllReadModal.showModal();
}

async function markAllRead() {
	const mode = state.viewMode;
	const hideRead = state.hideReadArticles;
	const feed = state.feeds.find(item => item.id === state.selectedFeedId);
	const group = state.groups.find(item => item.id === state.selectedGroupId);
	if (mode === 'feed' && !feed) return;
	if (mode === 'group' && !group) return;
	const unread = state.articles.filter(article => !article.is_read);
	if ((mode === 'group' ? group.unread_count : feed.unread_count) === 0 && !unread.length) return;
	if (state.readThroughOrderIndex === null || state.readThroughID === null) {
		await refreshCurrentView();
		return;
	}
	const previousGroupUnread = group?.unread_count || 0;
	const previousFeedUnread = new Map(state.feeds.map(item => [item.id, item.unread_count || 0]));
	unread.forEach(article => { article.is_read = true; });
	if (mode === 'group') {
		const loadedUnreadByFeed = new Map();
		unread.forEach(article => loadedUnreadByFeed.set(article.feed_id, (loadedUnreadByFeed.get(article.feed_id) || 0) + 1));
		state.feeds.filter(item => item.group_id === group.id).forEach(item => {
			item.unread_count = Math.max(0, (Number(item.unread_count) || 0) - (loadedUnreadByFeed.get(item.id) || 0));
		});
		group.unread_count = Math.max(0, previousGroupUnread - state.articleSnapshotUnreadCount);
		renderSubscriptions();
	} else {
		const groupForFeed = state.groups.find(item => item.id === feed.group_id);
		const markedCount = Math.min(Number(feed.unread_count) || 0, state.articleSnapshotUnreadCount);
		if (groupForFeed) groupForFeed.unread_count = Math.max(0, groupForFeed.unread_count - markedCount);
		feed.unread_count = Math.max(0, (Number(feed.unread_count) || 0) - markedCount);
		renderSubscriptions();
	}
	renderArticles();
	try {
		const body = new URLSearchParams(mode === 'group' ? { group_id: group.id } : { feed_id: feed.id });
		body.set('read_through_order_index', state.readThroughOrderIndex);
		body.set('read_through_id', state.readThroughID);
		await fetchJson('/api/articles/read', {
			method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body,
		});
		if (mode === 'group') await loadGroupArticles(group.id, { hideRead });
		else await loadArticles(feed.id, { hideRead });
	} catch (error) {
		unread.forEach(article => { article.is_read = false; });
		state.feeds.forEach(item => { item.unread_count = previousFeedUnread.get(item.id) || 0; });
		if (group) group.unread_count = previousGroupUnread;
		renderSubscriptions();
		renderArticles();
		setStatus(`Could not mark ${mode} read: ${error.message}`, 'error');
	}
}

async function saveFeed() {
  setFormError(elements.feedFormError);
  elements.saveFeed.disabled = true;
	let feedURL = elements.feedURL.value.trim();
	const selectedCandidate = elements.feedDiscoveryResults.querySelector('input:checked');
	if (selectedCandidate && state.discoveredFeedURL === feedURL) {
		feedURL = selectedCandidate.value;
	} else {
		try {
			elements.saveFeed.textContent = 'Finding feeds...';
			const result = await fetchJson('/api/feeds/discover', {
				method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({ url: feedURL }),
			});
			const candidates = Array.isArray(result?.feeds) ? result.feeds : [];
			if (candidates.length > 1) {
				showDiscoveredFeeds(feedURL, candidates);
				elements.saveFeed.textContent = 'Add selected feed';
				return;
			}
			if (!candidates.length) throw new Error('No feeds were found.');
			feedURL = candidates[0].url;
		} catch (error) {
			setFormError(elements.feedFormError, error.message);
			return;
		} finally {
			elements.saveFeed.disabled = false;
			if (elements.feedDiscoveryResults.hidden) elements.saveFeed.textContent = 'Add feed';
		}
	}
  const form = new URLSearchParams({
	url: feedURL,
    group: elements.feedGroup.value.trim(),
    display_mode: elements.feedDisplay.value,
    sort_direction: elements.feedSort.value,
  });
  try {
    await fetchJson('/feed/add', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form,
    });
    elements.feedModal.close();
    elements.feedForm.reset();
	clearDiscoveredFeeds();
    await loadGroups();
    await loadFeeds();
    setStatus('Feed added.');
  } catch (error) {
    setFormError(elements.feedFormError, error.message);
  } finally {
    elements.saveFeed.disabled = false;
	elements.saveFeed.textContent = 'Add feed';
  }
}

function clearDiscoveredFeeds() {
	state.discoveredFeedURL = '';
	elements.feedDiscoveryResults.replaceChildren();
	elements.feedDiscoveryResults.hidden = true;
	elements.saveFeed.textContent = 'Add feed';
}

function showDiscoveredFeeds(sourceURL, candidates) {
	state.discoveredFeedURL = sourceURL;
	elements.feedDiscoveryResults.replaceChildren();
	candidates.forEach((candidate, index) => {
		const label = document.createElement('label');
		label.className = 'feed-discovery-option';
		const radio = document.createElement('input');
		radio.type = 'radio';
		radio.name = 'discovered-feed';
		radio.value = candidate.url;
		radio.checked = index === 0;
		const details = document.createElement('span');
		const title = document.createElement('strong');
		title.textContent = candidate.title || 'Untitled feed';
		const address = document.createElement('small');
		address.textContent = candidate.url;
		details.append(title, address);
		label.append(radio, details);
		elements.feedDiscoveryResults.appendChild(label);
	});
	elements.feedDiscoveryResults.hidden = false;
}

function openFeedSettings(feedOverride = null) {
	const feed = feedOverride || state.feeds.find(item => item.id === state.selectedFeedId);
	if (!feed) return;
	state.editingFeedId = feed.id;
	setFormError(elements.feedSettingsError);
	elements.feedSettingsName.textContent = feed.title || feed.url;
	elements.feedSettingsTitle.value = feed.title || '';
	elements.feedSettingsGroup.replaceChildren(...state.groups.map(group => {
		const option = document.createElement('option');
		option.value = String(group.id);
		option.textContent = group.name;
		return option;
	}));
	elements.feedSettingsGroup.value = String(feed.group_id);
	elements.feedSettingsURL.value = feed.url || '';
	elements.feedSettingsDisplay.value = feed.display_mode || 'headline';
	elements.feedSettingsImageSize.value = feed.image_size || 'standard';
	elements.feedSettingsSort.value = feed.sort_direction || 'desc';
	elements.feedSettingsModal.showModal();
}

async function saveFeedSettings() {
	const feed = state.feeds.find(item => item.id === state.editingFeedId);
	if (!feed) return;
	setFormError(elements.feedSettingsError);
	elements.saveFeedSettings.disabled = true;
	const displayMode = elements.feedSettingsDisplay.value;
	const imageSize = elements.feedSettingsImageSize.value;
	const sortDirection = elements.feedSettingsSort.value;
	const feedURL = elements.feedSettingsURL.value.trim();
	const feedTitle = elements.feedSettingsTitle.value.trim();
	const groupID = Number(elements.feedSettingsGroup.value);
	try {
		await fetchJson('/api/feeds/update', {
			method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ feed_id: feed.id, title: feedTitle, group_id: groupID, url: feedURL, display_mode: displayMode, image_size: imageSize, sort_direction: sortDirection }),
		});
		feed.title = feedTitle;
		feed.group_id = groupID;
		feed.url = feedURL;
		feed.display_mode = displayMode;
		feed.image_size = imageSize;
		feed.sort_direction = sortDirection;
		elements.feedSettingsModal.close();
		state.selectedGroupId = groupID;
		state.expandedGroupIds.add(groupID);
		await loadGroups();
		await loadFeeds();
		setStatus('Feed settings saved.');
	} catch (error) {
		setFormError(elements.feedSettingsError, error.message);
	} finally {
		elements.saveFeedSettings.disabled = false;
	}
}

function openGroupSettings(groupOverride = null) {
	const group = groupOverride || state.groups.find(item => item.id === state.selectedGroupId);
	if (!group) return;
	state.editingGroupId = group.id;
	setFormError(elements.groupSettingsError);
	elements.groupSettingsName.value = group.name;
	elements.groupSettingsSummary.textContent = `${group.feed_count} feed${group.feed_count === 1 ? '' : 's'} in this group.`;
	elements.removeGroup.disabled = group.feed_count !== 0;
	elements.removeGroup.title = group.feed_count === 0 ? '' : 'Move or remove this group’s feeds first';
	elements.groupSettingsModal.showModal();
}

async function saveGroupSettings() {
	const group = state.groups.find(item => item.id === state.editingGroupId);
	if (!group) return;
	setFormError(elements.groupSettingsError);
	elements.saveGroupSettings.disabled = true;
	const name = elements.groupSettingsName.value.trim();
	try {
		await fetchJson('/api/groups/update', {
			method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ group_id: group.id, name }),
		});
		group.name = name;
		elements.groupSettingsModal.close();
		await loadGroups();
		await loadFeeds();
		setStatus('Group settings saved.');
	} catch (error) {
		setFormError(elements.groupSettingsError, error.message);
	} finally {
		elements.saveGroupSettings.disabled = false;
	}
}

function requestDeleteGroup() {
	const group = state.groups.find(item => item.id === state.editingGroupId);
	if (!group || group.feed_count !== 0) return;
	state.groupPendingDeletion = group.id;
	elements.groupSettingsModal.close();
	elements.deleteGroupSummary.textContent = `Remove ${group.name}?`;
	setFormError(elements.deleteGroupError);
	elements.deleteGroupModal.showModal();
}

async function deletePendingGroup() {
	const group = state.groups.find(item => item.id === state.groupPendingDeletion);
	if (!group) return;
	elements.confirmDeleteGroup.disabled = true;
	setFormError(elements.deleteGroupError);
	try {
		await fetchJson('/api/groups/delete', {
			method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ group_id: group.id }),
		});
		state.groupPendingDeletion = null;
		if (state.selectedGroupId === group.id) state.selectedGroupId = null;
		elements.deleteGroupModal.close();
		await loadGroups();
		await loadFeeds();
		setStatus(`${group.name} removed.`);
	} catch (error) {
		setFormError(elements.deleteGroupError, error.message);
	} finally {
		elements.confirmDeleteGroup.disabled = false;
	}
}

function failedFeeds() {
	return state.feeds.filter(feed => feed.last_refresh_error);
}

function formatRefreshTime(rawTime) {
	const date = rawTime ? new Date(rawTime) : null;
	return date && !Number.isNaN(date.valueOf()) ? date.toLocaleString() : 'Unknown time';
}

function renderProblemFeeds() {
	const feeds = failedFeeds();
	elements.problemFeedsList.replaceChildren();
	if (!feeds.length) {
		elements.problemFeedsList.innerHTML = '<p class="nav-empty">No feeds currently have update problems.</p>';
		return;
	}
	feeds.forEach(feed => {
		const item = document.createElement('article');
		item.className = 'problem-feed';
		const title = document.createElement('h3');
		title.textContent = feed.title || 'Untitled feed';
		const feedURL = document.createElement('p');
		feedURL.className = 'problem-feed-url';
		feedURL.textContent = feed.url;
		const error = document.createElement('p');
		error.className = 'problem-feed-error';
		error.textContent = feed.last_refresh_error;
		const attempted = document.createElement('p');
		attempted.className = 'problem-feed-time';
		attempted.textContent = `Last attempted ${formatRefreshTime(feed.last_refresh_at)}`;
		const actions = document.createElement('div');
		actions.className = 'problem-feed-actions';
		const retry = document.createElement('button');
		retry.type = 'button';
		retry.className = 'button-secondary';
		retry.textContent = 'Retry';
		retry.addEventListener('click', () => retryFeed(feed, retry));
		const edit = document.createElement('button');
		edit.type = 'button';
		edit.className = 'button-secondary';
		edit.textContent = 'Edit';
		edit.addEventListener('click', () => {
			elements.problemFeedsModal.close();
			openFeedSettings(feed);
		});
		const remove = document.createElement('button');
		remove.type = 'button';
		remove.className = 'button-danger';
		remove.textContent = 'Remove';
		remove.addEventListener('click', () => requestDeleteFeed(feed));
		actions.append(retry, edit, remove);
		item.append(title, feedURL, error, attempted, actions);
		elements.problemFeedsList.appendChild(item);
	});
}

function openProblemFeeds() {
	renderProblemFeeds();
	elements.problemFeedsModal.showModal();
}

async function retryFeed(feed, button) {
	button.disabled = true;
	button.textContent = 'Retrying...';
	try {
		const result = await fetchJson('/api/refresh', {
			method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ feed_id: feed.id }),
		});
		await refreshSubscriptionMetadata();
		renderProblemFeeds();
		if (result.failed) setStatus(`${feed.title || 'Feed'} still could not be updated.`, 'error');
		else setStatus(`${feed.title || 'Feed'} updated successfully.`);
	} catch (error) {
		setStatus(`Could not retry feed: ${error.message}`, 'error');
		button.disabled = false;
		button.textContent = 'Retry';
	}
}

function requestDeleteFeed(feed) {
	state.feedPendingDeletion = feed.id;
	state.feedDeletionReturnDialog = elements.feedSettingsModal.open
		? 'feed-settings'
		: elements.problemFeedsModal.open ? 'problem-feeds' : null;
	if (elements.feedSettingsModal.open) elements.feedSettingsModal.close();
	if (elements.problemFeedsModal.open) elements.problemFeedsModal.close();
	elements.deleteFeedSummary.textContent = `Remove ${feed.title || feed.url}?`;
	setFormError(elements.deleteFeedError);
	elements.deleteFeedModal.showModal();
}

async function deletePendingFeed() {
	const feed = state.feeds.find(item => item.id === state.feedPendingDeletion);
	if (!feed) return;
	elements.confirmDeleteFeed.disabled = true;
	setFormError(elements.deleteFeedError);
	try {
		await fetchJson('/api/feeds/delete', {
			method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ feed_id: feed.id }),
		});
		if (state.selectedFeedId === feed.id) state.selectedFeedId = null;
		state.feedPendingDeletion = null;
		state.feedDeletionReturnDialog = null;
		elements.deleteFeedModal.close();
		await loadGroups();
		await loadFeeds();
		setStatus(`${feed.title || 'Feed'} removed.`);
	} catch (error) {
		setFormError(elements.deleteFeedError, error.message);
	} finally {
		elements.confirmDeleteFeed.disabled = false;
	}
}

async function saveSettings() {
  setFormError(elements.settingsFormError);
  elements.saveSettings.disabled = true;
  const form = new URLSearchParams({
    refresh_interval_min: elements.settingsRefresh.value,
    max_articles_per_feed: elements.settingsMax.value,
    default_display_mode: elements.settingsDisplay.value,
    default_sort_order: elements.settingsSort.value,
    link_open_target: elements.settingsLinkTarget.value,
    reading_panel_layout: elements.settingsPanelLayout.value,
    auto_refresh_enabled: elements.settingsAuto.checked ? 'true' : 'false',
	release_check_enabled: elements.settingsReleaseCheck.checked ? 'true' : 'false',
	release_check_include_prereleases: elements.settingsReleaseChannel.value === 'prerelease' ? 'true' : 'false',
  });
  try {
		const settings = await fetchJson('/api/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form,
    });
		applySettings(settings);
    elements.settingsModal.close();
		await loadFeeds();
    setStatus('Settings saved.');
  } catch (error) {
    setFormError(elements.settingsFormError, error.message);
  } finally {
    elements.saveSettings.disabled = false;
  }
}

async function checkForNewRelease() {
	if (!state.releaseCheckEnabled) return;
	try {
		const result = await fetchJson('/api/releases/check');
		if (!result?.enabled || !result.update_available || !result.release) return;
		showReleaseModal(result);
	} catch {
		// Release checks should never interrupt reading feeds.
	}
}

function showReleaseModal(result) {
	const release = result.release;
	const releaseName = release.name || release.tag_name;
	elements.releaseSummary.textContent = `You are running ${result.current_version}. ${releaseName} is available.`;
	elements.releaseLink.href = release.html_url || result.releases_url || 'https://github.com/goosepod/feedss/releases';
	if (!document.querySelector('dialog[open]')) {
		elements.releaseModal.showModal();
	}
}

async function refreshNow() {
	setFormError(elements.settingsFormError);
	elements.settingsRefreshResult.hidden = true;
	elements.refreshNow.disabled = true;
	elements.refreshNow.textContent = 'Refreshing...';
	try {
		const result = await fetchJson('/api/refresh', { method: 'POST' });
		await loadGroups();
		await loadFeeds();
		const refreshed = result.refreshed ?? 0;
		const failed = result.failed ?? 0;
		elements.settingsRefreshResult.textContent = failed
			? `Updated ${refreshed} feed${refreshed === 1 ? '' : 's'}; ${failed} failed.`
			: `Updated ${refreshed} feed${refreshed === 1 ? '' : 's'}.`;
		elements.settingsRefreshResult.hidden = false;
	} catch (error) {
		setFormError(elements.settingsFormError, `Refresh failed: ${error.message}`);
	} finally {
		elements.refreshNow.disabled = false;
		elements.refreshNow.textContent = 'Refresh now';
	}
}

async function exportOpml() {
  try {
    const response = await request('/api/export-opml');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'feedss.opml';
    link.click();
    URL.revokeObjectURL(url);
    setStatus('Feed list exported.');
  } catch (error) {
    setStatus(`Export failed: ${error.message}`, 'error');
  }
}

async function handleOpmlFileSelect(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const form = new FormData();
  form.append('file', file);
  setStatus('Importing feeds...');
  try {
    const result = await fetchJson('/api/import-opml', { method: 'POST', body: form });
    await loadGroups();
    await loadFeeds();
	const changed = (result.imported ?? 0) + (result.updated ?? 0);
	setStatus(`Placed ${changed} feed${changed === 1 ? '' : 's'} into their OPML groups.`);
  } catch (error) {
    setStatus(`Import failed: ${error.message}`, 'error');
  } finally {
    event.target.value = '';
  }
}

function moveFeed(offset) {
  const visibleFeeds = getVisibleFeeds();
  const index = visibleFeeds.findIndex(feed => feed.id === state.selectedFeedId);
  const next = visibleFeeds[index + offset];
  if (next) selectFeed(next.id);
}

function moveGroup(offset) {
  const index = state.groups.findIndex(group => group.id === state.selectedGroupId);
  const next = state.groups[index + offset];
  if (next) selectGroup(next.id);
}

function openSelectedArticleField(field) {
	let article = state.articles[state.selectedArticleIndex];
	if (!article && state.articles.length) {
		article = state.articles[0];
		activateArticle(article, 0);
	}
	const url = safeExternalURL(article?.[field]);
	if (url) openArticleURL(url, article.title);
}

function readingPanelSizeKey(layout) {
    return `feedss:reading-panel-size:${document.body.dataset.userId}:${layout}`;
}

function applyReadingPanelLayout() {
    const layout = NARROW_READER.matches ? 'bottom' : state.readingPanelLayout;
    elements.readingWorkspace.dataset.layout = layout;
    elements.readingPanelDivider.setAttribute('aria-orientation', layout === 'bottom' ? 'horizontal' : 'vertical');
    setReadingPanelSize(layout, state.readingPanelSizes[layout]);
}

function setReadingPanelSize(layout, value, remember = false) {
    const size = Math.round(Math.max(READING_PANEL_MIN, Math.min(READING_PANEL_MAX, value)));
    state.readingPanelSizes[layout] = size;
    if (elements.readingWorkspace.dataset.layout === layout) {
        elements.readingWorkspace.style.setProperty('--reading-panel-size', `${size}%`);
        elements.readingPanelDivider.setAttribute('aria-valuenow', String(100 - size));
        elements.readingPanelDivider.setAttribute('aria-valuetext', `Reading panel: ${size}%`);
    }
    if (remember) {
        try {
            localStorage.setItem(readingPanelSizeKey(layout), String(size));
        } catch {
            // The current session still keeps the chosen size.
        }
    }
}

function resizeReadingPanelFromKey(event) {
    const layout = elements.readingWorkspace.dataset.layout;
    const [grow, shrink] = layout === 'bottom' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    if (event.key !== grow && event.key !== shrink) return;
    event.preventDefault();
    setReadingPanelSize(layout, state.readingPanelSizes[layout] + (event.key === grow ? 5 : -5), true);
}

function bindReadingPanel() {
    const divider = elements.readingPanelDivider;
    const workspace = elements.readingWorkspace;
    for (const layout of ['right', 'bottom']) {
        try {
            const stored = Number(localStorage.getItem(readingPanelSizeKey(layout)));
            if (stored >= READING_PANEL_MIN && stored <= READING_PANEL_MAX) {
                state.readingPanelSizes[layout] = stored;
            }
        } catch {
            // The layout can still be resized when browser storage is unavailable.
        }
    }
    applyReadingPanelLayout();
    NARROW_READER.addEventListener('change', applyReadingPanelLayout);

    let drag;
    divider.addEventListener('pointerdown', event => {
        if (event.button !== 0 || drag) return;
        const layout = workspace.dataset.layout;
        const vertical = layout === 'bottom';
        drag = {
            pointer: event.pointerId, layout, vertical,
            start: vertical ? event.clientY : event.clientX,
            extent: vertical ? workspace.clientHeight : workspace.clientWidth,
            size: state.readingPanelSizes[layout],
        };
        divider.setPointerCapture(event.pointerId);
        event.preventDefault();
    });
    divider.addEventListener('pointermove', event => {
        if (drag?.pointer !== event.pointerId || drag.layout !== workspace.dataset.layout) return;
        const position = drag.vertical ? event.clientY : event.clientX;
        setReadingPanelSize(drag.layout, drag.size + (drag.start - position) * 100 / drag.extent);
    });
    divider.addEventListener('lostpointercapture', event => {
        if (drag?.pointer !== event.pointerId) return;
        setReadingPanelSize(drag.layout, state.readingPanelSizes[drag.layout], true);
        drag = null;
    });
    divider.addEventListener('keydown', event => {
        if (!event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) resizeReadingPanelFromKey(event);
    });

    document.getElementById('close-reading-panel').addEventListener('click', () => closeReadingPanel());
    elements.readingPanelExternal.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const url = event.currentTarget.href;
        event.preventDefault();
        closeReadingPanel();
        window.open(url, '_blank', 'noopener,noreferrer');
    });
}

function hackerNewsItemID(url) {
    const page = new URL(url);
    if (page.origin !== 'https://news.ycombinator.com' || page.pathname !== '/item') return null;
    const id = Number(page.searchParams.get('id'));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function fetchHackerNewsItem(id, signal) {
    const response = await fetch(`${HN_ITEM_API}${id}.json`, {
        signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw new Error(`Hacker News returned ${response.status}`);
    return response.json();
}

function hackerNewsCommentBody(html) {
    const template = document.createElement('template');
    template.innerHTML = html || '';
    const body = document.createElement('div');
    body.className = 'hn-comment-body';

    function appendSafeChildren(source, target) {
        for (const node of source.childNodes) {
            if (node.nodeType === Node.TEXT_NODE) {
                target.append(node.textContent);
            } else if (node.nodeType === Node.ELEMENT_NODE && HN_COMMENT_TAGS.has(node.localName)) {
                const element = document.createElement(node.localName);
                const href = node.localName === 'a' && safeExternalURL(node.getAttribute('href'), 'https://news.ycombinator.com/');
                if (href) {
                    element.href = href;
                    element.target = '_blank';
                    element.rel = 'noopener noreferrer';
                }
                appendSafeChildren(node, element);
                target.append(element);
            }
        }
    }
    appendSafeChildren(template.content, body);
    return body;
}

function renderHackerNewsComments(ids, comments, seen = new Set(), depth = 0) {
    const list = document.createElement('ol');
    list.className = depth ? 'hn-comment-list hn-replies' : 'hn-comment-list';
    for (const id of ids) {
        const comment = comments.get(id);
        if (!comment || seen.has(id)) continue;
        seen.add(id);
        const row = document.createElement('li');
        row.className = 'hn-comment';
        if (comment.dead || comment.deleted) {
            row.textContent = comment.deleted ? '[deleted]' : '[removed]';
        } else {
            const author = document.createElement('strong');
            author.textContent = comment.by || 'Unknown';
            const link = createArticleLink('Permalink', `https://news.ycombinator.com/item?id=${id}`);
            const meta = document.createElement('div');
            meta.className = 'hn-comment-meta';
            meta.append(author, link);
            row.append(meta, hackerNewsCommentBody(comment.text));
        }
        if (comment.kids?.some(child => comments.has(child) && !seen.has(child))) {
            row.append(renderHackerNewsComments(comment.kids, comments, seen, depth + 1));
        }
        list.append(row);
    }
    return list;
}

async function showHackerNewsDiscussion(id, signal) {
    const container = elements.readingPanelDiscussion;
    const status = document.createElement('p');
    status.className = 'hn-discussion-status';
    status.setAttribute('role', 'status');
    status.textContent = 'Loading Hacker News discussion…';
    container.replaceChildren(status);
    container.scrollTop = 0;

    try {
        const story = await fetchHackerNewsItem(id, signal);
        if (!story) throw new Error('Hacker News discussion not found');
        if (signal.aborted) return;
        if (story.type === 'story') {
            const headline = story.title || elements.readingPanelTitle.textContent;
            const link = createArticleLink(headline, story.url);
            if (link) elements.readingPanelTitle.replaceChildren(link);
            else elements.readingPanelTitle.textContent = headline;
        }
        const roots = story.type === 'comment' ? [id] : (story.kids || []);
        const comments = new Map();
        const queued = new Set(roots);
        const queue = [...queued];
        let requested = 0;
        let unavailable = false;
        while (queue.length && requested < HN_COMMENT_LIMIT) {
            const batch = queue.splice(0, Math.min(8, HN_COMMENT_LIMIT - requested));
            requested += batch.length;
            const results = await Promise.allSettled(batch.map(itemID => itemID === id ? story : fetchHackerNewsItem(itemID, signal)));
            if (signal.aborted) return;
            results.forEach((result, index) => {
                if (result.status === 'rejected') {
                    unavailable = true;
                    return;
                }
                const comment = result.value;
                if (!comment) return;
                comments.set(batch[index], comment);
                for (const child of comment.kids || []) {
                    if (!queued.has(child) && Number.isSafeInteger(child) && child > 0) {
                        queued.add(child);
                        queue.push(child);
                    }
                }
            });
        }
        if (signal.aborted) return;
        if (roots.length && !comments.size && unavailable) throw new Error('Hacker News comments unavailable');
        status.textContent = !comments.size ? 'No comments yet.' : `Hacker News · ${comments.size} ${comments.size === 1 ? 'comment' : 'comments'}`;
        if (queue.length || unavailable) status.textContent += ' shown. Open in new tab for the full discussion.';
        if (comments.size) container.append(renderHackerNewsComments(roots, comments));
    } catch {
        if (!signal.aborted) status.textContent = 'Could not load Hacker News comments. Use Open in new tab to read the discussion.';
    }
}

// Keep the selected headline in place when the split changes line wrapping above it.
function setReadingPanelOpen(open) {
    if (open === !elements.readingPanel.hidden) return;
    const pane = elements.articlePane;
    const article = pane.querySelector('.article.selected');
    const paneTop = pane.getBoundingClientRect().top;
    const offset = article && article.getBoundingClientRect().top - paneTop;
    elements.readingPanel.hidden = !open;
    elements.readingWorkspace.classList.toggle('panel-open', open);
    if (!article || (!open && (offset < 0 || offset >= pane.clientHeight))) return;
    const headerHeight = article.querySelector('.article-header').offsetHeight;
    const target = Math.max(10, Math.min(offset, pane.clientHeight - headerHeight));
    pane.scrollTop += article.getBoundingClientRect().top - paneTop - target;
}

function openArticleURL(rawURL, title = 'Reading panel', opener = document.activeElement) {
    const url = safeExternalURL(rawURL);
    if (!url) return;
    if (state.linkOpenTarget !== 'panel') {
        window.open(url, '_blank', 'noopener');
        return;
    }
    state.readingPanelOpener = opener;
    elements.readingPanelTitle.textContent = title;
    elements.readingPanelExternal.href = url;
    readingPanelRequest?.abort();
    readingPanelRequest = null;
    const discussionID = hackerNewsItemID(url);
    elements.readingPanelDiscussion.hidden = !discussionID;
    elements.readingPanelFrame.hidden = Boolean(discussionID);
    elements.readingPanelNote.hidden = Boolean(discussionID);
    if (discussionID) {
        elements.readingPanelFrame.removeAttribute('src');
        readingPanelRequest = new AbortController();
        void showHackerNewsDiscussion(discussionID, readingPanelRequest.signal);
    } else {
        elements.readingPanelDiscussion.replaceChildren();
        elements.readingPanelFrame.title = title;
        elements.readingPanelFrame.src = url;
    }
    setReadingPanelOpen(true);
    closeMobileMenus();
}

function closeReadingPanel(restoreFocus = true) {
    if (elements.readingPanel.hidden) return;
    setReadingPanelOpen(false);
    readingPanelRequest?.abort();
    readingPanelRequest = null;
    elements.readingPanelDiscussion.replaceChildren();
    elements.readingPanelFrame.removeAttribute('src');
    elements.readingPanelExternal.removeAttribute('href');
    if (restoreFocus) {
        const opener = state.readingPanelOpener;
        (opener?.isConnected ? opener : elements.articlePane).focus({ preventScroll: true });
    }
    state.readingPanelOpener = null;
}

function handleArticleLinkClick(event) {
    const link = event.target.closest('a[href]');
    if (!link || state.linkOpenTarget !== 'panel' || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const url = safeExternalURL(link.href);
    if (!url) return;
    event.preventDefault();
    const articleElement = link.closest('[data-article-id]');
    const article = state.articles.find(item => String(item.id) === articleElement?.dataset.articleId);
    if (article) {
        state.selectedArticleIndex = state.articles.indexOf(article);
        elements.articlePane.querySelector('.article.selected')?.classList.remove('selected');
        articleElement.classList.add('selected');
        void markArticleRead(article);
    }
    openArticleURL(url, link.classList.contains('article-title') ? link.textContent : `${article?.title || 'Article'} — ${link.textContent}`, link);
}

function toggleSelectedArticleSaved() {
	const article = state.articles[state.selectedArticleIndex] || state.articles[0];
	if (article) void toggleArticleSaved(article);
}

function bindKeyboard() {
  document.addEventListener('keydown', event => {
		if (event.key === 'Escape' && elements.feedModal.open) {
			event.preventDefault();
			closeAddFeed();
			return;
		}
		if (event.key === 'Escape' && (document.body.classList.contains('mobile-nav-open') || document.body.classList.contains('mobile-actions-open') || document.body.classList.contains('search-open'))) {
			const searchWasOpen = document.body.classList.contains('search-open');
			event.preventDefault();
			closeMobileMenus();
			if (searchWasOpen) elements.searchViewButton.focus();
			return;
		}
    if (document.querySelector('dialog[open]')) return;
    if ((event.key === 'Escape' || event.key.toLowerCase() === 'x') && !event.metaKey && !event.ctrlKey && !event.altKey && !elements.readingPanel.hidden && (event.key === 'Escape' || !event.target.closest('input, textarea, select, [contenteditable]'))) {
        event.preventDefault();
        closeReadingPanel();
        return;
    }
    if (event.target.closest('input, textarea, select, [contenteditable]')) return;
    if (!elements.readingPanel.hidden && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        resizeReadingPanelFromKey(event);
        if (event.defaultPrevented) return;
    }
    const key = event.key.toLowerCase();
		if (event.key === '?') {
			event.preventDefault();
			return elements.shortcutsModal.showModal();
		}
		if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey) {
			event.preventDefault();
			return showSearch();
		}
		if ((event.key === '+' || (event.key === '=' && event.shiftKey)) && !event.metaKey && !event.ctrlKey && !event.altKey) {
			event.preventDefault();
			return openAddFeed();
		}
		if (event.shiftKey && key === 'a') {
			event.preventDefault();
			return requestMarkAllRead();
		}
    if (event.shiftKey && key === 'j') return moveGroup(1);
    if (event.shiftKey && key === 'k') return moveGroup(-1);
    if (key === 'j') return moveArticle(1);
    if (key === 'k') return moveArticle(-1);
    if (key === 'n') return moveFeed(1);
    if (key === 'p') return moveFeed(-1);
		if (key === 'v') return openSelectedArticleField('link');
		if (key === 'c') return openSelectedArticleField('comments_link');
		if (key === 's') {
			event.preventDefault();
			return toggleSelectedArticleSaved();
		}
		if (key === 'r') {
			event.preventDefault();
			return refreshCurrentView();
		}
  });
}

function cacheElements() {
  Object.assign(elements, {
	status: document.getElementById('status'), subscriptionList: document.getElementById('subscription-list'),
	mobileNavToggle: document.getElementById('mobile-nav-toggle'), mobileActionsToggle: document.getElementById('mobile-actions-toggle'),
	mobileMenuBackdrop: document.getElementById('mobile-menu-backdrop'), appActions: document.getElementById('app-actions'),
	statusMessage: document.getElementById('status-message'),
	favicon: document.getElementById('favicon'),
	readerLabel: document.getElementById('reader-label'), feedHeader: document.getElementById('feed-header'),
	unreadViewButton: document.getElementById('unread-view-btn'), savedViewButton: document.getElementById('saved-view-btn'),
	recentViewButton: document.getElementById('recent-view-btn'), searchForm: document.getElementById('search-form'),
	searchViewButton: document.getElementById('search-view-btn'),
	articleSearch: document.getElementById('article-search'), searchScope: document.getElementById('search-scope'),
	articlePane: document.getElementById('article-pane'), articleCount: document.getElementById('article-count'),
	markAllRead: document.getElementById('mark-all-read-btn'),
	markAllReadModal: document.getElementById('mark-all-read-modal'),
	markAllReadSummary: document.getElementById('mark-all-read-modal-summary'),
	confirmMarkAllRead: document.getElementById('confirm-mark-all-read-btn'),
	feedSettingsButton: document.getElementById('feed-settings-btn'), groupSettingsButton: document.getElementById('group-settings-btn'),
    feedModal: document.getElementById('feed-modal'), feedForm: document.getElementById('feed-form'),
    feedURL: document.getElementById('feed-url'), feedGroup: document.getElementById('feed-group'),
    feedDisplay: document.getElementById('feed-display-mode'), feedSort: document.getElementById('feed-sort-direction'),
	feedDiscoveryResults: document.getElementById('feed-discovery-results'),
    feedFormError: document.getElementById('feed-form-error'), saveFeed: document.getElementById('save-feed-btn'),
	feedSettingsModal: document.getElementById('feed-settings-modal'), feedSettingsForm: document.getElementById('feed-settings-form'),
	feedSettingsName: document.getElementById('feed-settings-name'), feedSettingsTitle: document.getElementById('feed-settings-feed-title'),
	feedSettingsGroup: document.getElementById('feed-settings-group'), feedSettingsURL: document.getElementById('feed-settings-url'),
	feedSettingsDisplay: document.getElementById('feed-settings-display-mode'),
	feedSettingsImageSize: document.getElementById('feed-settings-image-size'),
	feedSettingsSort: document.getElementById('feed-settings-sort-direction'), feedSettingsError: document.getElementById('feed-settings-error'),
	removeFeed: document.getElementById('remove-feed-btn'), saveFeedSettings: document.getElementById('save-feed-settings-btn'),
	groupSettingsModal: document.getElementById('group-settings-modal'), groupSettingsForm: document.getElementById('group-settings-form'),
	groupSettingsName: document.getElementById('group-settings-name'), groupSettingsSummary: document.getElementById('group-settings-summary'),
	groupSettingsError: document.getElementById('group-settings-error'), removeGroup: document.getElementById('remove-group-btn'),
	saveGroupSettings: document.getElementById('save-group-settings-btn'), deleteGroupModal: document.getElementById('delete-group-modal'),
	deleteGroupSummary: document.getElementById('delete-group-summary'), deleteGroupError: document.getElementById('delete-group-error'),
	confirmDeleteGroup: document.getElementById('confirm-delete-group-btn'),
    readingWorkspace: document.getElementById('reading-workspace'), readingPanel: document.getElementById('reading-panel'),
    readingPanelDivider: document.getElementById('reading-panel-divider'),
    readingPanelTitle: document.getElementById('reading-panel-title'), readingPanelFrame: document.getElementById('reading-panel-frame'),
    readingPanelExternal: document.getElementById('reading-panel-external'),
    readingPanelNote: document.getElementById('reading-panel-note'),
    readingPanelDiscussion: document.getElementById('reading-panel-discussion'),
    settingsLinkTarget: document.getElementById('settings-link-target'), settingsPanelLayout: document.getElementById('settings-panel-layout'),
    settingsModal: document.getElementById('settings-modal'), settingsForm: document.getElementById('settings-form'),
    settingsRefresh: document.getElementById('settings-refresh-interval'), settingsMax: document.getElementById('settings-max-articles'),
	settingsDisplay: document.getElementById('settings-display-mode'), settingsSort: document.getElementById('settings-sort-order'),
	settingsAuto: document.getElementById('settings-auto-refresh'), settingsFormError: document.getElementById('settings-form-error'),
	settingsReleaseCheck: document.getElementById('settings-release-check'), settingsReleaseChannel: document.getElementById('settings-release-channel'),
	settingsRefreshResult: document.getElementById('settings-refresh-result'), refreshNow: document.getElementById('refresh-now-btn'),
	saveSettings: document.getElementById('save-settings-btn'), opmlInput: document.getElementById('opml-file-input'),
	shortcutsModal: document.getElementById('shortcuts-modal'),
	releaseModal: document.getElementById('release-modal'), releaseSummary: document.getElementById('release-modal-summary'),
	releaseLink: document.getElementById('release-modal-link'),
	problemFeedsButton: document.getElementById('problem-feeds-btn'), problemFeedsModal: document.getElementById('problem-feeds-modal'),
	problemFeedsList: document.getElementById('problem-feeds-list'), deleteFeedModal: document.getElementById('delete-feed-modal'),
	deleteFeedSummary: document.getElementById('delete-feed-summary'), deleteFeedError: document.getElementById('delete-feed-error'),
	confirmDeleteFeed: document.getElementById('confirm-delete-feed-btn'),
	userList: document.getElementById('user-list'), newUserUsername: document.getElementById('new-user-username'),
	newUserPassword: document.getElementById('new-user-password'), newUserError: document.getElementById('new-user-error'),
	addUserAccount: document.getElementById('add-user-account-btn'),
	downloadBackup: document.getElementById('download-backup-btn'),
	accountModal: document.getElementById('account-modal'), accountForm: document.getElementById('account-form'),
	accountUsername: document.getElementById('account-username'), accountCurrentPassword: document.getElementById('account-current-password'),
	accountNewPassword: document.getElementById('account-new-password'), accountConfirmPassword: document.getElementById('account-confirm-password'),
	accountError: document.getElementById('account-error'), saveAccount: document.getElementById('save-account-btn'),
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  cacheElements();
	elements.mobileNavToggle.addEventListener('click', () => toggleMobileMenu('nav'));
	elements.mobileActionsToggle.addEventListener('click', () => toggleMobileMenu('actions'));
	document.getElementById('mobile-nav-close').addEventListener('click', closeMobileMenus);
	elements.mobileMenuBackdrop.addEventListener('click', closeMobileMenus);
	elements.appActions.addEventListener('click', event => {
		if (event.target.closest('button, a')) closeMobileMenus();
	});
	elements.subscriptionList.addEventListener('click', event => {
		if (event.target.closest('.group-item, .feed-item')) closeMobileMenus();
	});
	elements.savedViewButton.addEventListener('click', () => {
		closeMobileMenus();
		selectSavedArticles();
	});
	elements.unreadViewButton.addEventListener('click', () => {
		closeMobileMenus();
		selectGlobalView('unread');
	});
	elements.recentViewButton.addEventListener('click', () => {
		closeMobileMenus();
		selectGlobalView('recent');
	});
	elements.searchViewButton.addEventListener('click', toggleSearch);
	elements.searchForm.addEventListener('submit', event => {
		event.preventDefault();
		submitSearch();
	});
	window.addEventListener('resize', () => {
		if (!mobileMenuIsAvailable()) closeMobileMenus();
	});
  document.getElementById('dismiss-status-btn').addEventListener('click', () => setStatus());
  elements.status.addEventListener('mouseenter', () => clearTimeout(statusTimer));
  elements.status.addEventListener('mouseleave', scheduleStatusDismissal);
  elements.status.addEventListener('focusin', () => clearTimeout(statusTimer));
  elements.status.addEventListener('focusout', () => queueMicrotask(scheduleStatusDismissal));
  document.getElementById('add-feed-btn').addEventListener('click', openAddFeed);
	document.getElementById('account-btn').addEventListener('click', openAccount);
	document.getElementById('cancel-account-btn').addEventListener('click', () => elements.accountModal.close());
	elements.accountForm.addEventListener('submit', event => { event.preventDefault(); saveAccount(); });
  document.getElementById('cancel-feed-btn').addEventListener('click', closeAddFeed);
	elements.feedURL.addEventListener('input', clearDiscoveredFeeds);
  elements.feedForm.addEventListener('submit', event => { event.preventDefault(); saveFeed(); });
	elements.feedSettingsButton.addEventListener('click', () => openFeedSettings());
	elements.groupSettingsButton.addEventListener('click', () => openGroupSettings());
	document.getElementById('cancel-feed-settings-btn').addEventListener('click', () => elements.feedSettingsModal.close());
	elements.feedSettingsForm.addEventListener('submit', event => { event.preventDefault(); saveFeedSettings(); });
	elements.removeFeed.addEventListener('click', () => {
		const feed = state.feeds.find(item => item.id === state.editingFeedId);
		if (feed) requestDeleteFeed(feed);
	});
	document.getElementById('cancel-group-settings-btn').addEventListener('click', () => elements.groupSettingsModal.close());
	elements.groupSettingsForm.addEventListener('submit', event => { event.preventDefault(); saveGroupSettings(); });
	elements.removeGroup.addEventListener('click', requestDeleteGroup);
	document.getElementById('cancel-delete-group-btn').addEventListener('click', () => {
		const group = state.groups.find(item => item.id === state.groupPendingDeletion);
		elements.deleteGroupModal.close();
		state.groupPendingDeletion = null;
		if (group) openGroupSettings(group);
	});
	elements.confirmDeleteGroup.addEventListener('click', deletePendingGroup);
	elements.problemFeedsButton.addEventListener('click', openProblemFeeds);
	document.getElementById('close-problem-feeds-btn').addEventListener('click', () => elements.problemFeedsModal.close());
	document.getElementById('cancel-delete-feed-btn').addEventListener('click', () => {
		const feed = state.feeds.find(item => item.id === state.feedPendingDeletion);
		const returnDialog = state.feedDeletionReturnDialog;
		elements.deleteFeedModal.close();
		state.feedPendingDeletion = null;
		state.feedDeletionReturnDialog = null;
		if (returnDialog === 'feed-settings' && feed) openFeedSettings(feed);
		else if (returnDialog === 'problem-feeds') openProblemFeeds();
	});
	elements.confirmDeleteFeed.addEventListener('click', deletePendingFeed);
	const settingsButton = document.getElementById('settings-btn');
	settingsButton?.addEventListener('click', async () => {
    setFormError(elements.settingsFormError);
	elements.settingsRefreshResult.hidden = true;
    try {
      await loadSettings();
	  await loadUsers();
      elements.settingsModal.showModal();
    } catch (error) {
      setStatus(`Could not load settings: ${error.message}`, 'error');
    }
  });
	elements.addUserAccount?.addEventListener('click', addUserAccount);
	elements.downloadBackup?.addEventListener('click', () => {
		window.location.assign('/api/backup');
	});
  document.getElementById('cancel-settings-btn').addEventListener('click', () => elements.settingsModal.close());
  elements.settingsForm.addEventListener('submit', event => { event.preventDefault(); saveSettings(); });
	elements.refreshNow.addEventListener('click', refreshNow);
	document.getElementById('close-shortcuts-btn').addEventListener('click', () => elements.shortcutsModal.close());
	document.getElementById('dismiss-release-btn').addEventListener('click', () => elements.releaseModal.close());
  document.getElementById('import-btn').addEventListener('click', () => {
    elements.opmlInput.value = '';
    elements.opmlInput.click();
  });
  document.getElementById('export-btn').addEventListener('click', exportOpml);
  elements.opmlInput.addEventListener('change', handleOpmlFileSelect);
  elements.markAllRead.addEventListener('click', requestMarkAllRead);
	document.getElementById('cancel-mark-all-read-btn').addEventListener('click', () => elements.markAllReadModal.close());
	elements.confirmMarkAllRead.addEventListener('click', () => {
		elements.markAllReadModal.close();
		void markAllRead();
	});
    elements.articlePane.addEventListener('click', handleArticleLinkClick);
    bindReadingPanel();
	elements.articlePane.addEventListener('scroll', maybeLoadMoreArticles, { passive: true });
  bindKeyboard();
	try {
		await establishSyncBaseline();
	} catch {
		// A zero baseline safely reconciles all current state on the first retry.
	}
	try {
		await loadSettings();
	} catch {
		// Reading remains available with built-in defaults if settings cannot be loaded.
	}
  try {
    await loadGroups();
    await loadFeeds();
		await synchronizeClient();
	} catch (error) {
		setStatus(`Could not load feeds: ${error.message}`, 'error');
	}
	startSyncPolling();
	checkForNewRelease();
});
