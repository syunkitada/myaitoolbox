import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

type Page = { id: number; space: string; title: string; body: string; parentId: number; updated: string };
type Comment = { id: number; body: string; author: string; created: string };
type APIError = { error?: string };

async function errorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as APIError;
    if (payload.error) return payload.error;
  } catch {
    // Use the status code when the server did not return JSON.
  }
  return `Request failed (${response.status})`;
}

function App() {
  const [pages, setPages] = useState<Page[]>([]);
  const [selected, setSelected] = useState<Page | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [query, setQuery] = useState('');
  const [comments, setComments] = useState<Comment[]>([]);
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');

  async function load(search = query) {
    const response = await fetch(`/api/search?q=${encodeURIComponent(search)}`);
    if (!response.ok) throw new Error(await errorMessage(response));
    setPages((await response.json()) as Page[]);
  }

  async function open(page: Page, updateRoute = true) {
    const response = await fetch(`/api/pages/${page.id}/comments`);
    if (!response.ok) throw new Error(await errorMessage(response));
    const nextComments = (await response.json()) as Comment[];
    setSelected(page);
    setTitle(page.title);
    setBody(page.body);
    setComments(nextComments);
    if (updateRoute) window.history.replaceState(null, '', `#/page/${page.id}`);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    try {
      const response = await fetch(selected ? `/api/pages/${selected.id}` : '/api/pages', {
        method: selected ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selected ? { title: title.trim(), body } : { space: 'DEMO', title: title.trim(), body }),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      const page = selected ? { ...selected, title: title.trim(), body } : ((await response.json()) as Page);
      await open(page);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save page');
    }
  }

  async function addComment(event: React.FormEvent) {
    event.preventDefault();
    if (!selected) return;
    setError('');
    try {
      const response = await fetch(`/api/pages/${selected.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: comment }),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      setComment('');
      await open(selected);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not add comment');
    }
  }

  useEffect(() => {
    async function initialize() {
      try {
        await load('');
        const match = window.location.hash.match(/^#\/page\/(\d+)$/);
        if (!match) return;
        const response = await fetch(`/api/pages/${match[1]}`);
        if (!response.ok) throw new Error(await errorMessage(response));
        await open((await response.json()) as Page, false);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not load pages');
      }
    }
    void initialize();
  }, []);

  return <main>
    <header><h1>myconfluence</h1><span>Local Confluence API and MCP playground</span></header>
    <aside>
      <h2>DEMO Space</h2>
      <form onSubmit={event => { event.preventDefault(); void load().catch(cause => setError(String(cause))); }}>
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search pages" />
        <button>Search</button>
      </form>
      <button onClick={() => { setSelected(null); setTitle(''); setBody(''); setError(''); window.history.replaceState(null, '', window.location.pathname + window.location.search); }}>＋ New page</button>
      {pages.map(page => <button className="item" key={page.id} onClick={() => { void open(page).catch(cause => setError(String(cause))); }}>{page.title}</button>)}
    </aside>
    <section>
      {error && <p className="error" role="alert">{error}</p>}
      <form onSubmit={save}>
        <input className="title" value={title} onChange={event => setTitle(event.target.value)} placeholder="Page title" required />
        <textarea value={body} onChange={event => setBody(event.target.value)} placeholder="Write page content…" />
        <button>Save page</button>
      </form>
      {selected && <>
        <h2>Comments</h2>
        {comments.map(item => <p className="comment" key={item.id}><b>{item.author}</b> · {item.body}</p>)}
        <form onSubmit={addComment}>
          <input value={comment} onChange={event => setComment(event.target.value)} placeholder="Add a comment" required />
          <button>Comment</button>
        </form>
      </>}
    </section>
    <footer>HTTP API: <code>/api</code> · MCP: <code>/mcp</code></footer>
  </main>;
}

createRoot(document.getElementById('root')!).render(<App />);
