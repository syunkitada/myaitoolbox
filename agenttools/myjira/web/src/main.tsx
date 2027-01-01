import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

type IssueFields = {
  project?: { key?: string };
  summary: string;
  description?: string;
  status?: { name?: string };
  assignee?: { accountId?: string };
  issuetype?: { name?: string };
  priority?: { name?: string };
  labels?: string[];
  duedate?: string;
};

type Issue = { key: string; fields: IssueFields };
type Project = { key: string; name: string };
type User = { accountId: string; displayName: string };
type Comment = { id: number; body: string; author?: { displayName?: string }; created?: string };
type IssueLink = { type?: { name?: string }; outwardIssue?: { key?: string }; inwardIssue?: { key?: string } };

const headers = { 'Content-Type': 'application/json' };
const statuses = ['To Do', 'In Progress', 'Done'];
const issueTypes = ['Task', 'Bug', 'Story', 'Epic'];
const priorities = ['Highest', 'High', 'Medium', 'Low', 'Lowest'];

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const body = await response.text();
  let data: any = undefined;
  if (body) {
    try {
      data = JSON.parse(body);
    } catch {
      data = body;
    }
  }
  if (!response.ok) {
    const message = data?.errorMessages?.[0] || data?.error || response.statusText || 'Request failed';
    throw new Error(message);
  }
  return data as T;
}

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const paths: Record<string, React.ReactNode> = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
    chevron: <path d="m7 10 5 5 5-5"/>,
    search: <><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></>,
    plus: <><path d="M12 5v14M5 12h14"/></>,
    help: <><circle cx="12" cy="12" r="9"/><path d="M9.6 9a2.5 2.5 0 1 1 4.2 1.8c-1.1 1-1.8 1.3-1.8 3"/><path d="M12 17.5h.01"/></>,
    bell: <><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1a1.7 1.7 0 0 1-2.4 2.4l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a1.7 1.7 0 0 1-3.4 0v-.2a1.7 1.7 0 0 0-2.9-1.2l-.1.1a1.7 1.7 0 0 1-2.4-2.4l.1-.1a1.7 1.7 0 0 0-1.2-2.9H4a1.7 1.7 0 0 1 0-3.4h.2a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a1.7 1.7 0 0 1 2.4-2.4l.1.1a1.7 1.7 0 0 0 2.9-1.2V2a1.7 1.7 0 0 1 3.4 0v.2a1.7 1.7 0 0 0 2.9 1.2l.1-.1a1.7 1.7 0 0 1 2.4 2.4l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.2a1.7 1.7 0 0 1 0 3.4h-.2a1.7 1.7 0 0 0-1.2 2.9Z"/></>,
    close: <><path d="m6 6 12 12M18 6 6 18"/></>,
    list: <><path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6h.01M4 12h.01M4 18h.01"/></>,
    board: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/></>,
    filter: <><path d="M4 6h16M7 12h10m-7 6h4"/><circle cx="8" cy="6" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="11" cy="18" r="1.5"/></>,
    ellipsis: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
    comment: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6.5a7.5 7.5 0 1 1 17-3Z"/></>,
    link: <><path d="M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.1 0l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1"/></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></>,
    arrow: <><path d="M7 17 17 7M8 7h9v9"/></>,
    check: <path d="m5 12 4 4L19 6"/>,
    bug: <><path d="M8 8h8v8a4 4 0 0 1-8 0Z"/><path d="M9 3 7 6m8-3 2 3M3 10h5m8 0h5M3 16h5m8 0h5M12 8v8"/></>,
    story: <><path d="M12 3 21 8v8l-9 5-9-5V8Z"/><path d="m9 9 6 6m0-6-6 6"/></>,
    epic: <><path d="m12 3 9 16H3Z"/><path d="M12 9v4m0 3h.01"/></>,
    task: <><rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 2.5 2.5L16 9"/></>,
    person: <><circle cx="12" cy="8" r="3.5"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/></>,
    activity: <><path d="M3 12h4l2-6 4 12 2-6h6"/></>,
    sliders: <><path d="M4 7h8m4 0h4M4 17h4m4 0h8"/><circle cx="14" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></>,
  };
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" {...common}>{paths[name] || paths.grid}</svg>;
}

function TypeIcon({ type }: { type?: string }) {
  const name = type?.toLowerCase() || 'task';
  return <span className={'type-icon type-' + name} title={type || 'Task'}><Icon name={name in { bug: 1, story: 1, epic: 1 } ? name : 'task'} size={14}/></span>;
}

function StatusBadge({ status }: { status?: string }) {
  const value = status || 'To Do';
  const className = value.toLowerCase().replaceAll(' ', '-');
  return <span className={'status-badge status-' + className}>{value}</span>;
}

function App() {
  const [issues, setIssues] = useState<Issue[]>([]);
  const [projects, setProjects] = useState<Project[]>([{ key: 'DEMO', name: 'Demo Project' }]);
  const [users, setUsers] = useState<User[]>([{ accountId: 'local-agent', displayName: 'Local Agent' }]);
  const [projectKey, setProjectKey] = useState('DEMO');
  const [issue, setIssue] = useState<Issue | null>(null);
  const visibleIssueKeyRef = useRef<string | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [links, setLinks] = useState<IssueLink[]>([]);
  const [query, setQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [view, setView] = useState<'issues' | 'board'>('issues');
  const [menu, setMenu] = useState<'projects' | 'filters' | null>(null);
  const [toolbarFilterOpen, setToolbarFilterOpen] = useState(false);
  const [bulkMenuOpen, setBulkMenuOpen] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<'details' | 'activity'>('details');
  const [commentText, setCommentText] = useState('');
  const [linkKey, setLinkKey] = useState('');
  const [linkFormOpen, setLinkFormOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [totalIssues, setTotalIssues] = useState(0);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusChanging, setStatusChanging] = useState(false);
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState('');
  const [creating, setCreating] = useState(false);
  const [selectedRows, setSelectedRows] = useState<string[]>([]);
  const [newSummary, setNewSummary] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newType, setNewType] = useState('Task');
  const [newPriority, setNewPriority] = useState('Medium');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const globalSearchRef = useRef<HTMLInputElement>(null);
  const issueRequestID = useRef(0);
  const activeIssueKeyRef = useRef<string | null>(null);
  const listRequestID = useRef(0);
  const creatingRef = useRef(false);
  const statusChangingRef = useRef(false);
  const linkingRef = useRef(false);
  const bulkIssueKeysRef = useRef<string[]>([]);
  const listCriteriaRef = useRef({ query, filterStatus, projectKey });

  function makeJQL(text: string, status: string, project: string) {
    const trimmed = text.trim();
    const looksLikeJQL = /^(project|status|assignee|text|summary|key)\s*(=|~)/i.test(trimmed);
    const clauses: string[] = [];
    if (trimmed && looksLikeJQL) {
      clauses.push(trimmed);
    } else if (trimmed) {
      clauses.push('text ~ ' + "'" + trimmed.replaceAll("'", ' ') + "'");
    }
    if (!/\bproject\s*=/i.test(trimmed)) clauses.unshift('project = ' + project);
    if (status) clauses.push('status = ' + "'" + status + "'");
    return clauses.join(' AND ');
  }

  async function loadIssues(text = query, status = filterStatus, project = projectKey) {
    const requestID = ++listRequestID.current;
    listCriteriaRef.current = { query: text, filterStatus: status, projectKey: project };
    setLoading(true);
    setError('');
    setSelectedRows([]);
    setBulkMenuOpen(false);
    try {
      const jql = makeJQL(text, status, project);
      const data = await request<{ issues?: Issue[]; total?: number }>('/rest/api/3/search?jql=' + encodeURIComponent(jql) + '&maxResults=100&startAt=0');
      if (requestID !== listRequestID.current) return;
      const nextIssues = data.issues || [];
      setIssues(nextIssues);
      setTotalIssues(data.total ?? nextIssues.length);
    } catch (err) {
      if (requestID !== listRequestID.current) return;
      setError(err instanceof Error ? err.message : 'Could not load issues.');
      setIssues([]);
      setTotalIssues(0);
    } finally {
      if (requestID === listRequestID.current) setLoading(false);
    }
  }

  async function loadMoreIssues() {
    if (loading || issues.length >= totalIssues) return;
    const requestID = ++listRequestID.current;
    const startAt = issues.length;
    const criteria = listCriteriaRef.current;
    setLoading(true);
    setError('');
    try {
      const jql = makeJQL(criteria.query, criteria.filterStatus, criteria.projectKey);
      const data = await request<{ issues?: Issue[]; total?: number }>('/rest/api/3/search?jql=' + encodeURIComponent(jql) + '&maxResults=100&startAt=' + startAt);
      if (requestID !== listRequestID.current) return;
      const nextIssues = data.issues || [];
      setIssues((current) => [...current, ...nextIssues]);
      setTotalIssues(data.total ?? startAt + nextIssues.length);
    } catch (err) {
      if (requestID !== listRequestID.current) return;
      setError(err instanceof Error ? err.message : 'Could not load more issues.');
    } finally {
      if (requestID === listRequestID.current) setLoading(false);
    }
  }

  async function refreshIssues() {
    const criteria = listCriteriaRef.current;
    await loadIssues(criteria.query, criteria.filterStatus, criteria.projectKey);
  }

  async function loadProjects() {
    try {
      const data = await request<Project[]>('/rest/api/3/project');
      if (data?.length) {
        setProjects(data);
        if (!data.some((project) => project.key === projectKey)) setProjectKey(data[0].key);
      }
    } catch {
      setProjects([{ key: 'DEMO', name: 'Demo Project' }]);
    }
  }

  async function loadUsers() {
    try {
      const data = await request<User[]>('/rest/api/3/users');
      if (data?.length) setUsers(data);
    } catch {
      setUsers([{ accountId: 'local-agent', displayName: 'Local Agent' }]);
    }
  }

  async function openIssue(key: string, updateRoute = true) {
    const requestID = ++issueRequestID.current;
    const previousIssueKey = visibleIssueKeyRef.current;
    let issueLoaded = false;
    activeIssueKeyRef.current = key;
    setDetailLoading(true);
    setError('');
    try {
      const next = await request<Issue>('/rest/api/3/issue/' + encodeURIComponent(key));
      if (requestID !== issueRequestID.current) return;
      setComments([]);
      setLinks([]);
      setIssue(next);
      visibleIssueKeyRef.current = next.key;
      issueLoaded = true;
      setActiveTab('details');
      setCommentText('');
      setLinkKey('');
      setLinkFormOpen(false);
      if (updateRoute) window.history.pushState(null, '', '#/issue/' + encodeURIComponent(key));
      const [commentData, linkData] = await Promise.all([
        request<{ comments?: Comment[] }>('/rest/api/3/issue/' + encodeURIComponent(key) + '/comment'),
        request<{ issueLinks?: IssueLink[] }>('/rest/api/3/issue/' + encodeURIComponent(key) + '/link'),
      ]);
      if (requestID !== issueRequestID.current) return;
      setComments(commentData.comments || []);
      setLinks(linkData.issueLinks || []);
    } catch (err) {
      if (requestID === issueRequestID.current) {
        setError(err instanceof Error ? err.message : 'Could not open issue.');
        if (!issueLoaded) {
          activeIssueKeyRef.current = previousIssueKey;
          if (!updateRoute && previousIssueKey) window.history.replaceState(null, '', '#/issue/' + encodeURIComponent(previousIssueKey));
        }
      }
    } finally {
      if (requestID === issueRequestID.current) setDetailLoading(false);
    }
  }

  useEffect(() => {
    void loadIssues('', '', 'DEMO');
    void loadProjects();
    void loadUsers();
    const syncRoute = () => {
      const match = window.location.hash.match(/^#\/issue\/(.+)$/);
      if (match) {
        try {
          void openIssue(decodeURIComponent(match[1]), false);
        } catch {
          setError('The issue URL is invalid.');
          const visibleKey = visibleIssueKeyRef.current;
          window.history.replaceState(null, '', visibleKey ? '#/issue/' + encodeURIComponent(visibleKey) : window.location.pathname + window.location.search);
        }
      } else {
        issueRequestID.current += 1;
        activeIssueKeyRef.current = null;
        visibleIssueKeyRef.current = null;
        setDetailLoading(false);
        setIssue(null);
        setComments([]);
        setLinks([]);
      }
    };
    syncRoute();
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('popstate', syncRoute);
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        globalSearchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => {
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('keydown', onShortcut);
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (createOpen && !dialog.open) dialog.showModal();
    if (!createOpen && dialog.open) dialog.close();
  }, [createOpen]);

  function updateField(field: keyof IssueFields, value: string) {
    if (!issue) return;
    const fields = { ...issue.fields };
    if (field === 'labels') fields.labels = value.split(',').map((item) => item.trim()).filter(Boolean);
    else if (field === 'assignee') fields.assignee = { accountId: value };
    else if (field === 'issuetype') fields.issuetype = { name: value };
    else if (field === 'priority') fields.priority = { name: value };
    else if (field === 'status') fields.status = { name: value };
    else fields[field] = value as never;
    setIssue({ ...issue, fields });
  }

  async function saveIssue(event: React.FormEvent) {
    event.preventDefault();
    if (!issue) return;
    const issueKey = issue.key;
    setSaving(true);
    setError('');
    try {
      await request('/rest/api/3/issue/' + encodeURIComponent(issueKey), { method: 'PUT', headers, body: JSON.stringify({ fields: issue.fields }) });
      if (activeIssueKeyRef.current === issueKey) await openIssue(issueKey, false);
      await refreshIssues();
      setNotice('Issue updated.');
    } catch (err) {
      if (activeIssueKeyRef.current === issueKey) setError(err instanceof Error ? err.message : 'Could not save issue.');
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(status: string) {
    if (!issue || statusChangingRef.current) return;
    const issueKey = issue.key;
    const id = status === 'Done' ? 'done' : status === 'In Progress' ? 'progress' : 'todo';
    statusChangingRef.current = true;
    setStatusChanging(true);
    try {
      await request('/rest/api/3/issue/' + encodeURIComponent(issueKey), { method: 'POST', headers, body: JSON.stringify({ transition: { id } }) });
      if (activeIssueKeyRef.current === issueKey) await openIssue(issueKey, false);
      await refreshIssues();
      setNotice(issueKey + ' moved to ' + status + '.');
    } catch (err) {
      if (activeIssueKeyRef.current === issueKey) setError(err instanceof Error ? err.message : 'Could not change status.');
    } finally {
      statusChangingRef.current = false;
      setStatusChanging(false);
    }
  }

  async function changeSelectedStatus(status: string) {
    const keys = [...selectedRows];
    if (keys.length === 0 || bulkSaving) return;
    const activeIssueKey = issue?.key;
    const id = status === 'Done' ? 'done' : status === 'In Progress' ? 'progress' : 'todo';
    bulkIssueKeysRef.current = keys;
    setBulkSaving(true);
    setBulkMenuOpen(false);
    let updated = 0;
    let failed = 0;
    try {
      for (const key of keys) {
        try {
          await request('/rest/api/3/issue/' + encodeURIComponent(key), { method: 'POST', headers, body: JSON.stringify({ transition: { id } }) });
          updated += 1;
        } catch {
          failed += 1;
        }
      }
      if (activeIssueKey && keys.includes(activeIssueKey) && activeIssueKeyRef.current === activeIssueKey) await openIssue(activeIssueKey, false);
      await refreshIssues();
      setNotice(failed === 0 ? updated + (updated === 1 ? ' issue moved to ' : ' issues moved to ') + status + '.' : updated + ' updated; ' + failed + ' failed.');
      if (failed > 0) setError('Some selected issues could not be updated.');
    } finally {
      bulkIssueKeysRef.current = [];
      setBulkSaving(false);
    }
  }

  async function createIssue(event: React.FormEvent) {
    event.preventDefault();
    if (creatingRef.current) return;
    const createdProjectKey = projectKey;
    const issueContextID = issueRequestID.current;
    creatingRef.current = true;
    setCreating(true);
    setCreateError('');
    try {
      const created = await request<Issue>('/rest/api/3/issue', {
        method: 'POST',
        headers,
        body: JSON.stringify({ fields: { project: { key: projectKey }, summary: newSummary.trim(), description: newDescription.trim(), issuetype: { name: newType }, priority: { name: newPriority } } }),
      });
      setCreateOpen(false);
      setNewSummary('');
      setNewDescription('');
      await refreshIssues();
      if (issueContextID === issueRequestID.current && listCriteriaRef.current.projectKey === createdProjectKey) await openIssue(created.key);
      setNotice(created.key + ' created.');
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Could not create issue.');
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }

  async function addComment(event: React.FormEvent) {
    event.preventDefault();
    if (!issue || !commentText.trim()) return;
    const issueKey = issue.key;
    const body = commentText.trim();
    setError('');
    setSaving(true);
    try {
      await request('/rest/api/3/issue/' + encodeURIComponent(issueKey) + '/comment', { method: 'POST', headers, body: JSON.stringify({ body }) });
      if (activeIssueKeyRef.current !== issueKey) {
        setNotice('Comment added to ' + issueKey + '.');
        return;
      }
      setCommentText('');
      setNotice('Comment added.');
      try {
        const data = await request<{ comments?: Comment[] }>('/rest/api/3/issue/' + encodeURIComponent(issueKey) + '/comment');
        if (activeIssueKeyRef.current === issueKey) setComments(data.comments || []);
      } catch {
        if (activeIssueKeyRef.current === issueKey) setError('Comment added, but activity could not be refreshed.');
      }
    } catch (err) {
      if (activeIssueKeyRef.current === issueKey) setError(err instanceof Error ? err.message : 'Could not add comment.');
    } finally {
      setSaving(false);
    }
  }

  async function addIssueLink() {
    if (!issue || !linkKey.trim() || linkingRef.current) return;
    const issueKey = issue.key;
    const targetKey = linkKey.trim();
    setError('');
    linkingRef.current = true;
    setLinking(true);
    try {
      await request('/rest/api/3/issueLink', { method: 'POST', headers, body: JSON.stringify({ type: { name: 'relates to' }, outwardIssue: { key: issueKey }, inwardIssue: { key: targetKey } }) });
      if (activeIssueKeyRef.current === issueKey) {
        setLinkKey('');
        setLinkFormOpen(false);
        setNotice('Issue link added.');
        try {
          const data = await request<{ issueLinks?: IssueLink[] }>('/rest/api/3/issue/' + encodeURIComponent(issueKey) + '/link');
          if (activeIssueKeyRef.current === issueKey) setLinks(data.issueLinks || []);
        } catch {
          if (activeIssueKeyRef.current === issueKey) setError('Link added, but linked issues could not be refreshed.');
        }
      } else setNotice(issueKey + ' linked to ' + targetKey + '.');
    } catch (err) {
      if (activeIssueKeyRef.current === issueKey) setError(err instanceof Error ? err.message : 'Could not link issue.');
    } finally {
      linkingRef.current = false;
      setLinking(false);
    }
  }

  function closeIssue() {
    issueRequestID.current += 1;
    activeIssueKeyRef.current = null;
    visibleIssueKeyRef.current = null;
    setDetailLoading(false);
    setIssue(null);
    setComments([]);
    setLinks([]);
    window.history.pushState(null, '', window.location.pathname + window.location.search);
  }

  function runSearch(event: React.FormEvent) {
    event.preventDefault();
    setMenu(null);
    setToolbarFilterOpen(false);
    void loadIssues(query, filterStatus);
  }

  function chooseStatus(status: string) {
    setFilterStatus(status);
    setMenu(null);
    setToolbarFilterOpen(false);
    void loadIssues(query, status);
  }

  function chooseProject(project: Project) {
    setProjectKey(project.key);
    setMenu(null);
    setToolbarFilterOpen(false);
    void loadIssues(query, filterStatus, project.key);
  }

  function changeView(nextView: 'issues' | 'board') {
    setView(nextView);
    setSelectedRows([]);
    setBulkMenuOpen(false);
    setToolbarFilterOpen(false);
    setMenu(null);
  }

  function toggleView() {
    changeView(view === 'issues' ? 'board' : 'issues');
  }

  const project = projects.find((item) => item.key === projectKey) || { key: projectKey, name: 'Project' };

  return <div className="app-shell">
    <header className="topbar">
      <button className="brand" aria-label="myjira home" onClick={() => { closeIssue(); changeView('issues'); }}>
        <span className="brand-mark"><Icon name="grid" size={20}/></span><span className="brand-name">myjira</span>
      </button>
      <nav className="global-nav" aria-label="Global navigation">
        <button className="nav-link" onClick={() => { closeIssue(); changeView('issues'); }}>Your work</button>
        <div className="nav-menu-wrap">
          <button className={'nav-link ' + (menu === 'projects' ? 'is-open' : '')} aria-expanded={menu === 'projects'} onClick={() => setMenu(menu === 'projects' ? null : 'projects')}>Projects <Icon name="chevron" size={14}/></button>
          {menu === 'projects' && <div className="menu-popover project-menu"><div className="menu-heading">Recent projects</div>{projects.map((item) => <button key={item.key} onClick={() => chooseProject(item)}><span className="project-menu-icon">{item.key.slice(0, 1)}</span><span><strong>{item.name}</strong><small>{item.key}</small></span>{item.key === projectKey && <Icon name="check" size={15}/>}</button>)}</div>}
        </div>
        <div className="nav-menu-wrap">
          <button className={'nav-link ' + (menu === 'filters' ? 'is-open' : '')} aria-expanded={menu === 'filters'} onClick={() => setMenu(menu === 'filters' ? null : 'filters')}>Filters <Icon name="chevron" size={14}/></button>
          {menu === 'filters' && <div className="menu-popover filter-menu"><div className="menu-heading">Quick filters</div><button onClick={() => chooseStatus('')}>All issues</button>{statuses.map((status) => <button key={status} onClick={() => chooseStatus(status)}>{status}</button>)}</div>}
        </div>
        <button className="nav-link optional-nav" onClick={() => changeView('board')}>Boards</button>
      </nav>
      <form className="global-search" role="search" onSubmit={runSearch}>
        <Icon name="search" size={17}/>
        <input ref={globalSearchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search issues" aria-label="Search issues" />
        <kbd>⌘ K</kbd>
      </form>
      <button className="top-create" onClick={() => { setCreateError(''); setCreateOpen(true); }}><Icon name="plus" size={17}/><span>Create</span></button>
      <div className="top-actions">
        <button className="icon-button" aria-label="Help and resources" title="Help and resources" onClick={() => setNotice('Search by text or use JQL fields such as project, status, assignee, text, summary, and key.')}><Icon name="help"/></button>
        <button className="icon-button notification-button" aria-label="Notifications" title="Notifications" onClick={() => setNotice('No new notifications.')}><Icon name="bell"/><span className="notification-dot"/></button>
        <button className="avatar avatar-top" aria-label="Account: Local Agent" onClick={() => setNotice('Signed in as Local Agent.')}>LA</button>
      </div>
    </header>

    <div className="workspace">
      <aside className="project-sidebar" aria-label="Project navigation">
        <button className="sidebar-project" onClick={() => setMenu(menu === 'projects' ? null : 'projects')}>
          <span className="project-avatar">{project.key.slice(0, 1)}</span>
          <span className="sidebar-project-copy"><strong>{project.name}</strong><small>Software project</small></span>
          <Icon name="ellipsis" size={18}/>
        </button>
        <div className="sidebar-section-label">PROJECT</div>
        <nav className="project-nav">
          <button className={view === 'issues' ? 'selected' : ''} onClick={() => changeView('issues')}><Icon name="list"/> <span>Issues</span></button>
          <button className={view === 'board' ? 'selected' : ''} onClick={() => changeView('board')}><Icon name="board"/> <span>Board</span></button>
          <button className="sidebar-filter" onClick={() => { changeView('issues'); chooseStatus('To Do'); }}><span className="sidebar-subicon"><Icon name="filter" size={15}/></span><span>To do</span></button>
          <button className="sidebar-filter" onClick={() => { changeView('issues'); chooseStatus('In Progress'); }}><span className="sidebar-subicon"><Icon name="activity" size={15}/></span><span>In progress</span></button>
        </nav>
        <div className="sidebar-divider"/>
        <div className="sidebar-footer">
          <button onClick={() => setNotice('Project settings are managed in the local myjira server.')}><Icon name="settings"/><span>Project settings</span></button>
          <div className="sidebar-build"><span className="build-status"/> Local workspace</div>
        </div>
        <button className="collapse-sidebar" aria-label="Collapse project navigation" title="Collapse navigation"><Icon name="chevron" size={16}/></button>
      </aside>

      <main className={'main-content ' + (issue ? 'with-drawer' : '')}>
        <div className="breadcrumbs"><span>Projects</span><span className="crumb-sep">/</span><span>{project.name}</span><span className="crumb-sep">/</span><strong>{view === 'board' ? 'Board' : 'Issues'}</strong></div>
        <div className="page-heading">
          <div><h1>{view === 'board' ? 'Board' : 'Issues'}</h1><p>{view === 'board' ? 'Track work through each stage.' : 'Plan, track, and manage work in ' + project.key + '.'}</p></div>
          <div className="heading-actions"><button className="secondary-button" onClick={toggleView}><Icon name={view === 'issues' ? 'board' : 'list'} size={16}/>{view === 'issues' ? 'Board' : 'List'}</button><button className="primary-button" onClick={() => { setCreateError(''); setCreateOpen(true); }}><Icon name="plus" size={17}/> Create issue</button></div>
        </div>

        <section className="work-panel" aria-label={view === 'board' ? 'Issue board' : 'Issue list'}>
          <div className="list-toolbar">
            <div className="filter-tabs" aria-label="Filter issues by status">
              <button className={filterStatus === '' ? 'active' : ''} onClick={() => chooseStatus('')}>All issues</button>
              {statuses.map((status) => <button key={status} className={filterStatus === status ? 'active' : ''} onClick={() => chooseStatus(status)}>{status}</button>)}
            </div>
            <div className="toolbar-actions">
              <div className="toolbar-filter-wrap">
                <button className="toolbar-icon" title="Filter issues" aria-label="Filter issues" aria-haspopup="true" aria-controls="toolbar-filter-menu" aria-expanded={toolbarFilterOpen} onClick={() => { setMenu(null); setToolbarFilterOpen(!toolbarFilterOpen); }}><Icon name="filter" size={17}/></button>
                {toolbarFilterOpen && <div id="toolbar-filter-menu" className="menu-popover toolbar-filter-menu" role="group" aria-label="Filter issues"><div className="menu-heading">Filter issues</div><button aria-pressed={filterStatus === ''} onClick={() => chooseStatus('')}>All issues</button>{statuses.map((status) => <button key={status} aria-pressed={filterStatus === status} onClick={() => chooseStatus(status)}>{status}</button>)}</div>}
              </div>
              <button className="toolbar-icon" title="View options" aria-label="View options" onClick={toggleView}><Icon name="sliders" size={17}/></button>
              <span className="toolbar-separator"/>
              {selectedRows.length > 0 && <span className="selection-count">{selectedRows.length} selected</span>}
              <div className="bulk-actions-wrap">
                <button className="toolbar-icon" title={selectedRows.length ? 'Bulk actions for selected issues' : 'Select issues to enable bulk actions'} aria-label="Bulk actions for selected issues" aria-haspopup="true" aria-controls="bulk-action-menu" aria-expanded={bulkMenuOpen} disabled={selectedRows.length === 0 || bulkSaving} onClick={() => setBulkMenuOpen(!bulkMenuOpen)}><Icon name="ellipsis" size={18}/></button>
                {bulkMenuOpen && <div id="bulk-action-menu" className="menu-popover bulk-action-menu" role="group" aria-label="Bulk issue actions"><div className="menu-heading">Set status for {selectedRows.length} selected</div>{statuses.map((status) => <button key={status} onClick={() => void changeSelectedStatus(status)}>{status}</button>)}</div>}
              </div>
            </div>
          </div>
          {error && <div className="inline-alert" role="alert">{error}</div>}
          {notice && <div className="notice" role="status"><Icon name="check" size={16}/>{notice}<button aria-label="Dismiss notification" onClick={() => setNotice('')}><Icon name="close" size={15}/></button></div>}
          {view === 'issues' ? <IssueTable issues={issues} loading={loading} bulkSaving={bulkSaving} selectedRows={selectedRows} onSelect={(key, checked) => setSelectedRows((current) => checked ? [...new Set([...current, key])] : current.filter((item) => item !== key))} onOpen={(key) => void openIssue(key)} onCreate={() => setCreateOpen(true)}/> : <IssueBoard issues={issues} loading={loading} onOpen={(key) => void openIssue(key)}/>}
        </section>
        <div className="list-footer"><span>{loading ? 'Loading issues…' : issues.length < totalIssues ? 'Showing ' + issues.length + ' of ' + totalIssues + ' issues' : issues.length + (issues.length === 1 ? ' issue' : ' issues')}</span><div className="list-footer-actions">{issues.length < totalIssues && <button disabled={loading} onClick={() => void loadMoreIssues()}>Load more</button>}<button disabled={loading} onClick={() => void loadIssues()}><Icon name="activity" size={14}/> Refresh</button></div></div>
      </main>

      {issue && <IssueDrawer issue={issue} users={users} comments={comments} links={links} activeTab={activeTab} loading={detailLoading} saving={saving} statusChanging={statusChanging} bulkStatusChanging={bulkSaving && bulkIssueKeysRef.current.includes(issue.key)} linking={linking} error={error} commentText={commentText} linkKey={linkKey} linkFormOpen={linkFormOpen} onClose={closeIssue} onTab={setActiveTab} onField={updateField} onSave={saveIssue} onStatus={changeStatus} onCommentText={setCommentText} onComment={addComment} onLinkKey={setLinkKey} onLinkForm={setLinkFormOpen} onLink={addIssueLink} onOpenIssue={(key) => void openIssue(key)}/>}
    </div>

    <dialog ref={dialogRef} className="create-dialog" onCancel={(event) => { if (creating) event.preventDefault(); else setCreateOpen(false); }} onClose={() => setCreateOpen(false)}>
      <form onSubmit={createIssue}>
        <div className="dialog-header"><div><div className="dialog-eyebrow">{project.key} · Create issue</div><h2>Create issue</h2></div><button type="button" className="icon-button" aria-label="Close create issue dialog" disabled={creating} onClick={() => setCreateOpen(false)}><Icon name="close"/></button></div>
        <div className="dialog-body">
          {createError && <div className="inline-alert" role="alert">{createError}</div>}
          <div className="field-row"><label>Project<select disabled={creating} value={projectKey} onChange={(event) => chooseProject(projects.find((item) => item.key === event.target.value) || project)}>{projects.map((item) => <option key={item.key} value={item.key}>{item.name} ({item.key})</option>)}</select></label><label>Issue type<select disabled={creating} value={newType} onChange={(event) => setNewType(event.target.value)}>{issueTypes.map((type) => <option key={type}>{type}</option>)}</select></label></div>
          <label>Summary <span className="required-mark">*</span><input autoFocus required disabled={creating} value={newSummary} onChange={(event) => setNewSummary(event.target.value)} placeholder="What needs to be done?"/></label>
          <label>Description<textarea disabled={creating} value={newDescription} onChange={(event) => setNewDescription(event.target.value)} placeholder="Add more details…" rows={5}/></label>
          <label>Priority<select disabled={creating} value={newPriority} onChange={(event) => setNewPriority(event.target.value)}>{priorities.map((priority) => <option key={priority}>{priority}</option>)}</select></label>
        </div>
        <div className="dialog-footer"><button type="button" className="secondary-button" disabled={creating} onClick={() => setCreateOpen(false)}>Cancel</button><button type="submit" className="primary-button" disabled={!newSummary.trim() || creating}><Icon name="plus" size={16}/>{creating ? 'Creating…' : 'Create'}</button></div>
      </form>
    </dialog>
  </div>;
}

function IssueTable({ issues, loading, bulkSaving, selectedRows, onSelect, onOpen, onCreate }: { issues: Issue[]; loading: boolean; bulkSaving: boolean; selectedRows: string[]; onSelect: (key: string, checked: boolean) => void; onOpen: (key: string) => void; onCreate: () => void }) {
  if (loading && issues.length === 0) return <div className="loading-state"><span className="spinner"/>Loading issues…</div>;
  if (issues.length === 0) return <div className="empty-state"><span className="empty-icon"><Icon name="list" size={24}/></span><h2>No issues found</h2><p>Try adjusting your search or create a new issue for this project.</p><button className="primary-button" onClick={onCreate}><Icon name="plus" size={16}/> Create issue</button></div>;
  return <div className="table-scroll"><table className="issue-table"><thead><tr><th className="select-column"><input type="checkbox" aria-label="Select all visible issues" disabled={bulkSaving || loading} checked={issues.length > 0 && issues.every((item) => selectedRows.includes(item.key))} onChange={(event) => issues.forEach((item) => onSelect(item.key, event.target.checked))}/></th><th>Type</th><th>Key</th><th>Summary</th><th>Assignee</th><th>Priority</th><th>Status</th></tr></thead><tbody>{issues.map((item) => <tr key={item.key} className={selectedRows.includes(item.key) ? 'row-selected' : ''}>
    <td className="select-column"><input type="checkbox" aria-label={'Select ' + item.key} disabled={bulkSaving || loading} checked={selectedRows.includes(item.key)} onChange={(event) => onSelect(item.key, event.target.checked)}/></td>
    <td><TypeIcon type={item.fields.issuetype?.name}/></td>
    <td><button className="issue-key" onClick={() => onOpen(item.key)}>{item.key}</button></td>
    <td><button className="issue-summary-link" onClick={() => onOpen(item.key)}>{item.fields.summary}</button></td>
    <td><Assignee value={item.fields.assignee?.accountId}/></td>
    <td><Priority value={item.fields.priority?.name}/></td>
    <td><StatusBadge status={item.fields.status?.name}/></td>
  </tr>)}</tbody></table></div>;
}

function IssueBoard({ issues, loading, onOpen }: { issues: Issue[]; loading: boolean; onOpen: (key: string) => void }) {
  if (loading && issues.length === 0) return <div className="loading-state"><span className="spinner"/>Loading issues…</div>;
  if (issues.length === 0) return <div className="empty-state"><span className="empty-icon"><Icon name="board" size={24}/></span><h2>Nothing on the board yet</h2><p>Create an issue to start tracking work.</p></div>;
  return <div className="board-grid">{statuses.map((status) => {
    const items = issues.filter((item) => (item.fields.status?.name || 'To Do') === status);
    return <section className="board-column" key={status} aria-label={status + ' column'}><div className="board-column-head"><span className={'board-status-mark mark-' + status.toLowerCase().replaceAll(' ', '-')}/><h2>{status}</h2><span className="board-count">{items.length}</span></div><div className="board-cards">{items.map((item) => <button className="issue-card" key={item.key} onClick={() => onOpen(item.key)}><span className="card-summary">{item.fields.summary}</span><span className="card-meta"><span><TypeIcon type={item.fields.issuetype?.name}/><span className="issue-key-text">{item.key}</span></span><span className="card-priority"><Priority value={item.fields.priority?.name}/></span></span><span className="card-bottom"><Assignee value={item.fields.assignee?.accountId}/><span className="card-label">{item.fields.labels?.[0] || ''}</span></span></button>)}{items.length === 0 && <p className="column-empty">No issues</p>}</div></section>;
  })}</div>;
}

function Assignee({ value }: { value?: string }) {
  if (!value) return <span className="unassigned"><span className="unassigned-avatar"><Icon name="person" size={13}/></span>Unassigned</span>;
  const label = value === 'local-agent' ? 'Local Agent' : value;
  return <span className="assignee"><span className="avatar avatar-small">{label.slice(0, 2).toUpperCase()}</span>{label}</span>;
}

function Priority({ value }: { value?: string }) {
  const priority = value || 'Medium';
  return <span className={'priority priority-' + priority.toLowerCase()}><span className="priority-mark">{priority === 'Highest' || priority === 'High' ? '↑' : priority === 'Low' || priority === 'Lowest' ? '↓' : '—'}</span>{priority}</span>;
}

function IssueDrawer({ issue, users, comments, links, activeTab, loading, saving, statusChanging, bulkStatusChanging, linking, error, commentText, linkKey, linkFormOpen, onClose, onTab, onField, onSave, onStatus, onCommentText, onComment, onLinkKey, onLinkForm, onLink, onOpenIssue }: {
  issue: Issue; users: User[]; comments: Comment[]; links: IssueLink[]; activeTab: 'details' | 'activity'; loading: boolean; saving: boolean; statusChanging: boolean; bulkStatusChanging: boolean; linking: boolean; error: string; commentText: string; linkKey: string; linkFormOpen: boolean;
  onClose: () => void; onTab: (tab: 'details' | 'activity') => void; onField: (field: keyof IssueFields, value: string) => void; onSave: (event: React.FormEvent) => void; onStatus: (status: string) => void;
  onCommentText: (value: string) => void; onComment: (event: React.FormEvent) => void; onLinkKey: (value: string) => void; onLinkForm: (open: boolean) => void; onLink: () => void; onOpenIssue: (key: string) => void;
}) {
  const status = issue.fields.status?.name || 'To Do';
  return <aside className="issue-drawer" aria-label={'Issue details for ' + issue.key}>
    <div className="drawer-topbar"><span className="drawer-project"><span className="mini-project-icon">{issue.fields.project?.key?.slice(0, 1) || 'D'}</span>{issue.fields.project?.key || 'DEMO'}</span><span className="drawer-top-actions"><button className="icon-button" aria-label="Close issue details" title="Close" onClick={onClose}><Icon name="close"/></button></span></div>
    <div className="drawer-scroll">
      {loading && <div className="drawer-loading"><span className="spinner"/>Loading issue…</div>}
      <div className="drawer-issue-meta"><span className="breadcrumb-link">{issue.fields.project?.key || 'DEMO'}</span><span>/</span><span>{issue.key}</span><button className="copy-key" title="Copy issue key" disabled={loading} onClick={() => void navigator.clipboard?.writeText(issue.key)}><Icon name="link" size={14}/></button></div>
      <div className="drawer-title-row"><TypeIcon type={issue.fields.issuetype?.name}/><h2>{issue.fields.summary || 'Untitled issue'}</h2></div>
      <div className="drawer-actions"><label className={'status-select-wrap status-control-' + status.toLowerCase().replaceAll(' ', '-') }><select value={status} aria-label="Issue status" disabled={loading || saving || statusChanging || bulkStatusChanging} onChange={(event) => onStatus(event.target.value)}>{statuses.map((item) => <option key={item}>{item}</option>)}</select><Icon name="chevron" size={14}/></label><button className="secondary-button" disabled={loading} onClick={() => onTab('activity')}><Icon name="comment" size={15}/> Add comment</button></div>
      <div className="drawer-tabs" role="tablist" aria-label="Issue sections"><button role="tab" aria-selected={activeTab === 'details'} className={activeTab === 'details' ? 'active' : ''} disabled={loading} onClick={() => onTab('details')}>Details</button><button role="tab" aria-selected={activeTab === 'activity'} className={activeTab === 'activity' ? 'active' : ''} disabled={loading} onClick={() => onTab('activity')}>Activity <span className="tab-count">{comments.length}</span></button></div>
      {error && <div className="inline-alert drawer-alert" role="alert">{error}</div>}
      {activeTab === 'details' ? <form className="details-form" onSubmit={onSave}>
        <fieldset className="details-edit-fields" disabled={saving || loading || statusChanging || bulkStatusChanging}>
        <div className="detail-section"><h3>Summary</h3><input aria-label="Summary" value={issue.fields.summary || ''} onChange={(event) => onField('summary', event.target.value)} required/></div>
        <div className="detail-section"><h3>Description</h3><textarea aria-label="Description" value={issue.fields.description || ''} onChange={(event) => onField('description', event.target.value)} placeholder="Add a description…" rows={4}/></div>
        <div className="detail-section"><h3>Details</h3><div className="details-grid">
          <label>Assignee<select value={issue.fields.assignee?.accountId || ''} onChange={(event) => onField('assignee', event.target.value)}><option value="">Unassigned</option>{issue.fields.assignee?.accountId && !users.some((user) => user.accountId === issue.fields.assignee?.accountId) && <option value={issue.fields.assignee.accountId}>{issue.fields.assignee.accountId}</option>}{users.map((user) => <option key={user.accountId} value={user.accountId}>{user.displayName}</option>)}</select></label>
          <label>Priority<select value={issue.fields.priority?.name || 'Medium'} onChange={(event) => onField('priority', event.target.value)}>{priorities.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label>Issue type<select value={issue.fields.issuetype?.name || 'Task'} onChange={(event) => onField('issuetype', event.target.value)}>{issueTypes.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label>Due date<input type="date" value={issue.fields.duedate || ''} onChange={(event) => onField('duedate', event.target.value)}/></label>
          <label className="wide-field">Labels<input value={(issue.fields.labels || []).join(', ')} onChange={(event) => onField('labels', event.target.value)} placeholder="Add labels, separated by commas"/></label>
        </div></div>
        <div className="detail-section links-section"><div className="section-heading"><h3>Linked issues</h3><button type="button" className="small-action" disabled={linking} onClick={() => onLinkForm(!linkFormOpen)}><Icon name="plus" size={14}/> Link</button></div>
          {linkFormOpen && <div className="link-form"><input aria-label="Issue key to link" placeholder="DEMO-123" value={linkKey} disabled={linking} onChange={(event) => onLinkKey(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (linkKey.trim()) onLink(); } }}/><button className="primary-button" type="button" onClick={onLink} disabled={!linkKey.trim() || linking}>{linking ? 'Adding…' : 'Add'}</button></div>}
          {links.length === 0 ? <p className="muted-empty">No linked issues</p> : <div className="linked-list">{links.map((item, index) => { const target = item.outwardIssue?.key === issue.key ? item.inwardIssue?.key : item.outwardIssue?.key; return <div key={target || index} className="linked-row"><Icon name="link" size={14}/><span>{item.type?.name || 'relates to'}</span><button type="button" onClick={() => target && onOpenIssue(target)}>{target || 'Unknown issue'}</button><Icon name="arrow" size={14}/></div>; })}</div>}
        </div>
        </fieldset>
        <div className="details-save"><span>Changes save to this issue.</span><button className="primary-button" type="submit" disabled={saving || loading || statusChanging || bulkStatusChanging}>{saving ? 'Saving…' : 'Save changes'}</button></div>
      </form> : <div className="activity-panel">
        <form className="comment-composer" onSubmit={onComment}><div className="comment-compose-row"><span className="avatar avatar-small">LA</span><textarea aria-label="Add a comment" placeholder="Add a comment…" value={commentText} disabled={saving || loading} onChange={(event) => onCommentText(event.target.value)} rows={3}/></div><div className="comment-compose-footer"><span>Comment as Local Agent</span><button className="primary-button" type="submit" disabled={!commentText.trim() || saving || loading}><Icon name="comment" size={15}/>{saving ? 'Adding…' : 'Add comment'}</button></div></form>
        <div className="activity-heading"><h3>Comments</h3></div>
        {comments.length === 0 ? <div className="activity-empty"><span className="empty-icon"><Icon name="comment" size={20}/></span><p>No comments yet. Add a comment to start the conversation.</p></div> : <div className="comment-list">{comments.slice().reverse().map((item) => <article className="comment-item" key={item.id}><span className="avatar avatar-small">{(item.author?.displayName || 'LA').slice(0, 2).toUpperCase()}</span><div className="comment-body"><div className="comment-author"><strong>{item.author?.displayName || 'Local Agent'}</strong><time>{formatDate(item.created)}</time></div><p>{item.body}</p></div></article>)}</div>}
      </div>}
    </div>
  </aside>;
}

function formatDate(value?: string) {
  if (!value) return 'Just now';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

createRoot(document.getElementById('root')!).render(<App/>);
