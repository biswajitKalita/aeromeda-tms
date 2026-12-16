window.TMS = (() => {
  function getToken(portal) {
    return localStorage.getItem(`tp_token_${portal}`);
  }

  function setToken(portal, token) {
    localStorage.setItem(`tp_token_${portal}`, token);
  }

  function clearToken(portal) {
    localStorage.removeItem(`tp_token_${portal}`);
  }

  async function api(path, options = {}, portal = 'employee') {
    const token = getToken(portal);
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(path, { ...options, headers });
    const contentType = res.headers.get('Content-Type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    if (!res.ok) {
      const msg = (data && data.error) || `Request failed (${res.status})`;
      throw new Error(msg);
    }
    return data;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function initials(name) {
    return (name || 'U')
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0].toUpperCase())
      .join('');
  }

  function formatLocalTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function formatCountdown(deadlineIso, status) {
    if (status === 'Completed' || status === 'Verified') {
      return { text: status, cls: 'done' };
    }
    const diffMs = new Date(deadlineIso).getTime() - Date.now();
    const absMin = Math.floor(Math.abs(diffMs) / 60000);
    const days = Math.floor(absMin / 1440);
    const hours = Math.floor((absMin % 1440) / 60);
    const mins = absMin % 60;

    let label = '';
    if (days > 0) label = `${days}d ${hours}h`;
    else if (hours > 0) label = `${hours}h ${mins}m`;
    else label = `${mins}m`;

    if (diffMs < 0) {
      return { text: `Overdue ${label}`, cls: 'overdue' };
    }
    if (diffMs <= 4 * 3600 * 1000) {
      return { text: `${label} left`, cls: 'urgent' };
    }
    return { text: `${label} left`, cls: '' };
  }

  function statusClass(status) {
    switch (status) {
      case 'Completed':
      case 'Verified':
        return 'status-completed';
      case 'Overdue':
        return 'status-overdue';
      case 'Extension Requested':
      case 'Blocked':
        return 'status-extension';
      case 'In Progress':
        return 'status-progress';
      default:
        return 'status-assigned';
    }
  }

  function priorityColor(priority) {
    switch (priority) {
      case 'Critical':
        return 'color: var(--status-overdue); font-weight: 700;';
      case 'High':
        return 'color: var(--status-risk); font-weight: 600;';
      case 'Medium':
        return 'color: var(--status-progress); font-weight: 600;';
      default:
        return 'color: var(--text-muted); font-weight: 500;';
    }
  }

  function toast(message, isError = false) {
    let container = document.getElementById('tp-toasts');
    if (!container) {
      container = document.createElement('div');
      container.id = 'tp-toasts';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const el = document.createElement('div');
    el.className = `toast ${isError ? 'error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  function initTheme() {
    const saved = localStorage.getItem('tp_theme') || 'light';
    document.documentElement.setAttribute('data-theme', saved);
    return saved;
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('tp_theme', next);
    return next;
  }

  return {
    getToken,
    setToken,
    clearToken,
    api,
    esc,
    initials,
    formatLocalTime,
    formatCountdown,
    statusClass,
    priorityColor,
    toast,
    initTheme,
    toggleTheme,
  };
})();
