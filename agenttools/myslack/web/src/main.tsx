import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Check,
  ChevronDown,
  Hash,
  LoaderCircle,
  Menu,
  MessageCircle,
  Plus,
  Search,
  Send,
  Smile,
  SmilePlus,
  UserPlus,
  UsersRound,
  X,
} from 'lucide-react';
import './style.css';

type User = { id: string; name: string };
type Channel = { id: string; name: string };
type Reaction = { name: string; count: number; users?: string[] };
type Message = {
  ts: string;
  channel: string;
  user: string;
  text: string;
  thread_ts?: string;
  reactions?: Reaction[];
  web_url?: string;
};
type ApiResult = { ok?: boolean; error?: string; [key: string]: unknown };

const reactionOptions = [
  { name: 'thumbsup', emoji: '👍' },
  { name: 'heart', emoji: '❤️' },
  { name: 'laughing', emoji: '😂' },
  { name: 'tada', emoji: '🎉' },
  { name: 'eyes', emoji: '👀' },
];
const reactionGlyphs: Record<string, string> = Object.fromEntries(
  reactionOptions.map((reaction) => [reaction.name, reaction.emoji]),
);

function readRoute() {
  try {
    const route = new URL(window.location.hash.slice(1), window.location.origin);
    const match = route.pathname.match(/^\/channel\/(.+)$/);
    return {
      channel: match ? decodeURIComponent(match[1]) : '',
      message: route.searchParams.get('message') || '',
    };
  } catch {
    return { channel: '', message: '' };
  }
}

function routeToChannel(channelId: string, messageId = '') {
  const route = '#/channel/' + encodeURIComponent(channelId) +
    (messageId ? '?message=' + encodeURIComponent(messageId) : '');
  window.history.replaceState(null, '', route);
}

function parseTimestamp(timestamp: string) {
  const seconds = Number(timestamp.split('.')[0]);
  return new Date(seconds * 1000);
}

function messageTime(timestamp: string) {
  const date = parseTimestamp(timestamp);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
}

function messageDateKey(timestamp: string) {
  const date = parseTimestamp(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return [date.getFullYear(), date.getMonth(), date.getDate()].join('-');
}

function messageDateLabel(timestamp: string) {
  const date = parseTimestamp(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return '今日';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return '昨日';
  return date.toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' });
}

function getUserName(userId: string, users: User[]) {
  return users.find((user) => user.id === userId)?.name || userId;
}

function Avatar({ user, size = 'normal' }: { user: User | undefined; size?: 'normal' | 'small' }) {
  const name = user?.name || '?';
  const initials = name.trim().split(/\s+/).map((part) => part[0] || '').slice(0, 2).join('').toUpperCase();
  const palette = ['#6f4d9b', '#1b7f79', '#ba653d', '#4366a5', '#9a4f73', '#69783e'];
  const colorIndex = Array.from(user?.id || name).reduce((sum, character) => sum + character.charCodeAt(0), 0) % palette.length;

  return (
    <span className={'avatar avatar-' + size} style={{ backgroundColor: palette[colorIndex] }} aria-hidden="true">
      {initials || '?'}
    </span>
  );
}

function MessageItem({
  message,
  users,
  currentUserId,
  replyCount,
  highlighted = false,
  reactionPickerOpen = false,
  onReply,
  onToggleReaction,
  onOpenReactionPicker,
  onAddReaction,
}: {
  message: Message;
  users: User[];
  currentUserId: string;
  replyCount?: number;
  highlighted?: boolean;
  reactionPickerOpen?: boolean;
  onReply?: () => void;
  onToggleReaction: (message: Message, reactionName: string) => void;
  onOpenReactionPicker?: () => void;
  onAddReaction?: (message: Message, reactionName: string) => void;
}) {
  const author = users.find((user) => user.id === message.user);

  return (
    <article id={'message-' + message.ts} className={'message-row' + (highlighted ? ' message-highlighted' : '')}>
      <Avatar user={author} />
      <div className="message-content">
        <div className="message-meta">
          <strong>{author?.name || message.user}</strong>
          {message.user === currentUserId && <span className="you-tag">あなた</span>}
          <time dateTime={parseTimestamp(message.ts).toISOString()}>{messageTime(message.ts)}</time>
        </div>
        <p className="message-text">{message.text}</p>
        {(Boolean(message.reactions?.length) || onReply) && (
          <div className="message-footer">
            {message.reactions?.map((reaction) => {
              const reacted = reaction.users?.includes(currentUserId) || false;
              return (
                <button
                  type="button"
                  className={'reaction-chip' + (reacted ? ' reaction-selected' : '')}
                  aria-label={reaction.name + ' ' + reaction.count + '件のリアクション'}
                  aria-pressed={reacted}
                  key={reaction.name}
                  onClick={() => onToggleReaction(message, reaction.name)}
                >
                  <span aria-hidden="true">{reactionGlyphs[reaction.name] || ':' + reaction.name + ':'}</span>
                  <span>{reaction.count}</span>
                </button>
              );
            })}
            {onOpenReactionPicker && (
              <div className="reaction-picker-wrap">
                <button
                  type="button"
                  className="reaction-add"
                  aria-label="リアクションを追加"
                  aria-expanded={reactionPickerOpen}
                  onClick={onOpenReactionPicker}
                >
                  <SmilePlus size={16} aria-hidden="true" />
                </button>
                {reactionPickerOpen && onAddReaction && (
                  <div className="reaction-picker" role="group" aria-label="リアクションを選択">
                    {reactionOptions.map((reaction) => (
                      <button
                        type="button"
                        key={reaction.name}
                        aria-label={reaction.name}
                        onClick={() => onAddReaction(message, reaction.name)}
                      >
                        {reaction.emoji}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {onReply && (
              <button type="button" className="thread-link" onClick={onReply}>
                <MessageCircle size={15} aria-hidden="true" />
                {replyCount ? replyCount + '件の返信' : '返信する'}
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

function Composer({
  value,
  onChange,
  onSend,
  placeholder,
  sending,
  compact = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  placeholder: string;
  sending: boolean;
  compact?: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);

  function insertEmoji(emoji: string) {
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? value.length;
    const end = textarea?.selectionEnd ?? value.length;
    const nextValue = value.slice(0, start) + emoji + value.slice(end);
    onChange(nextValue);
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (value.trim() && !sending) onSend();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (value.trim() && !sending) onSend();
    }
  }

  return (
    <form className={'composer' + (compact ? ' composer-compact' : '')} onSubmit={handleSubmit}>
      <label className="sr-only" htmlFor={compact ? 'thread-message-input' : 'channel-message-input'}>
        {placeholder}
      </label>
      <textarea
        id={compact ? 'thread-message-input' : 'channel-message-input'}
        ref={textareaRef}
        rows={compact ? 2 : 3}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        disabled={sending}
      />
      <div className="composer-toolbar">
        <div className="composer-tools">
          <div className="emoji-picker-wrap">
            <button
              className="composer-tool"
              type="button"
              aria-label="絵文字を追加"
              aria-expanded={emojiOpen}
              onClick={() => setEmojiOpen((open) => !open)}
            >
              <Smile size={18} aria-hidden="true" />
            </button>
            {emojiOpen && (
              <div className="composer-emoji-picker" role="group" aria-label="絵文字を選択">
                {reactionOptions.map((reaction) => (
                  <button type="button" key={reaction.name} aria-label={reaction.name} onClick={() => insertEmoji(reaction.emoji)}>
                    {reaction.emoji}
                  </button>
                ))}
              </div>
            )}
          </div>
          <span className="composer-hint">Enterで送信 · Shift + Enterで改行</span>
        </div>
        <button
          className="send-button"
          type="submit"
          aria-label="メッセージを送信"
          disabled={!value.trim() || sending}
        >
          {sending ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : <Send size={17} aria-hidden="true" />}
        </button>
      </div>
    </form>
  );
}

function App() {
  const initialRoute = readRoute();
  const [users, setUsers] = useState<User[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [userId, setUserId] = useState('UALICE');
  const [channelId, setChannelId] = useState(initialRoute.channel || 'CGENERAL');
  const [messages, setMessages] = useState<Message[]>([]);
  const [messageText, setMessageText] = useState('');
  const [threadText, setThreadText] = useState('');
  const [threadId, setThreadId] = useState('');
  const [targetMessage, setTargetMessage] = useState(initialRoute.message);
  const [highlightedMessage, setHighlightedMessage] = useState('');
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Message[]>([]);
  const [searchActive, setSearchActive] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<'channel' | 'user' | null>(null);
  const [dialogValue, setDialogValue] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [dialogBusy, setDialogBusy] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [reactionPickerFor, setReactionPickerFor] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [compactNavigation, setCompactNavigation] = useState(() => window.matchMedia('(max-width: 850px)').matches);
  const [tokens, setTokens] = useState<Record<string, string>>(() => {
    const defaults = { UALICE: 'xoxb-alice-local', UBOB: 'xoxb-bob-local' };
    try {
      return { ...defaults, ...JSON.parse(localStorage.getItem('myslack.tokens') || '{}') };
    } catch {
      return defaults;
    }
  });
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const profileWrapRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const feedRef = useRef<HTMLElement>(null);
  const threadMessagesRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const threadStickToBottomRef = useRef(true);

  const activeUser = users.find((user) => user.id === userId);
  const activeChannel = channels.find((channel) => channel.id === channelId);
  const rootMessages = useMemo(() => messages.filter((message) => !message.thread_ts), [messages]);
  const threadRoot = messages.find((message) => message.ts === threadId);
  const threadReplies = useMemo(() => messages.filter((message) => message.thread_ts === threadId), [messages, threadId]);

  useEffect(() => {
    localStorage.setItem('myslack.tokens', JSON.stringify(tokens));
  }, [tokens]);

  useEffect(() => {
    let alive = true;
    const token = tokens[userId];
    const load = async () => {
      try {
        const [usersResponse, channelsResponse, historyResponse] = await Promise.all([
          fetch('/api/users.list').then((response) => response.json()),
          fetch('/api/conversations.list').then((response) => response.json()),
          fetch('/api/conversations.history', {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + token,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams({ channel: channelId }),
          }).then((response) => response.json()),
        ]);
        if (!alive) return;
        setUsers(usersResponse.members || []);
        setChannels(channelsResponse.channels || []);
        setMessages(historyResponse.messages || []);
        if (!channelsResponse.channels?.some((channel: Channel) => channel.id === channelId) && channelsResponse.channels?.[0]) {
          setChannelId(channelsResponse.channels[0].id);
        }
        if (historyResponse.ok === false) throw new Error(String(historyResponse.error || 'チャンネルを読み込めませんでした。'));
        setError('');
      } catch (cause) {
        if (alive) setError(cause instanceof Error ? cause.message : 'データを読み込めませんでした。');
      } finally {
        if (alive) setIsLoading(false);
      }
    };

    setIsLoading(true);
    void load();
    const events = new EventSource('/events');
    events.onmessage = () => void load();
    events.onerror = () => {
      // EventSource retries automatically; the current view stays usable while it reconnects.
    };
    return () => {
      alive = false;
      events.close();
    };
  }, [channelId, tokens, userId]);

  useEffect(() => {
    if (targetMessage) {
      const target = messages.find((message) => message.ts === targetMessage);
      if (!target) return;
      if (target.thread_ts) threadStickToBottomRef.current = false;
      if (target.thread_ts && threadId !== target.thread_ts) {
        setThreadId(target.thread_ts);
        return;
      }
      const element = document.getElementById('message-' + targetMessage);
      if (!element) return;
      stickToBottomRef.current = false;
      element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedMessage(targetMessage);
      window.setTimeout(() => setHighlightedMessage((current) => current === targetMessage ? '' : current), 1800);
      setTargetMessage('');
      return;
    }
    if (!messages.length || !stickToBottomRef.current) return;
    const frame = requestAnimationFrame(() => {
      const feed = feedRef.current;
      if (feed) feed.scrollTo({ top: feed.scrollHeight, behavior: 'auto' });
    });
    return () => cancelAnimationFrame(frame);
  }, [messages, targetMessage, threadId]);

  useEffect(() => {
    if (!threadId || !threadStickToBottomRef.current) return;
    const frame = requestAnimationFrame(() => {
      const threadMessages = threadMessagesRef.current;
      if (threadMessages) threadMessages.scrollTo({ top: threadMessages.scrollHeight, behavior: 'auto' });
    });
    return () => cancelAnimationFrame(frame);
  }, [threadId, threadReplies]);

  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (dialog) setDialog(null);
      else if (searchActive) setSearchActive(false);
      else if (profileOpen) setProfileOpen(false);
      else if (threadId) setThreadId('');
      else if (sidebarOpen) setSidebarOpen(false);
      setReactionPickerFor('');
    }
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [dialog, profileOpen, searchActive, sidebarOpen, threadId]);

  useEffect(() => {
    if (!searchActive && !profileOpen) return;
    function closeMenus(event: PointerEvent) {
      const target = event.target as Node;
      if (searchActive && !searchWrapRef.current?.contains(target)) setSearchActive(false);
      if (profileOpen && !profileWrapRef.current?.contains(target)) setProfileOpen(false);
    }
    document.addEventListener('pointerdown', closeMenus);
    return () => document.removeEventListener('pointerdown', closeMenus);
  }, [profileOpen, searchActive]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 850px)');
    function syncNavigationMode() {
      setCompactNavigation(media.matches);
      if (!media.matches) setSidebarOpen(false);
    }
    media.addEventListener('change', syncNavigationMode);
    return () => media.removeEventListener('change', syncNavigationMode);
  }, []);

  useEffect(() => {
    if (!compactNavigation || !sidebarOpen || dialog) return;
    const frame = requestAnimationFrame(() => {
      const currentChannel = sidebarRef.current?.querySelector<HTMLButtonElement>('.channel-active');
      const firstItem = sidebarRef.current?.querySelector<HTMLButtonElement>('.channel-link, .add-channel-link, .sidebar-add-button');
      (currentChannel || firstItem)?.focus();
    });
    function keepFocusInSidebar(event: KeyboardEvent) {
      if (event.key !== 'Tab' || !sidebarRef.current) return;
      const items = Array.from(sidebarRef.current.querySelectorAll('button:not(:disabled)')) as HTMLButtonElement[];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const focusIsOutside = !sidebarRef.current.contains(document.activeElement);
      if (focusIsOutside) {
        if (document.activeElement !== document.body && document.activeElement !== document.documentElement) return;
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener('keydown', keepFocusInSidebar);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', keepFocusInSidebar);
      if (window.matchMedia('(max-width: 850px)').matches) mobileMenuButtonRef.current?.focus();
    };
  }, [compactNavigation, dialog, sidebarOpen]);

  useEffect(() => {
    if (!dialog) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLInputElement>('input')?.focus());
    function trapFocus(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setDialog(null);
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const items = Array.from(dialogRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled)')) as HTMLElement[];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener('keydown', trapFocus);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', trapFocus);
      previouslyFocused?.focus();
    };
  }, [dialog]);

  function openChannel(nextChannelId: string, messageId = '') {
    const channelChanged = nextChannelId !== channelId;
    stickToBottomRef.current = true;
    setChannelId(nextChannelId);
    if (channelChanged) {
      setMessages([]);
      setIsLoading(true);
    }
    setThreadId('');
    setReactionPickerFor('');
    setSearchActive(false);
    setSidebarOpen(false);
    setTargetMessage(messageId);
    routeToChannel(nextChannelId, messageId);
  }

  async function requestApi<T extends ApiResult = ApiResult>(path: string, data: Record<string, string>) {
    const response = await fetch('/api/' + path, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + tokens[userId],
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(data),
    });
    const result = await response.json() as T;
    if (!response.ok || result.ok === false) {
      throw new Error(String(result.error || 'リクエストに失敗しました。'));
    }
    return result;
  }

  async function sendMessage(text: string, replyTo = '') {
    if (!text.trim()) return false;
    setIsSending(true);
    setError('');
    try {
      await requestApi('chat.postMessage', {
        channel: channelId,
        text: text.trim(),
        ...(replyTo ? { thread_ts: replyTo } : {}),
      });
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'メッセージを送信できませんでした。');
      return false;
    } finally {
      setIsSending(false);
    }
  }

  async function toggleReaction(message: Message, reactionName: string) {
    const hasReaction = message.reactions?.some(
      (reaction) => reaction.name === reactionName && reaction.users?.includes(userId),
    );
    try {
      await requestApi(hasReaction ? 'reactions.remove' : 'reactions.add', {
        timestamp: message.ts,
        name: reactionName,
      });
      setReactionPickerFor('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'リアクションを更新できませんでした。');
    }
  }

  async function searchMessages(event: React.FormEvent) {
    event.preventDefault();
    if (!query.trim()) {
      searchInputRef.current?.focus();
      return;
    }
    setError('');
    try {
      const result = await requestApi<{ ok?: boolean; error?: string; messages?: Message[] }>('search.messages', {
        query: query.trim(),
      });
      setSearchResults(result.messages || []);
      setSearchActive(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '検索できませんでした。');
    }
  }

  function openSearchResult(message: Message) {
    const rootId = message.thread_ts || message.ts;
    openChannel(message.channel, message.ts);
    if (message.thread_ts) {
      threadStickToBottomRef.current = true;
      setThreadId(message.thread_ts);
    }
    setTargetMessage(message.ts || rootId);
  }

  function openThread(messageId: string) {
    threadStickToBottomRef.current = true;
    setThreadId(messageId);
  }

  function sendThreadReply() {
    if (!threadRoot) return;
    threadStickToBottomRef.current = true;
    void sendMessage(threadText, threadRoot.ts).then((sent) => sent && setThreadText(''));
  }

  function startDialog(kind: 'channel' | 'user') {
    setDialog(kind);
    setDialogValue('');
    setDialogError('');
    setProfileOpen(false);
  }

  async function createItem(event: React.FormEvent) {
    event.preventDefault();
    const value = dialogValue.trim();
    if (!value || !dialog || dialogBusy) return;
    setDialogBusy(true);
    setDialogError('');
    try {
      if (dialog === 'channel') {
        const created = await requestApi<{ ok?: boolean; error?: string; id: string; name: string }>('conversations.create', { name: value });
        const newChannel = { id: created.id, name: created.name };
        setChannels((current) => [...current.filter((channel) => channel.id !== newChannel.id), newChannel].sort((a, b) => a.name.localeCompare(b.name)));
        setDialog(null);
        openChannel(newChannel.id);
      } else {
        const created = await requestApi<{ ok?: boolean; error?: string; id: string; name: string; token: string }>('users.create', { name: value });
        setTokens((current) => ({ ...current, [created.id]: created.token }));
        setUsers((current) => [...current, { id: created.id, name: created.name }].sort((a, b) => a.name.localeCompare(b.name)));
        setDialog(null);
        setUserId(created.id);
      }
    } catch (cause) {
      setDialogError(cause instanceof Error ? cause.message : '作成できませんでした。');
    } finally {
      setDialogBusy(false);
    }
  }

  const activeChannelName = activeChannel?.name || 'channel';
  const visibleSearchResults = searchResults;

  return (
    <div className="app-shell">
      <header className="app-topbar">
        <button
          className="mobile-menu-button icon-button"
          type="button"
          ref={mobileMenuButtonRef}
          aria-label={sidebarOpen ? 'チャンネル一覧を閉じる' : 'チャンネル一覧を開く'}
          aria-controls="workspace-sidebar"
          aria-expanded={sidebarOpen}
          onClick={() => setSidebarOpen((open) => !open)}
        >
          <Menu size={20} aria-hidden="true" />
        </button>
        <div className="brand-lockup" aria-label="myslack ワークスペース">
          <span className="brand-mark" aria-hidden="true">m</span>
          <div className="brand-copy">
            <span className="brand-name">myslack</span>
            <span className="brand-workspace">My Workspace</span>
          </div>
        </div>

        <div className="global-search-wrap" ref={searchWrapRef}>
          <form className="global-search" role="search" onSubmit={searchMessages}>
            <Search size={18} aria-hidden="true" />
            <label className="sr-only" htmlFor="global-search-input">メッセージを検索</label>
            <input
              ref={searchInputRef}
              id="global-search-input"
              type="search"
              placeholder="My Workspaceを検索"
              value={query}
              aria-expanded={searchActive}
              aria-controls="search-results"
              onChange={(event) => {
                setQuery(event.target.value);
                setSearchActive(false);
              }}
            />
            {query && (
              <button className="search-clear icon-button" type="button" aria-label="検索欄をクリア" onClick={() => {
                setQuery('');
                setSearchResults([]);
                setSearchActive(false);
                searchInputRef.current?.focus();
              }}>
                <X size={16} aria-hidden="true" />
              </button>
            )}
            <kbd className="search-shortcut">↵</kbd>
          </form>
          {searchActive && (
            <div className="search-popover" id="search-results" role="region" aria-label="メッセージ検索結果">
              <div className="search-popover-heading">
                <div>
                  <span className="search-eyebrow">メッセージの検索</span>
                  <strong>「{query.trim()}」の検索結果</strong>
                </div>
                <button className="icon-button search-close" type="button" aria-label="検索結果を閉じる" onClick={() => setSearchActive(false)}>
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
              {visibleSearchResults.length ? (
                <div className="search-result-list">
                  {visibleSearchResults.map((message) => (
                    <button className="search-result" type="button" key={message.ts} onClick={() => openSearchResult(message)}>
                      <Avatar user={users.find((user) => user.id === message.user)} size="small" />
                      <span className="search-result-copy">
                        <span className="search-result-meta">
                          <strong>{getUserName(message.user, users)}</strong>
                          <span>#{channels.find((channel) => channel.id === message.channel)?.name || 'channel'}</span>
                          <time>{messageTime(message.ts)}</time>
                        </span>
                        <span className="search-result-text">{message.text}</span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="search-empty">
                  <Search size={22} aria-hidden="true" />
                  <strong>一致するメッセージはありません</strong>
                  <span>別のキーワードで検索してみてください。</span>
                </div>
              )}
              <div className="search-footer"><span>チャンネルとスレッドを横断して検索</span><kbd>Esc</kbd><span>で閉じる</span></div>
            </div>
          )}
        </div>

        <div className="profile-wrap" ref={profileWrapRef}>
          <button
            className="profile-button"
            type="button"
            aria-haspopup="true"
            aria-expanded={profileOpen}
            onClick={() => setProfileOpen((open) => !open)}
          >
            <Avatar user={activeUser} size="small" />
            <span className="profile-copy">
              <strong>{activeUser?.name || 'ユーザー'}</strong>
              <small>ローカルアカウント</small>
            </span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
          {profileOpen && (
            <div className="profile-menu" role="group" aria-label="アカウントを切り替え">
              <div className="profile-menu-title">アカウント</div>
              {users.map((user) => (
                <button className="profile-menu-item" type="button" key={user.id} onClick={() => {
                  setUserId(user.id);
                  setProfileOpen(false);
                }}>
                  <Avatar user={user} size="small" />
                  <span>{user.name}</span>
                  {user.id === userId && <Check size={16} aria-hidden="true" />}
                </button>
              ))}
              <div className="profile-menu-divider" />
              <button className="profile-menu-item profile-add-user" type="button" onClick={() => startDialog('user')}>
                <UserPlus size={17} aria-hidden="true" />
                <span>ローカルユーザーを追加</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {sidebarOpen && <button className="sidebar-backdrop" type="button" aria-label="チャンネル一覧を閉じる" onClick={() => setSidebarOpen(false)} />}
      <div className="workspace-body">
        <aside
          id="workspace-sidebar"
          ref={sidebarRef}
          hidden={compactNavigation && !sidebarOpen}
          className={'workspace-sidebar' + (sidebarOpen ? ' sidebar-open' : '')}
          aria-label="ワークスペースとチャンネル"
        >
          <div className="sidebar-workspace">
            <div className="workspace-tile" aria-hidden="true">M</div>
            <div className="sidebar-workspace-copy">
              <strong>My Workspace</strong>
              <span>ローカルワークスペース</span>
            </div>
            <ChevronDown size={16} aria-hidden="true" />
          </div>

          <nav className="sidebar-nav" aria-label="チャンネル">
            <div className="sidebar-section-heading">
              <span>チャンネル</span>
              <button className="sidebar-add-button" type="button" aria-label="チャンネルを作成" onClick={() => startDialog('channel')}>
                <Plus size={17} aria-hidden="true" />
              </button>
            </div>
            <div className="channel-list">
              {channels.map((channel) => (
                <button
                  className={'channel-link' + (channel.id === channelId ? ' channel-active' : '')}
                  type="button"
                  key={channel.id}
                  aria-current={channel.id === channelId ? 'page' : undefined}
                  onClick={() => openChannel(channel.id)}
                >
                  <Hash size={16} aria-hidden="true" />
                  <span>{channel.name}</span>
                </button>
              ))}
              {!channels.length && !isLoading && <p className="sidebar-empty">チャンネルがありません</p>}
              <button className="add-channel-link" type="button" onClick={() => startDialog('channel')}>
                <span className="add-channel-icon"><Plus size={15} aria-hidden="true" /></span>
                <span>チャンネルを追加</span>
              </button>
            </div>
          </nav>

          <div className="sidebar-bottom">
            <UsersRound size={16} aria-hidden="true" />
            <span>{users.length}人のローカルユーザー</span>
          </div>
        </aside>

        <main className="conversation-area">
          <div className="conversation-column">
            <header className="channel-header">
              <div className="channel-heading">
                <span className="channel-hash" aria-hidden="true"><Hash size={20} /></span>
                <div>
                  <h1>{activeChannelName}</h1>
                  <p>このチャンネルのメッセージ</p>
                </div>
              </div>
              <div className="channel-header-meta">
                {threadId && (
                  <button className="close-thread-button" type="button" onClick={() => setThreadId('')}>
                    <X size={16} aria-hidden="true" />
                    <span>スレッドを閉じる</span>
                  </button>
                )}
              </div>
            </header>

            {error && <div className="error-banner" role="alert"><span>{error}</span><button type="button" aria-label="エラーを閉じる" onClick={() => setError('')}><X size={16} aria-hidden="true" /></button></div>}

            <section
              className="message-feed"
              aria-label={'#' + activeChannelName + ' のメッセージ'}
              ref={feedRef}
              onScroll={(event) => {
                const feed = event.currentTarget;
                stickToBottomRef.current = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 100;
              }}
            >
              {isLoading && messages.length === 0 ? (
                <div className="message-skeletons" aria-label="メッセージを読み込み中">
                  {[0, 1, 2, 3].map((item) => <div className="message-skeleton" key={item}><span /><div><i /><b /></div></div>)}
                </div>
              ) : rootMessages.length ? (
                <div className="message-list">
                  {rootMessages.map((message, index) => {
                    const previous = rootMessages[index - 1];
                    const showDate = !previous || messageDateKey(previous.ts) !== messageDateKey(message.ts);
                    const replyCount = messages.filter((reply) => reply.thread_ts === message.ts).length;
                    return (
                      <React.Fragment key={message.ts}>
                        {showDate && <div className="date-divider"><span>{messageDateLabel(message.ts)}</span></div>}
                        <MessageItem
                          message={message}
                          users={users}
                          currentUserId={userId}
                          replyCount={replyCount}
                          highlighted={highlightedMessage === message.ts}
                          reactionPickerOpen={reactionPickerFor === message.ts}
                          onReply={() => openThread(message.ts)}
                          onToggleReaction={toggleReaction}
                          onOpenReactionPicker={() => setReactionPickerFor((current) => current === message.ts ? '' : message.ts)}
                          onAddReaction={(item, reactionName) => void toggleReaction(item, reactionName)}
                        />
                      </React.Fragment>
                    );
                  })}
                  <div className="feed-bottom-space" />
                </div>
              ) : (
                <div className="channel-welcome">
                  <div className="welcome-hash"><Hash size={26} aria-hidden="true" /></div>
                  <h2>#{activeChannelName} へようこそ</h2>
                  <p>ここから会話を始めましょう。チャンネルに最初のメッセージを送ってみてください。</p>
                  <div className="welcome-hint"><MessageCircle size={16} aria-hidden="true" /><span>チームの会話はここに表示されます</span></div>
                </div>
              )}
            </section>

            <div className="composer-dock">
              <Composer
                value={messageText}
                onChange={setMessageText}
                onSend={() => void sendMessage(messageText).then((sent) => sent && setMessageText(''))}
                placeholder={'#' + activeChannelName + ' にメッセージを送信'}
                sending={isSending}
              />
            </div>
          </div>

          {threadId && (
            <aside className="thread-panel" aria-label="スレッド">
              <header className="thread-header">
                <div>
                  <h2>スレッド</h2>
                  <span>#{activeChannelName}</span>
                </div>
                <button className="icon-button thread-close" type="button" aria-label="スレッドを閉じる" onClick={() => setThreadId('')}>
                  <X size={19} aria-hidden="true" />
                </button>
              </header>
              <div
                className="thread-messages"
                ref={threadMessagesRef}
                onScroll={(event) => {
                  const pane = event.currentTarget;
                  threadStickToBottomRef.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 100;
                }}
              >
                {threadRoot ? (
                  <MessageItem message={threadRoot} users={users} currentUserId={userId} onToggleReaction={toggleReaction} />
                ) : <p className="thread-loading">メッセージを読み込んでいます…</p>}
                <div className="thread-reply-count">{threadReplies.length}件の返信</div>
                {threadReplies.map((message) => (
                  <MessageItem
                    key={message.ts}
                    message={message}
                    users={users}
                    currentUserId={userId}
                    highlighted={highlightedMessage === message.ts}
                    onToggleReaction={toggleReaction}
                  />
                ))}
                {!threadReplies.length && <p className="thread-empty">まだ返信はありません。会話を続けましょう。</p>}
              </div>
              <div className="thread-composer-dock">
                <Composer
                  compact
                  value={threadText}
                  onChange={setThreadText}
                  onSend={sendThreadReply}
                  placeholder="返信を入力…"
                  sending={isSending}
                />
              </div>
            </aside>
          )}
        </main>
      </div>

      {dialog && (
        <div className="dialog-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !dialogBusy) setDialog(null);
        }}>
          <div className="create-dialog" role="dialog" aria-modal="true" aria-labelledby="create-dialog-title" ref={dialogRef}>
            <button className="icon-button dialog-close" type="button" aria-label="ダイアログを閉じる" onClick={() => setDialog(null)} disabled={dialogBusy}>
              <X size={18} aria-hidden="true" />
            </button>
            <div className="dialog-icon">{dialog === 'channel' ? <Hash size={21} aria-hidden="true" /> : <UserPlus size={21} aria-hidden="true" />}</div>
            <h2 id="create-dialog-title">{dialog === 'channel' ? 'チャンネルを作成' : 'ローカルユーザーを追加'}</h2>
            <p>{dialog === 'channel' ? 'トピックごとの会話を始める場所を作ります。' : '新しいユーザーを追加して、投稿者を切り替えられます。'}</p>
            <form onSubmit={createItem}>
              <label htmlFor="create-item-name">{dialog === 'channel' ? 'チャンネル名' : 'ユーザー名'}</label>
              <div className="dialog-input-wrap">
                {dialog === 'channel' && <span aria-hidden="true">#</span>}
                <input
                  id="create-item-name"
                  value={dialogValue}
                  onChange={(event) => setDialogValue(event.target.value)}
                  placeholder={dialog === 'channel' ? 'project-updates' : '名前'}
                  maxLength={60}
                  disabled={dialogBusy}
                />
              </div>
              {dialogError && <div className="dialog-error" role="alert">{dialogError}</div>}
              <div className="dialog-actions">
                <button className="dialog-cancel" type="button" onClick={() => setDialog(null)} disabled={dialogBusy}>キャンセル</button>
                <button className="dialog-submit" type="submit" disabled={!dialogValue.trim() || dialogBusy}>
                  {dialogBusy && <LoaderCircle className="spin" size={15} aria-hidden="true" />}
                  {dialog === 'channel' ? 'チャンネルを作成' : 'ユーザーを追加'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
