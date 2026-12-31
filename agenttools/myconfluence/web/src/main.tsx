import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

type Page = { id: number; space: string; title: string; body: string; parentId: number; updated: string };
type Comment = { id: number; body: string; author: string; created: string };
type Space = { key: string; name: string };
type APIError = { error?: string };
type IconName = 'menu' | 'search' | 'plus' | 'chevronDown' | 'chevronRight' | 'home' | 'clock' | 'star' | 'space' | 'page' | 'edit' | 'share' | 'more' | 'help' | 'bell' | 'settings' | 'close' | 'comment' | 'arrowRight' | 'globe' | 'check';

const iconPaths: Record<IconName, React.ReactNode> = {
  menu: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
  search: <><circle cx="10.8" cy="10.8" r="6.3" /><path d="m16 16 4.2 4.2" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  chevronDown: <><path d="m6 9 6 6 6-6" /></>,
  chevronRight: <><path d="m9 18 6-6-6-6" /></>,
  home: <><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  star: <><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z" /></>,
  space: <><rect x="3.5" y="3.5" width="17" height="17" rx="3" /><path d="M8 16V8h2.5l3 5V8H16v8h-2.5l-3-5v5z" /></>,
  page: <><path d="M6 3.5h8l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20z" /><path d="M14 3.5V8h4M9 12h6M9 15.5h6" /></>,
  edit: <><path d="m4 16.5-.8 4.3 4.3-.8L19 8.5 15.5 5z" /><path d="m13.8 6.7 3.5 3.5" /></>,
  share: <><path d="M12 15V3m0 0L8 7m4-4 4 4" /><path d="M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7" /></>,
  more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.6 2.6 0 1 1 4.5 1.8c-1.1 1.1-2 1.4-2 3M12 17.5h.01" /></>,
  bell: <><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.6a8 8 0 0 1-1.5.9l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.5-.9l-1.7.6-1.4-2.4 1.4-1.1a7 7 0 0 1 0-1.8l-1.4-1.1 1.4-2.4 1.7.6a8 8 0 0 1 1.5-.9l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.5.9l1.7-.6 1.4 2.4-1.4 1.1a7 7 0 0 1 0 1.8Z" transform="translate(-1 -1)" /></>,
  close: <><path d="m6 6 12 12M18 6 6 18" /></>,
  comment: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-5.5a7.5 7.5 0 1 1 17-4Z" /></>,
  arrowRight: <><path d="M4 12h15m-6-6 6 6-6 6" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3.5 12h17M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
  check: <><path d="m5 12 4.5 4.5L19 7" /></>,
};

function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return <svg className={className} aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{iconPaths[name]}</svg>;
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as APIError;
    if (payload.error) return payload.error;
  } catch {
    // Use the status code when the server did not return JSON.
  }
  return `Request failed (${response.status})`;
}

function formatDate(value: string): string {
  if (!value) return 'Just now';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}

function App() {
  const [pages, setPages] = useState<Page[]>([]);
  const [searchResults, setSearchResults] = useState<Page[]>([]);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [currentSpaceKey, setCurrentSpaceKey] = useState('DEMO');
  const [selected, setSelected] = useState<Page | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [comments, setComments] = useState<Comment[]>([]);
  const [comment, setComment] = useState('');
  const [commentSaving, setCommentSaving] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [activeView, setActiveView] = useState<'overview' | 'recent'>('overview');
  const [shareCopied, setShareCopied] = useState(false);
  const [pageTreeOpen, setPageTreeOpen] = useState(true);
  const [spacePickerOpen, setSpacePickerOpen] = useState(false);
  const searchRequestId = useRef(0);
  const viewRequestId = useRef(0);
  const routeHash = useRef(window.location.hash);
  const hasUnsavedChangesRef = useRef(false);

  useLayoutEffect(() => {
    hasUnsavedChangesRef.current = Boolean(comment.trim()) || (editing && (selected ? title !== selected.title || body !== selected.body : Boolean(title || body)));
  }, [comment, editing, selected, title, body]);

  function confirmDiscardChanges() {
    return !hasUnsavedChangesRef.current || window.confirm('Discard your unpublished changes?');
  }

  function replaceRoute(hash: string) {
    routeHash.current = hash;
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
  }

  async function loadPages() {
    const response = await fetch('/api/pages');
    if (!response.ok) throw new Error(await errorMessage(response));
    setPages((await response.json()) as Page[]);
  }

  async function loadSpaces() {
    const response = await fetch('/api/spaces');
    if (!response.ok) throw new Error(await errorMessage(response));
    setSpaces((await response.json()) as Space[]);
  }

  async function search(term: string): Promise<Page[]> {
    const response = await fetch(`/api/search?q=${encodeURIComponent(term)}`);
    if (!response.ok) throw new Error(await errorMessage(response));
    return (await response.json()) as Page[];
  }

  async function open(page: Page, updateRoute = true, skipDiscardConfirmation = false) {
    if (!skipDiscardConfirmation && !confirmDiscardChanges()) return;
    setEditing(false);
    const requestId = ++viewRequestId.current;
    searchRequestId.current += 1;
    const response = await fetch(`/api/pages/${page.id}/comments`);
    if (requestId !== viewRequestId.current) return;
    if (!response.ok) throw new Error(await errorMessage(response));
    const nextComments = (await response.json()) as Comment[];
    if (requestId !== viewRequestId.current) return;
    setComments(nextComments);
    setComment('');
    setSelected(page);
    setCurrentSpaceKey(page.space);
    setTitle(page.title);
    setBody(page.body);
    setEditing(false);
    setActiveView('overview');
    setPageTreeOpen(true);
    setError('');
    setSidebarOpen(false);
    setSpacePickerOpen(false);
    if (updateRoute) replaceRoute(`#/page/${page.id}`);
  }

  function showHome(skipDiscardConfirmation = false) {
    if (!skipDiscardConfirmation && !confirmDiscardChanges()) return;
    viewRequestId.current += 1;
    searchRequestId.current += 1;
    setSelected(null);
    setTitle('');
    setBody('');
    setComments([]);
    setEditing(false);
    setActiveView('overview');
    setQuery('');
    setSubmittedQuery('');
    setSearchResults([]);
    setError('');
    setSidebarOpen(false);
    setSpacePickerOpen(false);
    replaceRoute('');
    void loadPages().catch(cause => setError(cause instanceof Error ? cause.message : 'Could not load pages'));
  }

  function createPage() {
    if (!confirmDiscardChanges()) return;
    viewRequestId.current += 1;
    searchRequestId.current += 1;
    setSelected(null);
    setTitle('');
    setBody('');
    setComments([]);
    setEditing(true);
    setActiveView('overview');
    setPageTreeOpen(true);
    setQuery('');
    setSubmittedQuery('');
    setSearchResults([]);
    setError('');
    setSidebarOpen(false);
    setSpacePickerOpen(false);
    replaceRoute('#/create');
  }

  function cancelEdit() {
    if (selected) {
      setTitle(selected.title);
      setBody(selected.body);
      setEditing(false);
      setError('');
      return;
    }
    showHome(true);
  }

  function showRecent() {
    if (!confirmDiscardChanges()) return;
    viewRequestId.current += 1;
    searchRequestId.current += 1;
    setSelected(null);
    setTitle('');
    setBody('');
    setComments([]);
    setEditing(false);
    setActiveView('recent');
    setPageTreeOpen(true);
    setQuery('');
    setSubmittedQuery('');
    setSearchResults([]);
    setError('');
    setSidebarOpen(false);
    setSpacePickerOpen(false);
    replaceRoute('');
    void loadPages().catch(cause => setError(cause instanceof Error ? cause.message : 'Could not load pages'));
  }

  function switchSpace(spaceKey: string) {
    if (!confirmDiscardChanges()) return;
    viewRequestId.current += 1;
    searchRequestId.current += 1;
    setCurrentSpaceKey(spaceKey);
    setSelected(null);
    setTitle('');
    setBody('');
    setComments([]);
    setEditing(false);
    setActiveView('overview');
    setQuery('');
    setSubmittedQuery('');
    setSearchResults([]);
    setSpacePickerOpen(false);
    setSidebarOpen(false);
    setError('');
    replaceRoute('');
    void loadPages().catch(cause => setError(cause instanceof Error ? cause.message : 'Could not load pages'));
  }

  function toggleSpacePicker() {
    const nextOpen = !spacePickerOpen;
    setSpacePickerOpen(nextOpen);
    if (nextOpen) void loadSpaces().catch(cause => setError(cause instanceof Error ? cause.message : 'Could not load spaces'));
  }

  async function sharePage() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 1800);
    } catch {
      setError('Could not copy the page link. Copy the address from your browser instead.');
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const requestId = viewRequestId.current;
    let activeRequestId = requestId;
    setError('');
    setSaving(true);
    try {
      const response = await fetch(selected ? `/api/pages/${selected.id}` : '/api/pages', {
        method: selected ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selected ? { title: title.trim(), body } : { space: currentSpaceKey, title: title.trim(), body }),
      });
      if (!response.ok) throw new Error(await errorMessage(response));

      let page: Page;
      if (selected) {
        const refreshed = await fetch(`/api/pages/${selected.id}`);
        if (!refreshed.ok) throw new Error(await errorMessage(refreshed));
        page = (await refreshed.json()) as Page;
      } else {
        page = (await response.json()) as Page;
      }
      if (requestId === viewRequestId.current) {
        const opening = open(page, true, true);
        activeRequestId = viewRequestId.current;
        await opening;
        if (activeRequestId === viewRequestId.current) {
          setQuery('');
          setSearchResults([]);
        }
      }
      await loadPages();
    } catch (cause) {
      if (activeRequestId === viewRequestId.current) setError(cause instanceof Error ? cause.message : 'Could not save page');
    } finally {
      setSaving(false);
    }
  }

  async function addComment(event: React.FormEvent) {
    event.preventDefault();
    if (!selected || commentSaving) return;
    const requestId = viewRequestId.current;
    let activeRequestId = requestId;
    let commentPosted = false;
    setError('');
    setCommentSaving(true);
    try {
      const response = await fetch(`/api/pages/${selected.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: comment.trim() }),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      commentPosted = true;
      if (requestId === viewRequestId.current) {
        setComment('');
        const opening = open(selected);
        activeRequestId = viewRequestId.current;
        await opening;
      }
    } catch (cause) {
      if (activeRequestId === viewRequestId.current) setError(commentPosted ? 'Comment was posted, but the page could not be refreshed.' : cause instanceof Error ? cause.message : 'Could not add comment');
    } finally {
      setCommentSaving(false);
    }
  }

  useEffect(() => {
    async function syncRoute() {
      const nextHash = window.location.hash;
      if (!confirmDiscardChanges()) {
        replaceRoute(routeHash.current);
        return;
      }
      routeHash.current = nextHash;
      const requestId = ++viewRequestId.current;
      const match = nextHash.match(/^#\/page\/(\d+)$/);
      if (!match) {
        searchRequestId.current += 1;
        setSelected(null);
        setTitle('');
        setBody('');
        setComments([]);
        setComment('');
        setEditing(nextHash === '#/create');
        setActiveView('overview');
        setQuery('');
        setSubmittedQuery('');
        setSearchResults([]);
        setError('');
        return;
      }
      try {
        const response = await fetch(`/api/pages/${match[1]}`);
        if (requestId !== viewRequestId.current) return;
        if (!response.ok) throw new Error(await errorMessage(response));
        const page = (await response.json()) as Page;
        if (requestId !== viewRequestId.current) return;
        await open(page, false, true);
      } catch (cause) {
        if (requestId === viewRequestId.current) setError(cause instanceof Error ? cause.message : 'Could not load page');
      }
    }

    async function initialize() {
      const requestId = viewRequestId.current;
      const initialHash = window.location.hash;
      try {
        await Promise.all([loadPages(), loadSpaces()]);
        if (requestId === viewRequestId.current && initialHash) await syncRoute();
      } catch (cause) {
        if (requestId === viewRequestId.current) setError(cause instanceof Error ? cause.message : 'Could not load pages');
      }
    }

    function confirmBeforeUnload(event: BeforeUnloadEvent) {
      if (!hasUnsavedChangesRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    }

    void initialize();
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('beforeunload', confirmBeforeUnload);
    return () => {
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('beforeunload', confirmBeforeUnload);
    };
  }, []);

  async function searchPages(event: React.FormEvent) {
    event.preventDefault();
    if (!confirmDiscardChanges()) return;
    viewRequestId.current += 1;
    setError('');
    const requestId = ++searchRequestId.current;
    const term = query.trim();
    setQuery(term);
    setSubmittedQuery('');
    setSearchResults([]);
    try {
      setActiveView('recent');
      setSelected(null);
      setEditing(false);
      replaceRoute('');
      const results = await search(term);
      if (requestId !== searchRequestId.current) return;
      setSearchResults(results);
      setSubmittedQuery(term);
    } catch (cause) {
      if (requestId === searchRequestId.current) setError(cause instanceof Error ? cause.message : 'Could not search pages');
    }
  }

  const space = selected?.space ?? currentSpaceKey;
  const spaceName = spaces.find(item => item.key === space)?.name ?? space;

  return <div className="app-shell">
    <header className="topbar">
      <button className="icon-button mobile-menu" aria-label={sidebarOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={sidebarOpen} onClick={() => { setSidebarOpen(open => !open); setSpacePickerOpen(false); }}><Icon name="menu" /></button>
      <button className="brand" onClick={showHome} aria-label="Go to space overview">
        <span className="brand-mark"><Icon name="space" size={21} /></span>
        <span className="brand-name">Confluence</span>
      </button>
      <form className="top-search" onSubmit={searchPages} role="search">
        <Icon name="search" size={17} />
        <input aria-label="Search pages" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search Confluence" />
        {query && <button type="button" className="search-clear" aria-label="Clear search" onClick={() => { searchRequestId.current += 1; setQuery(''); setSubmittedQuery(''); setSearchResults([]); }}><Icon name="close" size={15} /></button>}
        <button className="search-submit" type="submit">Search</button>
      </form>
      <div className="top-actions">
        <button className="create-button" onClick={createPage}><Icon name="plus" size={17} /><span>Create</span></button>
        <span className="profile-avatar" aria-label="Local user" title="Local user">L</span>
      </div>
    </header>

    {sidebarOpen && <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => { setSidebarOpen(false); setSpacePickerOpen(false); }} />}
    <div className="app-body">
      <aside className={`sidebar${sidebarOpen ? ' sidebar-open' : ''}`} aria-label="Space navigation">
        <div className="space-switcher-wrap">
          <button className="space-switcher" aria-haspopup="menu" aria-expanded={spacePickerOpen} onClick={toggleSpacePicker}>
            <span className="space-avatar">{spaceName.slice(0, 1).toUpperCase()}</span>
            <span className="space-switcher-copy"><b>{spaceName}</b><small>{space}</small></span>
            <Icon name="chevronDown" size={16} />
          </button>
          {spacePickerOpen && <div className="space-picker" role="menu" aria-label="Choose a space">{spaces.map(item => <button key={item.key} className={item.key === space ? 'space-picker-item selected' : 'space-picker-item'} role="menuitem" onClick={() => switchSpace(item.key)}><span>{item.name}</span><small>{item.key}</small></button>)}</div>}
        </div>

        <nav className="primary-nav" aria-label="Main navigation">
          <button className={!selected && !editing && activeView === 'overview' ? 'nav-item active' : 'nav-item'} onClick={showHome}><Icon name="home" /><span>For you</span></button>
          <button className={!selected && !editing && activeView === 'recent' ? 'nav-item active' : 'nav-item'} onClick={showRecent}><Icon name="clock" /><span>Recent</span></button>
        </nav>

        <div className="sidebar-divider" />
        <div className="sidebar-heading"><span>SPACE</span><button className="small-icon-button" aria-label="Create page" onClick={createPage}><Icon name="plus" size={16} /></button></div>
        <nav className="space-nav" aria-label={`${space} navigation`}>
          <button className="nav-item" onClick={showHome}><Icon name="globe" /><span>Overview</span></button>
          <button className={!selected && activeView === 'recent' ? 'nav-item section-active' : 'nav-item'} aria-expanded={pageTreeOpen} onClick={() => { if (!selected && activeView === 'recent') { setPageTreeOpen(open => !open); } else { showRecent(); } }}><Icon name="page" /><span>Pages</span><Icon className={pageTreeOpen ? 'tree-caret tree-caret-open' : 'tree-caret'} name="chevronRight" size={15} /></button>
        </nav>
        {pageTreeOpen && <div className="page-tree" aria-label="Pages in this space">
          {pages.filter(page => page.space === space).map(page => <button key={page.id} className={`tree-item${selected?.id === page.id ? ' tree-active' : ''}`} onClick={() => { void open(page).catch(cause => setError(String(cause))); }} title={page.title}><Icon name="page" size={15} /><span>{page.title}</span></button>)}
          {!pages.some(page => page.space === space) && <p className="tree-empty">Pages you create will appear here.</p>}
        </div>}
        <button className="sidebar-create" onClick={createPage}><Icon name="plus" size={16} /> Create a page</button>
      </aside>

      <main className="main-pane">
        <div className="main-inner">
          <div className="breadcrumbs" aria-label="Breadcrumb">
            <button onClick={showHome}>Spaces</button><Icon name="chevronRight" size={14} />
            <button onClick={showHome}>{spaceName}</button>
            {selected && <><Icon name="chevronRight" size={14} /><span>{selected.title || 'Untitled page'}</span></>}
            {editing && !selected && <><Icon name="chevronRight" size={14} /><span>New page</span></>}
          </div>

          {error && <p className="error" role="alert">{error}</p>}

          {editing ? <section className="editor-view" aria-label="Page editor">
            <form onSubmit={save}>
              <div className="editor-topline"><span className="editor-label"><Icon name="edit" size={16} /> Editing page</span><span className="draft-indicator"><span /> Draft</span></div>
              <label className="field-label" htmlFor="page-title">Page title</label>
              <input id="page-title" className="title-input" value={title} onChange={event => setTitle(event.target.value)} placeholder="Give your page a title" required autoFocus />
              <label className="field-label body-label" htmlFor="page-body">Content</label>
              <textarea id="page-body" className="body-editor" value={body} onChange={event => setBody(event.target.value)} placeholder="Start writing your page…" />
              <p className="editor-hint">Your changes are saved to this local Confluence space.</p>
              <div className="editor-actions">
                <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Publishing…' : 'Publish'}</button>
                <button type="button" className="secondary-button" onClick={cancelEdit} disabled={saving}>Cancel</button>
              </div>
            </form>
          </section> : selected ? <article className="page-view">
            <div className="page-actions">
              <div className="page-status"><span className="status-dot" /> Published</div>
              <div className="page-action-buttons">
                <button className="secondary-button compact-button" onClick={() => setEditing(true)}><Icon name="edit" size={16} /><span>Edit</span></button>
                <button className="icon-button bordered-icon" aria-label={shareCopied ? 'Link copied' : 'Copy page link'} title={shareCopied ? 'Link copied' : 'Copy page link'} onClick={() => void sharePage()}><Icon name={shareCopied ? 'check' : 'share'} size={16} /></button>
              </div>
            </div>
            <h1 className="page-title">{selected.title || 'Untitled page'}</h1>
            <div className="page-byline"><span className="mini-avatar">L</span><span>Local user</span><span className="byline-dot">·</span><span>Updated {formatDate(selected.updated)}</span><span className="byline-dot">·</span><span>Space: {spaceName}</span></div>
            <div className="page-content">{selected.body ? selected.body : <p className="empty-page">This page is empty. Select Edit to add content.</p>}</div>
            <div className="page-feedback"><button className="text-action" onClick={() => document.getElementById('comment-input')?.focus()}><Icon name="comment" size={16} /> Add a comment</button></div>

            <section className="comments-section" aria-labelledby="comments-heading">
              <h2 id="comments-heading">Comments <span>{comments.length}</span></h2>
              {comments.length ? <div className="comment-list">{comments.map(item => <div className="comment-row" key={item.id}>
                <span className="comment-avatar">{item.author.slice(0, 1).toUpperCase()}</span>
                <div className="comment-card"><div className="comment-meta"><b>{item.author}</b><span>{formatDate(item.created)}</span></div><p>{item.body}</p></div>
              </div>)}</div> : <p className="no-comments">No comments yet. Start a conversation about this page.</p>}
              <form className="comment-form" onSubmit={addComment}>
                <span className="comment-avatar current-avatar">L</span>
                <div className="comment-compose"><label htmlFor="comment-input">Add a comment</label><textarea id="comment-input" value={comment} onChange={event => setComment(event.target.value)} placeholder="Write a comment…" required rows={2} /><div className="comment-compose-actions"><span>Comments are attached to this page.</span><button className="primary-button" type="submit" disabled={!comment.trim() || commentSaving}>{commentSaving ? 'Commenting…' : 'Comment'}</button></div></div>
              </form>
            </section>
          </article> : activeView === 'recent' ? <section className="recent-view">
            <div className="recent-view-heading"><div><p className="eyebrow">{submittedQuery ? 'SEARCH' : 'SPACE CONTENT'}</p><h1>{submittedQuery ? 'Search results' : 'Recent pages'}</h1><p>{submittedQuery ? `Pages matching “${submittedQuery}”` : `Browse pages in ${spaceName}.`}</p></div><button className="primary-button" onClick={createPage}><Icon name="plus" size={17} /> Create a page</button></div>
            {(submittedQuery ? searchResults : pages.filter(page => page.space === space)).length ? <div className="recent-pages">{(submittedQuery ? searchResults : pages.filter(page => page.space === space)).map(page => <button className="recent-page-row" key={page.id} onClick={() => { void open(page).catch(cause => setError(String(cause))); }}>
              <span className="recent-page-icon"><Icon name="page" size={18} /></span><span className="recent-page-copy"><b>{page.title}</b><small>{page.space} · Edited {formatDate(page.updated)}</small></span><Icon name="chevronRight" size={17} />
            </button>)}</div> : <div className="empty-state"><div className="empty-state-icon"><Icon name="search" size={23} /></div><h3>{submittedQuery ? 'No matching pages' : 'No pages yet'}</h3><p>{submittedQuery ? 'Try another title or keyword.' : 'Create a page to start collecting useful information here.'}</p>{!submittedQuery && <button className="primary-button" onClick={createPage}><Icon name="plus" size={16} /> Create your first page</button>}</div>}
          </section> : <section className="overview-view">
            <div className="overview-heading"><div className="overview-icon"><Icon name="space" size={24} /></div><div><p className="eyebrow">SPACE OVERVIEW</p><h1>{spaceName}</h1><p>Pages and notes for this space.</p></div><button className="primary-button overview-create" onClick={createPage}><Icon name="plus" size={17} /> Create a page</button></div>
            <div className="overview-content">
              <div className="overview-main-column">
                <div className="section-title-row"><div><h2>Recent pages</h2><p>Pages updated most recently in this space</p></div><button className="text-action" onClick={showRecent}>View all <Icon name="arrowRight" size={15} /></button></div>
                {pages.filter(page => page.space === space).length ? <div className="recent-pages">{pages.filter(page => page.space === space).map(page => <button className="recent-page-row" key={page.id} onClick={() => { void open(page).catch(cause => setError(String(cause))); }}>
                  <span className="recent-page-icon"><Icon name="page" size={18} /></span><span className="recent-page-copy"><b>{page.title}</b><small>Edited {formatDate(page.updated)}</small></span><Icon name="chevronRight" size={17} />
                </button>)}</div> : <div className="empty-state"><div className="empty-state-icon"><Icon name="page" size={23} /></div><h3>Your space is ready</h3><p>Create a page to share notes, plans, and useful information with your team.</p><button className="primary-button" onClick={createPage}><Icon name="plus" size={16} /> Create your first page</button></div>}
              </div>
              <aside className="overview-aside"><div className="info-card"><div className="info-card-icon"><Icon name="space" size={18} /></div><h3>About this space</h3><p>A shared home for project notes, documentation, and team knowledge.</p><div className="info-card-divider" /><div className="space-detail"><span>Space key</span><b>{space}</b></div><div className="space-detail"><span>Pages</span><b>{pages.filter(page => page.space === space).length}</b></div></div></aside>
            </div>
          </section>}
        </div>
        <footer className="app-footer"><span>myconfluence</span><span className="footer-separator">·</span><span>HTTP API <code>/api</code></span><span className="footer-separator">·</span><span>MCP <code>/mcp</code></span></footer>
      </main>
    </div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
