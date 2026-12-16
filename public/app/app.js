(() => {
  const {
    getToken, setToken, clearToken, api, esc, initials,
    formatLocalTime, formatCountdown, statusClass, priorityColor,
    toast, initTheme, toggleTheme
  } = window.TMS;

  initTheme();

  const state = {
    user: null,
    view: 'my-day', // my-day | calendar | notifications | performance
    tasks: [],
    notifications: [],
    history: [],
    historyFilter: 'all',
    performance: null,
    search: '',
    statusFilter: 'active',
    selectedTaskId: null,
    extensionModalTaskId: null,
    mobileNavOpen: false,
    swReg: null,
    sse: null,
  };

  const root = document.getElementById('root');

  async function registerPWA() {
    if ('serviceWorker' in navigator) {
      try {
        state.swReg = await navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' });
      } catch {}
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'OPEN_TASK' && event.data.task_id) {
          state.selectedTaskId = Number(event.data.task_id);
          state.view = 'my-day';
          renderApp();
        }
      });
    }
  }

  async function showNativePush(notif) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return false;
    if (state.user && !state.user.push_enabled && notif.type !== 'overdue' && notif.type !== 'test_push') return false;
    const opts = {
      body: notif.message,
      icon: '/assets/aeromeda-favicon.png',
      badge: '/assets/aeromeda-favicon.png',
      tag: notif.task_id ? `tms-task-${notif.task_id}` : `tms-notif-${notif.id}`,
      renotify: true,
      data: { task_id: notif.task_id || null },
    };
    try {
      if (state.swReg && state.swReg.active && state.swReg.showNotification) {
        await state.swReg.showNotification(notif.title, opts);
        return true;
      }
      new Notification(notif.title, opts);
      return true;
    } catch {
      try {
        new Notification(notif.title, opts);
        return true;
      } catch {
        return false;
      }
    }
  }

  function connectNotificationStream() {
    if (state.sse) {
      clearInterval(state.sse);
      state.sse = null;
    }
    const token = getToken('employee');
    if (!token) return;
    let lastMaxId = state.notifications.reduce((m, n) => Math.max(m, n.id || 0), 0);

    state.sse = setInterval(async () => {
      if (document.visibilityState === 'hidden' || !getToken('employee')) return;
      try {
        const res = await api('/api/notifications', {}, 'employee');
        const list = res.notifications || [];
        const fresh = list.filter((n) => (n.id || 0) > lastMaxId);
        if (fresh.length > 0) {
          lastMaxId = list.reduce((m, n) => Math.max(m, n.id || 0), lastMaxId);
          state.notifications = list;
          fresh.forEach((notif) => {
            toast(`${notif.title}: ${notif.message}`);
            showNativePush(notif);
          });
          await loadAllData();
          renderApp();
        }
      } catch {}
    }, 6000);
  }

  async function requestPushPermission() {
    if (!('Notification' in window)) {
      toast('Push notifications are not supported in this browser', true);
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      toast('Push notifications enabled');
      renderApp();
    } else {
      toast('Notification permission was not granted', true);
    }
  }

  async function bootstrap() {
    await registerPWA();
    const params = new URLSearchParams(window.location.search);
    const deepTask = params.get('task');
    if (deepTask) state.selectedTaskId = Number(deepTask);

    if (!getToken('employee')) {
      renderLogin();
      return;
    }
    try {
      const me = await api('/api/me', {}, 'employee');
      state.user = me.user;
      await loadAllData();
      connectNotificationStream();
      renderApp();
    } catch {
      clearToken('employee');
      renderLogin();
    }
  }

  async function loadAllData() {
    const [tRes, nRes, pRes, hRes] = await Promise.all([
      api('/api/employee/tasks', {}, 'employee'),
      api('/api/notifications', {}, 'employee'),
      api('/api/employee/performance', {}, 'employee'),
      api('/api/employee/history', {}, 'employee'),
    ]);
    state.tasks = tRes.tasks;
    state.notifications = nRes.notifications;
    state.performance = pRes;
    state.history = hRes.history;
  }

  function renderLogin() {
    root.innerHTML = `
      <div class="auth-page">
        <div class="auth-card">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:20px;">
            <img src="/assets/aeromeda-logo.png" alt="Aeromeda" style="height:30px;" />
            <div>
              <div style="font-weight:700;font-size:15px;">TMS</div>
              <div style="font-size:11.5px;color:var(--brand);font-weight:600;">Employee Portal</div>
            </div>
          </div>
          <h1 style="margin:0 0 6px;font-size:19px;font-weight:700;">Sign in to My Day</h1>
          <p style="margin:0 0 20px;font-size:13px;color:var(--text-muted);">
            Track your assigned deadlines, progress updates, and extension appeals.
          </p>
          <form id="loginForm">
            <div class="field">
              <label>Work Email</label>
              <input class="input" type="email" id="emailInput" placeholder="name@aeromeda.com" required />
            </div>
            <div class="field">
              <label>Password</label>
              <input class="input" type="password" id="pwInput" placeholder="••••••••" required />
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;height:38px;">Sign In</button>
          </form>
          <div style="margin-top:16px;text-align:center;font-size:12px;color:var(--text-muted);">
            <a href="/" style="text-decoration:underline;">Back to Portal Gateway</a>
          </div>
        </div>
      </div>
    `;

    document.querySelectorAll('.demo-fill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('emailInput').value = btn.dataset.email;
        document.getElementById('pwInput').value = 'Aeromeda@123';
      });
    });

    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('emailInput').value.trim();
      const password = document.getElementById('pwInput').value;
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password, portal: 'employee' }),
        }, 'employee');
        setToken('employee', res.token);
        state.user = res.user;
        await loadAllData();
        connectNotificationStream();
        renderApp();
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  function renderApp() {
    const unreadCount = state.notifications.filter((n) => !n.read_at).length;
    const activeCount = state.tasks.filter((t) => !['Completed', 'Verified'].includes(t.status)).length;

    root.innerHTML = `
      <div class="app-shell">
        <div class="sidebar-backdrop ${state.mobileNavOpen ? 'open' : ''}" id="sidebarBackdrop"></div>
        <aside class="sidebar ${state.mobileNavOpen ? 'open' : ''}">
          <div class="brand-lockup">
            <img src="/assets/aeromeda-logo.png" alt="Aeromeda" />
            <div class="brand-meta">
              <span class="brand-name">TMS</span>
              <span class="brand-portal-tag">EMPLOYEE PORTAL</span>
            </div>
          </div>

          <nav class="nav-list">
            <button class="nav-item ${state.view === 'my-day' ? 'active' : ''}" data-view="my-day">
              <span class="nav-item-left">My Day</span>
              <span class="nav-badge">${activeCount}</span>
            </button>
            <button class="nav-item ${state.view === 'calendar' ? 'active' : ''}" data-view="calendar">
              <span class="nav-item-left">Week View</span>
            </button>
            <button class="nav-item ${state.view === 'notifications' ? 'active' : ''}" data-view="notifications">
              <span class="nav-item-left">Notifications</span>
              ${unreadCount ? `<span class="nav-badge">${unreadCount}</span>` : ''}
            </button>
            <button class="nav-item ${state.view === 'performance' ? 'active' : ''}" data-view="performance">
              <span class="nav-item-left">My Performance</span>
            </button>
            <button class="nav-item ${state.view === 'history' ? 'active' : ''}" data-view="history">
              <span class="nav-item-left">History</span>
              <span class="nav-badge">${state.history.length}</span>
            </button>
          </nav>

          <div class="sidebar-footer">
            <div class="user-chip">
              <div class="avatar">${esc(initials(state.user.name))}</div>
              <div class="user-info">
                <div class="user-name">${esc(state.user.name)}</div>
                <div class="user-role">${esc(state.user.team)}</div>
              </div>
            </div>
            <button class="btn btn-sm" id="logoutBtn" style="width:100%;">Sign Out</button>
          </div>
        </aside>

        <div class="main-wrap">
          <header class="topbar">
            <div style="display:flex;align-items:center;gap:10px;">
              <button class="btn btn-sm mobile-menu-btn" id="mobileMenuBtn">Menu</button>
              <div class="search-box">
                <span class="search-icon">⌕</span>
                <input type="text" id="searchInput" placeholder="Search tasks or projects..." value="${esc(state.search)}" />
                <span class="kbd-hint">/</span>
              </div>
            </div>
            <div class="topbar-actions">
              <button class="btn btn-sm" id="themeToggleBtn">Theme</button>
              <button class="btn icon-btn" id="notifBellBtn" title="Notifications">
                🔔
                ${unreadCount ? '<span class="notif-dot"></span>' : ''}
              </button>
            </div>
          </header>

          <main class="content" id="mainContent"></main>
        </div>

        <nav class="bottom-nav" aria-label="Mobile Navigation">
          <button class="bottom-nav-btn ${state.view === 'my-day' ? 'active' : ''}" data-view="my-day">
            <span>My Day</span>
            ${activeCount ? `<span class="bottom-nav-badge">${activeCount}</span>` : ''}
          </button>
          <button class="bottom-nav-btn ${state.view === 'calendar' ? 'active' : ''}" data-view="calendar">
            <span>Week</span>
          </button>
          <button class="bottom-nav-btn ${state.view === 'notifications' ? 'active' : ''}" data-view="notifications">
            <span>Alerts</span>
            ${unreadCount ? `<span class="bottom-nav-badge">${unreadCount}</span>` : ''}
          </button>
          <button class="bottom-nav-btn ${state.view === 'performance' ? 'active' : ''}" data-view="performance">
            <span>Stats</span>
          </button>
          <button class="bottom-nav-btn ${state.view === 'history' ? 'active' : ''}" data-view="history">
            <span>History</span>
          </button>
        </nav>
      </div>
      <div id="drawerHost"></div>
      <div id="modalHost"></div>
    `;

    document.querySelectorAll('.nav-item[data-view], .bottom-nav-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.dataset.view;
        state.mobileNavOpen = false;
        renderApp();
      });
    });

    document.getElementById('sidebarBackdrop').addEventListener('click', () => {
      state.mobileNavOpen = false;
      renderApp();
    });

    document.getElementById('mobileMenuBtn').addEventListener('click', () => {
      state.mobileNavOpen = !state.mobileNavOpen;
      renderApp();
    });

    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderMainContent();
    });

    document.getElementById('themeToggleBtn').addEventListener('click', () => toggleTheme());
    document.getElementById('notifBellBtn').addEventListener('click', () => {
      state.view = 'notifications';
      renderApp();
    });
    document.getElementById('logoutBtn').addEventListener('click', async () => {
      try { await api('/api/auth/logout', { method: 'POST' }, 'employee'); } catch {}
      clearToken('employee');
      state.user = null;
      renderLogin();
    });

    renderMainContent();
    renderDrawer();
    renderExtensionModal();
  }

  function filteredTasks() {
    const q = state.search.trim().toLowerCase();
    return state.tasks.filter((t) => {
      if (state.statusFilter === 'active' && ['Completed', 'Verified'].includes(t.status)) return false;
      if (state.statusFilter === 'completed' && !['Completed', 'Verified'].includes(t.status)) return false;
      if (state.statusFilter === 'overdue' && t.status !== 'Overdue') return false;
      if (q && !t.title.toLowerCase().includes(q) && !t.project.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderMainContent() {
    const host = document.getElementById('mainContent');
    if (!host) return;

    if (state.view === 'my-day') {
      const list = filteredTasks();
      const overdueCount = state.tasks.filter((t) => t.status === 'Overdue').length;
      const atRiskCount = state.tasks.filter((t) => t.at_risk).length;
      const doneCount = state.tasks.filter((t) => ['Completed', 'Verified'].includes(t.status)).length;

      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">My Day</h1>
            <p class="page-subtitle">Sorted by nearest deadline · Times shown in your local timezone (${esc(state.user.timezone)})</p>
          </div>
          <div class="filter-strip">
            <button class="btn btn-sm ${state.statusFilter === 'active' ? 'btn-primary' : ''}" data-filter="active">Active</button>
            <button class="btn btn-sm ${state.statusFilter === 'overdue' ? 'btn-primary' : ''}" data-filter="overdue">Overdue (${overdueCount})</button>
            <button class="btn btn-sm ${state.statusFilter === 'completed' ? 'btn-primary' : ''}" data-filter="completed">Completed (${doneCount})</button>
            <button class="btn btn-sm ${state.statusFilter === 'all' ? 'btn-primary' : ''}" data-filter="all">All</button>
          </div>
        </div>

        <div class="kpi-grid">
          <div class="card kpi-card">
            <div class="kpi-label">Active Tasks</div>
            <div class="kpi-value">${state.tasks.length - doneCount}</div>
            <div class="kpi-meta">Assigned to you</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">At Risk</div>
            <div class="kpi-value" style="color:var(--status-risk);">${atRiskCount}</div>
            <div class="kpi-meta">Behind schedule</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">Overdue</div>
            <div class="kpi-value" style="color:var(--status-overdue);">${overdueCount}</div>
            <div class="kpi-meta">Auto-flagged by system</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">On-Time Rate</div>
            <div class="kpi-value" style="color:var(--brand);">${state.performance ? state.performance.on_time_rate : 100}%</div>
            <div class="kpi-meta">${state.performance ? state.performance.streak_days : 0}-task streak</div>
          </div>
        </div>

        <div class="card desktop-only">
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Task &amp; Project</th>
                  <th>Countdown</th>
                  <th>Priority</th>
                  <th>Status</th>
                  <th>Progress</th>
                  <th>Deadline</th>
                </tr>
              </thead>
              <tbody>
                ${list.length === 0 ? `
                  <tr><td colspan="6" style="text-align:center;padding:32px;color:var(--text-muted);">No tasks match this filter.</td></tr>
                ` : list.map((t) => {
                  const cd = formatCountdown(t.deadline_at, t.status);
                  const fillCls = t.status === 'Overdue' ? 'overdue' : (t.at_risk ? 'risk' : '');
                  return `
                    <tr class="clickable" data-task-id="${t.id}">
                      <td>
                        <div style="font-weight:600;color:var(--text-primary);">${esc(t.title)}</div>
                        <div style="font-size:12px;color:var(--text-muted);">${esc(t.project)} ${t.recurrence !== 'none' ? `· ${esc(t.recurrence)}` : ''}</div>
                      </td>
                      <td><span class="countdown ${cd.cls}" data-cd-id="${t.id}">${esc(cd.text)}</span></td>
                      <td><span style="${priorityColor(t.priority)}">${esc(t.priority)}</span></td>
                      <td>
                        <span class="pill ${statusClass(t.status)}"><span class="pill-dot"></span>${esc(t.status)}</span>
                        ${t.at_risk ? '<span class="pill status-risk" style="margin-left:4px;">At Risk</span>' : ''}
                      </td>
                      <td style="min-width:140px;">
                        <div class="progress-wrap">
                          <div class="progress-track"><div class="progress-fill ${fillCls}" style="width:${t.progress}%"></div></div>
                          <span class="progress-pct">${t.progress}%</span>
                        </div>
                      </td>
                      <td class="tabular" style="font-size:12.5px;color:var(--text-secondary);">${esc(formatLocalTime(t.deadline_at))}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="mobile-only mobile-task-list">
          ${list.length === 0 ? `
            <div class="card card-pad" style="text-align:center;color:var(--text-muted);">No tasks match this filter.</div>
          ` : list.map((t) => {
            const cd = formatCountdown(t.deadline_at, t.status);
            const fillCls = t.status === 'Overdue' ? 'overdue' : (t.at_risk ? 'risk' : '');
            return `
              <div class="mobile-task-card" data-task-id="${t.id}">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:8px;">
                  <div>
                    <div style="font-weight:700;font-size:14.5px;line-height:1.3;">${esc(t.title)}</div>
                    <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">${esc(t.project)} · <span style="${priorityColor(t.priority)}">${esc(t.priority)}</span></div>
                  </div>
                  <span class="countdown ${cd.cls}" data-cd-id="${t.id}">${esc(cd.text)}</span>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
                  <div>
                    <span class="pill ${statusClass(t.status)}"><span class="pill-dot"></span>${esc(t.status)}</span>
                    ${t.at_risk ? '<span class="pill status-risk" style="margin-left:4px;">At Risk</span>' : ''}
                  </div>
                  <span class="tabular" style="font-size:11.5px;color:var(--text-muted);">${esc(formatLocalTime(t.deadline_at))}</span>
                </div>
                <div class="progress-wrap">
                  <div class="progress-track"><div class="progress-fill ${fillCls}" style="width:${t.progress}%"></div></div>
                  <span class="progress-pct">${t.progress}%</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;

      host.querySelectorAll('[data-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.statusFilter = btn.dataset.filter;
          renderMainContent();
        });
      });

      host.querySelectorAll('[data-task-id]').forEach((row) => {
        row.addEventListener('click', () => {
          state.selectedTaskId = Number(row.dataset.taskId);
          renderDrawer();
        });
      });
    } else if (state.view === 'calendar') {
      const days = [];
      const base = new Date();
      base.setHours(0, 0, 0, 0);
      for (let i = 0; i < 7; i++) {
        const d = new Date(base.getTime() + i * 86400000);
        const key = d.toISOString().slice(0, 10);
        days.push({
          key,
          isToday: i === 0,
          label: d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }),
          tasks: state.tasks.filter((t) => {
            const td = new Date(t.deadline_at);
            return td.toDateString() === d.toDateString();
          }),
        });
      }

      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">Calendar · 7-Day Deadlines</h1>
            <p class="page-subtitle">Tasks laid out by their due date</p>
          </div>
        </div>
        <div class="week-grid">
          ${days.map((day) => `
            <div class="day-col ${day.isToday ? 'today' : ''}">
              <div class="day-head">
                <span>${esc(day.label)}</span>
                <span>${day.tasks.length}</span>
              </div>
              ${day.tasks.length === 0 ? `<div style="font-size:12px;color:var(--text-muted);">No deadlines</div>` : day.tasks.map((t) => `
                <div class="day-task" data-task-id="${t.id}">
                  <div style="font-weight:600;margin-bottom:4px;">${esc(t.title)}</div>
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <span class="pill ${statusClass(t.status)}">${esc(t.status)}</span>
                    <span class="tabular" style="font-size:11px;color:var(--text-muted);">${t.progress}%</span>
                  </div>
                </div>
              `).join('')}
            </div>
          `).join('')}
        </div>
      `;

      host.querySelectorAll('.day-task[data-task-id]').forEach((el) => {
        el.addEventListener('click', () => {
          state.selectedTaskId = Number(el.dataset.taskId);
          renderDrawer();
        });
      });
    } else if (state.view === 'notifications') {
      const pushSupported = 'Notification' in window;
      const pushPerm = pushSupported ? Notification.permission : 'unsupported';
      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">Notifications &amp; Alert Preferences</h1>
            <p class="page-subtitle">Live PWA push alerts, deadline reminders, and quiet hours</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${pushSupported && pushPerm !== 'granted' ? `<button class="btn btn-primary btn-sm" id="enablePushBtn">Enable Push Alerts</button>` : ''}
            <button class="btn btn-sm" id="testPushBtn">Send Test Push</button>
            <button class="btn btn-sm" id="markReadBtn">Mark All Read</button>
          </div>
        </div>

        ${pushSupported && pushPerm === 'granted' ? `
          <div class="card card-pad" style="margin-bottom:16px;border-color:var(--brand-soft-border);background:var(--brand-soft);display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <span style="font-size:13px;font-weight:600;color:var(--brand-deep);">PWA Push Notifications are active on this device.</span>
            <span class="pill status-completed">Connected</span>
          </div>
        ` : ''}

        <div class="notif-grid">
          <div class="card card-pad">
            <h3 style="margin:0 0 12px;font-size:15px;">Recent Alerts</h3>
            ${state.notifications.length === 0 ? `<div style="color:var(--text-muted);padding:16px 0;">No notifications yet.</div>` : state.notifications.map((n) => `
              <div class="timeline-item" style="display:flex;justify-content:space-between;gap:12px;${n.read_at ? 'opacity:0.7;' : ''}">
                <div>
                  <div style="font-weight:600;">${esc(n.title)} ${!n.read_at ? '<span class="pill status-progress" style="margin-left:6px;">New</span>' : ''}</div>
                  <div style="color:var(--text-secondary);margin-top:2px;">${esc(n.message)}</div>
                  <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">Channels: ${esc(n.channel)}</div>
                </div>
                <div class="tabular" style="font-size:11.5px;color:var(--text-muted);white-space:nowrap;">${esc(formatLocalTime(n.created_at))}</div>
              </div>
            `).join('')}
          </div>

          <div class="card card-pad" style="align-self:start;">
            <h3 style="margin:0 0 12px;font-size:15px;">Quiet Hours &amp; Channels</h3>
            <form id="prefsForm">
              <div class="field">
                <label>Quiet Hours Start</label>
                <input class="input" type="time" id="quietStart" value="${esc(state.user.quiet_start)}" />
              </div>
              <div class="field">
                <label>Quiet Hours End</label>
                <input class="input" type="time" id="quietEnd" value="${esc(state.user.quiet_end)}" />
              </div>
              <label style="display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:13px;">
                <input type="checkbox" id="emailPref" ${state.user.email_enabled ? 'checked' : ''} /> Email Reminders
              </label>
              <label style="display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:13px;">
                <input type="checkbox" id="pushPref" ${state.user.push_enabled ? 'checked' : ''} /> Push Alerts
              </label>
              <label style="display:flex;align-items:center;gap:8px;margin-bottom:14px;font-size:13px;color:var(--text-muted);">
                <input type="checkbox" checked disabled /> Overdue Alerts (Mandatory)
              </label>
              <button type="submit" class="btn btn-primary btn-sm" style="width:100%;">Save Preferences</button>
            </form>
          </div>
        </div>
      `;

      const enablePushBtn = document.getElementById('enablePushBtn');
      if (enablePushBtn) {
        enablePushBtn.addEventListener('click', requestPushPermission);
      }

      document.getElementById('testPushBtn').addEventListener('click', async () => {
        if ('Notification' in window && Notification.permission === 'default') {
          await requestPushPermission();
        }
        await api('/api/notifications/test', {
          method: 'POST',
          body: JSON.stringify({
            title: 'Task Assigned',
            message: 'Cold-Chain Warehouse Temperature Audit is due in 3h 20m.',
          }),
        }, 'employee');
        const nRes = await api('/api/notifications', {}, 'employee');
        state.notifications = nRes.notifications || [];
        if (state.notifications[0]) {
          const pushed = await showNativePush(state.notifications[0]);
          if (pushed) {
            toast('Push notification sent to device');
          } else if (!('Notification' in window)) {
            toast('Saved in-app alert (OS push requires HTTPS on phones)');
          } else if (Notification.permission === 'denied') {
            toast('Browser blocked OS push — allow notifications in site settings', true);
          } else {
            toast(`${state.notifications[0].title}: ${state.notifications[0].message}`);
          }
        }
        renderApp();
      });

      document.getElementById('markReadBtn').addEventListener('click', async () => {
        await api('/api/notifications/read-all', { method: 'POST' }, 'employee');
        await loadAllData();
        renderApp();
        toast('All notifications marked read');
      });

      document.getElementById('prefsForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        await api('/api/me/preferences', {
          method: 'POST',
          body: JSON.stringify({
            quiet_start: document.getElementById('quietStart').value,
            quiet_end: document.getElementById('quietEnd').value,
            email_enabled: document.getElementById('emailPref').checked,
            push_enabled: document.getElementById('pushPref').checked,
          }),
        }, 'employee');
        toast('Notification preferences saved');
      });
    } else if (state.view === 'performance') {
      const p = state.performance || { total_tasks: 0, completed_tasks: 0, overdue_tasks: 0, completion_rate: 0, on_time_rate: 100, streak_days: 0 };
      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">My Performance</h1>
            <p class="page-subtitle">Completion rate, on-time SLA adherence, and streak</p>
          </div>
        </div>
        <div class="kpi-grid">
          <div class="card kpi-card">
            <div class="kpi-label">Completion Rate</div>
            <div class="kpi-value">${p.completion_rate}%</div>
            <div class="kpi-meta">${p.completed_tasks} of ${p.total_tasks} tasks</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">On-Time Percentage</div>
            <div class="kpi-value" style="color:var(--brand);">${p.on_time_rate}%</div>
            <div class="kpi-meta">Finished before deadline</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">On-Time Streak</div>
            <div class="kpi-value">${p.streak_days}</div>
            <div class="kpi-meta">Consecutive on-time deliveries</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">Overdue Tasks</div>
            <div class="kpi-value" style="color:var(--status-overdue);">${p.overdue_tasks}</div>
            <div class="kpi-meta">Require immediate attention</div>
          </div>
        </div>
      `;
    } else if (state.view === 'history') {
      const q = state.search.trim().toLowerCase();
      const events = state.history.filter((ev) => {
        if (state.historyFilter !== 'all' && ev.event_type !== state.historyFilter) return false;
        if (q && !ev.task_title.toLowerCase().includes(q) && !ev.detail.toLowerCase().includes(q) && !ev.project.toLowerCase().includes(q)) return false;
        return true;
      });
      const badgeCls = (t) => (t === 'completed' ? 'status-completed' : (t === 'extension' ? 'status-risk' : (t === 'progress' ? 'status-progress' : 'status-assigned')));

      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">My Task History</h1>
            <p class="page-subtitle">Complete chronological log of assignments, progress updates, comments, extensions, and completions</p>
          </div>
          <div class="filter-strip">
            ${[
              ['all', 'All'],
              ['progress', 'Progress'],
              ['comment', 'Comments'],
              ['extension', 'Extensions'],
              ['completed', 'Completed'],
              ['assigned', 'Assigned'],
            ].map(([val, lbl]) => `<button class="btn btn-sm ${state.historyFilter === val ? 'btn-primary' : ''}" data-hfilter="${val}">${lbl}</button>`).join('')}
          </div>
        </div>

        <div class="card card-pad">
          ${events.length === 0 ? `<div style="text-align:center;padding:24px;color:var(--text-muted);">No history entries match this filter.</div>` : events.map((ev) => `
            <div class="timeline-item clickable" data-task-id="${ev.task_id}" style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;cursor:pointer;">
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span class="pill ${badgeCls(ev.event_type)}">${esc(ev.event_type)}</span>
                  <strong>${esc(ev.task_title)}</strong>
                  <span style="font-size:12px;color:var(--text-muted);">${esc(ev.project)}</span>
                </div>
                <div style="color:var(--text-secondary);margin-top:4px;">${esc(ev.detail)}</div>
              </div>
              <div class="tabular" style="font-size:11.5px;color:var(--text-muted);white-space:nowrap;">${esc(formatLocalTime(ev.timestamp))}</div>
            </div>
          `).join('')}
        </div>
      `;

      host.querySelectorAll('[data-hfilter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.historyFilter = btn.dataset.hfilter;
          renderMainContent();
        });
      });
      host.querySelectorAll('[data-task-id]').forEach((row) => {
        row.addEventListener('click', () => {
          state.selectedTaskId = Number(row.dataset.taskId);
          renderDrawer();
        });
      });
    }
  }

  function renderDrawer() {
    const host = document.getElementById('drawerHost');
    if (!host) return;
    const task = state.tasks.find((t) => t.id === state.selectedTaskId);
    if (!task) {
      host.innerHTML = '';
      return;
    }

    const cd = formatCountdown(task.deadline_at, task.status);
    const extCount = task.extensions.length;
    const canRequestExt = !['Completed', 'Verified'].includes(task.status) && extCount < 2;

    host.innerHTML = `
      <div class="overlay" id="drawerOverlay">
        <div class="drawer" onclick="event.stopPropagation()">
          <div class="panel-header">
            <div>
              <div style="font-size:11.5px;color:var(--text-muted);font-weight:600;">${esc(task.project)} · Task #${task.id}</div>
              <h2 style="margin:2px 0 0;font-size:16px;font-weight:700;">${esc(task.title)}</h2>
            </div>
            <button class="btn btn-sm" id="closeDrawerBtn">Close</button>
          </div>

          <div class="panel-body">
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:16px;">
              <span class="pill ${statusClass(task.status)}"><span class="pill-dot"></span>${esc(task.status)}</span>
              <span class="countdown ${cd.cls}">${esc(cd.text)}</span>
              <span style="font-size:12px;color:var(--text-muted);">Due ${esc(formatLocalTime(task.deadline_at))}</span>
            </div>

            <p style="margin:0 0 18px;font-size:13.5px;color:var(--text-secondary);">${esc(task.description || 'No description provided.')}</p>

            <!-- Progress Update -->
            <div class="card card-pad" style="margin-bottom:16px;background:var(--bg-canvas);">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                <label style="font-weight:600;font-size:13px;">Progress &amp; Status</label>
                <span class="tabular" id="sliderVal" style="font-weight:700;color:var(--brand);">${task.progress}%</span>
              </div>
              <input type="range" id="progressSlider" min="0" max="100" value="${task.progress}" style="width:100%;accent-color:var(--brand);margin-bottom:10px;" />
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
                <select class="select" id="statusSelect">
                  ${['Assigned', 'In Progress', 'Blocked', 'Completed'].map((s) => `<option value="${s}" ${task.status === s ? 'selected' : ''}>${s}</option>`).join('')}
                </select>
                <input class="input" id="progressNote" placeholder="Short update note (e.g. API done)" />
              </div>
              <div style="display:flex;justify-content:space-between;gap:8px;">
                <button class="btn btn-sm" id="openExtBtn" ${!canRequestExt ? 'disabled' : ''}>
                  Request Extension (${extCount}/2)
                </button>
                <button class="btn btn-primary btn-sm" id="saveProgressBtn">Save Update</button>
              </div>
            </div>

            <!-- Subtasks -->
            <div style="margin-bottom:18px;">
              <div style="font-weight:700;font-size:13px;margin-bottom:8px;">Subtasks (${task.subtasks.filter((s) => s.completed).length}/${task.subtasks.length})</div>
              ${task.subtasks.length === 0 ? `<div style="font-size:12.5px;color:var(--text-muted);">No subtasks</div>` : task.subtasks.map((st) => `
                <label class="subtask-item ${st.completed ? 'done' : ''}">
                  <input type="checkbox" class="subtask-cb" data-st-id="${st.id}" ${st.completed ? 'checked' : ''} />
                  <span>${esc(st.title)}</span>
                </label>
              `).join('')}
            </div>

            <!-- Progress History -->
            <div style="margin-bottom:18px;">
              <div style="font-weight:700;font-size:13px;margin-bottom:6px;">Progress History</div>
              ${task.progress_updates.length === 0 ? `<div style="font-size:12.5px;color:var(--text-muted);">No updates logged yet.</div>` : task.progress_updates.map((u) => `
                <div class="timeline-item">
                  <div style="display:flex;justify-content:space-between;">
                    <strong>${u.percent}% · ${esc(u.user_name)}</strong>
                    <span class="tabular" style="color:var(--text-muted);">${esc(formatLocalTime(u.timestamp))}</span>
                  </div>
                  <div style="color:var(--text-secondary);">${esc(u.note)}</div>
                </div>
              `).join('')}
            </div>

            <!-- Comments -->
            <div>
              <div style="font-weight:700;font-size:13px;margin-bottom:6px;">Comments</div>
              ${task.comments.map((c) => `
                <div class="timeline-item">
                  <div style="display:flex;justify-content:space-between;">
                    <strong>${esc(c.user_name)}</strong>
                    <span class="tabular" style="color:var(--text-muted);">${esc(formatLocalTime(c.created_at))}</span>
                  </div>
                  <div style="color:var(--text-secondary);">${esc(c.body)}</div>
                </div>
              `).join('')}
              <form id="commentForm" style="display:flex;gap:8px;margin-top:10px;">
                <input class="input" id="commentInput" placeholder="Write a comment..." />
                <button type="submit" class="btn btn-sm">Post</button>
              </form>
            </div>
          </div>
        </div>
      </div>
    `;

    document.getElementById('drawerOverlay').addEventListener('click', () => {
      state.selectedTaskId = null;
      renderDrawer();
    });
    document.getElementById('closeDrawerBtn').addEventListener('click', () => {
      state.selectedTaskId = null;
      renderDrawer();
    });
    document.getElementById('progressSlider').addEventListener('input', (e) => {
      document.getElementById('sliderVal').textContent = `${e.target.value}%`;
    });

    document.getElementById('saveProgressBtn').addEventListener('click', async () => {
      const percent = Number(document.getElementById('progressSlider').value);
      const status = document.getElementById('statusSelect').value;
      const note = document.getElementById('progressNote').value;
      try {
        await api(`/api/tasks/${task.id}/progress`, {
          method: 'POST',
          body: JSON.stringify({ percent, status, note }),
        }, 'employee');
        await loadAllData();
        renderApp();
        toast('Progress updated');
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.querySelectorAll('.subtask-cb').forEach((cb) => {
      cb.addEventListener('change', async () => {
        await api(`/api/tasks/${task.id}/subtasks/toggle`, {
          method: 'POST',
          body: JSON.stringify({ subtask_id: Number(cb.dataset.stId) }),
        }, 'employee');
        await loadAllData();
        renderApp();
      });
    });

    document.getElementById('commentForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = document.getElementById('commentInput').value.trim();
      if (!body) return;
      await api(`/api/tasks/${task.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      }, 'employee');
      await loadAllData();
      renderDrawer();
    });

    const extBtn = document.getElementById('openExtBtn');
    if (extBtn && !extBtn.disabled) {
      extBtn.addEventListener('click', () => {
        state.extensionModalTaskId = task.id;
        renderExtensionModal();
      });
    }
  }

  function renderExtensionModal() {
    const host = document.getElementById('modalHost');
    if (!host) return;
    const task = state.tasks.find((t) => t.id === state.extensionModalTaskId);
    if (!task) {
      host.innerHTML = '';
      return;
    }

    const defaultDate = new Date(new Date(task.deadline_at).getTime() + 86400000).toISOString().slice(0, 16);

    host.innerHTML = `
      <div class="overlay center" id="extOverlay">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="panel-header">
            <h3 style="margin:0;font-size:15px;font-weight:700;">Request Deadline Extension</h3>
            <button class="btn btn-sm" id="closeExtBtn">Cancel</button>
          </div>
          <form id="extForm">
            <div class="panel-body">
              <p style="margin:0 0 12px;font-size:12.5px;color:var(--text-muted);">
                Original deadline (<strong>${esc(formatLocalTime(task.deadline_at))}</strong>) continues counting until an admin decides.
              </p>
              <div class="field">
                <label>Requested New Deadline</label>
                <input class="input" type="datetime-local" id="extNewDeadline" value="${defaultDate}" required />
              </div>
              <div class="field">
                <label>Reason Category</label>
                <select class="select" id="extCategory">
                  <option>Blocked by Dependency</option>
                  <option>Scope Expanded</option>
                  <option>Urgent Clinical / Ops Priority</option>
                  <option>Resource Constraint</option>
                  <option>Technical Issue</option>
                </select>
              </div>
              <div class="field">
                <label>Written Explanation</label>
                <textarea class="textarea" id="extReason" placeholder="Explain why more time is needed..." required></textarea>
              </div>
            </div>
            <div class="panel-footer">
              <button type="button" class="btn btn-sm" id="cancelExtBtn">Cancel</button>
              <button type="submit" class="btn btn-primary btn-sm">Submit Appeal</button>
            </div>
          </form>
        </div>
      </div>
    `;

    const close = () => {
      state.extensionModalTaskId = null;
      renderExtensionModal();
    };
    document.getElementById('extOverlay').addEventListener('click', close);
    document.getElementById('closeExtBtn').addEventListener('click', close);
    document.getElementById('cancelExtBtn').addEventListener('click', close);

    document.getElementById('extForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawDate = document.getElementById('extNewDeadline').value;
      const isoDate = new Date(rawDate).toISOString();
      const reason_category = document.getElementById('extCategory').value;
      const reason = document.getElementById('extReason').value.trim();
      try {
        await api(`/api/tasks/${task.id}/extension`, {
          method: 'POST',
          body: JSON.stringify({ new_deadline: isoDate, reason_category, reason }),
        }, 'employee');
        state.extensionModalTaskId = null;
        await loadAllData();
        renderApp();
        toast('Extension appeal submitted');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  // Keyboard shortcuts: '/' for search, 'Escape' to close drawer/modal
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
      const s = document.getElementById('searchInput');
      if (s) {
        e.preventDefault();
        s.focus();
      }
    } else if (e.key === 'Escape') {
      if (state.extensionModalTaskId) {
        state.extensionModalTaskId = null;
        renderExtensionModal();
      } else if (state.selectedTaskId) {
        state.selectedTaskId = null;
        renderDrawer();
      }
    }
  });

  // Live countdown ticker
  setInterval(() => {
    document.querySelectorAll('[data-cd-id]').forEach((el) => {
      const id = Number(el.dataset.cdId);
      const t = state.tasks.find((x) => x.id === id);
      if (t) {
        const cd = formatCountdown(t.deadline_at, t.status);
        el.textContent = cd.text;
        el.className = `countdown ${cd.cls}`;
      }
    });
  }, 30000);

  bootstrap();
})();
