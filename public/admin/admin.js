(() => {
  const {
    getToken, setToken, clearToken, api, esc, initials,
    formatLocalTime, formatCountdown, statusClass, priorityColor,
    toast, initTheme, toggleTheme
  } = window.TMS;

  initTheme();

  const TASK_TEMPLATES = {
    '': null,
    cold_chain: {
      title: 'Daily Cold-Chain Hub Inspection',
      description: 'Verify refrigerator probe logs (+2C to +8C) and confirm insulated dispatch bags.',
      project: 'Cold Chain SLA',
      priority: 'High',
      recurrence: 'daily',
      subtasks: 'Check primary sensor log\nVerify backup battery\nSign compliance sheet',
    },
    pharmacy_audit: {
      title: 'Weekly Pharmacy Batch Expiry Audit',
      description: 'Identify SKUs expiring within 90 days and flag for distributor return.',
      project: 'Pharmacy Operations',
      priority: 'Medium',
      recurrence: 'weekly',
      subtasks: 'Export ERP inventory\nCross-check shelf batch\nSubmit credit note list',
    },
    sla_incident: {
      title: 'Delivery SLA Incident Postmortem',
      description: 'Document root cause, affected orders, and preventive action items.',
      project: 'Core Platform',
      priority: 'Critical',
      recurrence: 'none',
      subtasks: 'Collect timeline & logs\nIdentify root cause\nPublish action items',
    },
  };

  const state = {
    user: null,
    view: 'dashboard', // dashboard | board | extensions | reports | users | audit
    boardMode: 'list', // list | kanban
    dashboard: null,
    tasks: [],
    extensions: [],
    users: [],
    reports: null,
    auditLogs: [],
    history: [],
    historyEmployee: 'all',
    historyType: 'all',
    search: '',
    filterEmployee: 'all',
    filterProject: 'all',
    filterStatus: 'all',
    selectedTaskId: null,
    showCreateModal: false,
    showUserModal: false,
    showMyPasswordModal: false,
    editingUserId: null,
    createdCreds: null,
    counterExtId: null,
    mobileNavOpen: false,
  };

  const root = document.getElementById('root');

  async function bootstrap() {
    if (!getToken('admin')) {
      renderLogin();
      return;
    }
    try {
      const me = await api('/api/me', {}, 'admin');
      if (!['admin', 'super_admin'].includes(me.user.role)) {
        clearToken('admin');
        renderLogin();
        return;
      }
      state.user = me.user;
      await loadAllData();
      renderApp();
    } catch {
      clearToken('admin');
      renderLogin();
    }
  }

  async function loadAllData() {
    const [dRes, tRes, eRes, uRes, rRes, aRes, hRes] = await Promise.all([
      api('/api/admin/dashboard', {}, 'admin'),
      api('/api/admin/tasks', {}, 'admin'),
      api('/api/admin/extensions', {}, 'admin'),
      api('/api/admin/users', {}, 'admin'),
      api('/api/admin/reports', {}, 'admin'),
      api('/api/admin/audit-logs', {}, 'admin'),
      api('/api/admin/history', {}, 'admin'),
    ]);
    state.dashboard = dRes;
    state.tasks = tRes.tasks;
    state.extensions = eRes.extensions;
    state.users = uRes.users;
    state.reports = rRes;
    state.auditLogs = aRes.logs;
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
              <div style="font-size:11.5px;color:var(--brand);font-weight:600;">Admin Console</div>
            </div>
          </div>

          <h1 style="margin:0 0 6px;font-size:19px;font-weight:700;">Admin Sign In</h1>
          <p style="margin:0 0 20px;font-size:13px;color:var(--text-muted);">
            Restricted to Aeromeda Admins and Super Admins. Sign in with your email and password.
          </p>
          <form id="adminLoginForm">
            <div class="field">
              <label>Admin Email</label>
              <input class="input" type="email" id="adminEmail" placeholder="admin@aeromeda.com" required />
            </div>
            <div class="field">
              <label>Password</label>
              <input class="input" type="password" id="adminPw" placeholder="••••••••" required />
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
        document.getElementById('adminEmail').value = btn.dataset.email;
        document.getElementById('adminPw').value = 'Aeromeda@123';
      });
    });

    document.getElementById('adminLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            email: document.getElementById('adminEmail').value.trim(),
            password: document.getElementById('adminPw').value,
            portal: 'admin',
          }),
        }, 'admin');
        setToken('admin', res.token);
        state.user = res.user;
        await loadAllData();
        renderApp();
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  function renderApp() {
    const pendingExtCount = state.extensions.filter((e) => e.status === 'Pending').length;

    root.innerHTML = `
      <div class="app-shell">
        <div class="sidebar-backdrop ${state.mobileNavOpen ? 'open' : ''}" id="sidebarBackdrop"></div>
        <aside class="sidebar ${state.mobileNavOpen ? 'open' : ''}">
          <div class="brand-lockup">
            <img src="/assets/aeromeda-logo.png" alt="Aeromeda" />
            <div class="brand-meta">
              <span class="brand-name">TMS</span>
              <span class="brand-portal-tag">ADMIN CONSOLE</span>
            </div>
          </div>

          <nav class="nav-list">
            <button class="nav-item ${state.view === 'dashboard' ? 'active' : ''}" data-view="dashboard">
              <span class="nav-item-left">Dashboard</span>
            </button>
            <button class="nav-item ${state.view === 'board' ? 'active' : ''}" data-view="board">
              <span class="nav-item-left">Team Board</span>
              <span class="nav-badge">${state.tasks.length}</span>
            </button>
            <button class="nav-item ${state.view === 'extensions' ? 'active' : ''}" data-view="extensions">
              <span class="nav-item-left">Extension Queue</span>
              ${pendingExtCount ? `<span class="nav-badge">${pendingExtCount}</span>` : ''}
            </button>
            <button class="nav-item ${state.view === 'reports' ? 'active' : ''}" data-view="reports">
              <span class="nav-item-left">Reports &amp; SLA</span>
            </button>
            <button class="nav-item ${state.view === 'users' ? 'active' : ''}" data-view="users">
              <span class="nav-item-left">User Management</span>
            </button>
            <button class="nav-item ${state.view === 'history' ? 'active' : ''}" data-view="history">
              <span class="nav-item-left">Employee History</span>
              <span class="nav-badge">${state.history.length}</span>
            </button>
            <button class="nav-item ${state.view === 'audit' ? 'active' : ''}" data-view="audit">
              <span class="nav-item-left">Audit Log</span>
            </button>
          </nav>

          <div class="sidebar-footer">
            <div class="user-chip">
              <div class="avatar">${esc(initials(state.user.name))}</div>
              <div class="user-info">
                <div class="user-name">${esc(state.user.name)}</div>
                <div class="user-role">${esc(state.user.role.replace('_', ' '))}</div>
              </div>
            </div>
            <button class="btn btn-sm" id="myPwBtn" style="width:100%;">Change My Password</button>
            <button class="btn btn-sm" id="logoutBtn" style="width:100%;">Sign Out</button>
          </div>
        </aside>

        <div class="main-wrap">
          <header class="topbar">
            <div style="display:flex;align-items:center;gap:10px;">
              <button class="btn btn-sm mobile-menu-btn" id="mobileMenuBtn">Menu</button>
              <div class="search-box">
                <span class="search-icon">⌕</span>
                <input type="text" id="searchInput" placeholder="Search tasks, employees, or logs..." value="${esc(state.search)}" />
                <span class="kbd-hint">/</span>
              </div>
            </div>
            <div class="topbar-actions">
              <button class="btn btn-sm" id="themeToggleBtn">Theme</button>
              <button class="btn btn-primary btn-sm" id="newTaskBtn">+ New Task</button>
            </div>
          </header>

          <main class="content" id="mainContent"></main>
        </div>

        <nav class="bottom-nav" aria-label="Admin Mobile Navigation">
          <button class="bottom-nav-btn ${state.view === 'dashboard' ? 'active' : ''}" data-view="dashboard">
            <span>Home</span>
          </button>
          <button class="bottom-nav-btn ${state.view === 'board' ? 'active' : ''}" data-view="board">
            <span>Board</span>
          </button>
          <button class="bottom-nav-btn ${state.view === 'extensions' ? 'active' : ''}" data-view="extensions">
            <span>Appeals</span>
            ${pendingExtCount ? `<span class="bottom-nav-badge">${pendingExtCount}</span>` : ''}
          </button>
          <button class="bottom-nav-btn ${state.view === 'users' ? 'active' : ''}" data-view="users">
            <span>Users</span>
          </button>
          <button class="bottom-nav-btn ${['reports', 'audit'].includes(state.view) ? 'active' : ''}" id="mobileMoreBtn">
            <span>More</span>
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

    document.getElementById('mobileMoreBtn').addEventListener('click', () => {
      state.mobileNavOpen = true;
      renderApp();
    });

    document.getElementById('mobileMenuBtn').addEventListener('click', () => {
      state.mobileNavOpen = !state.mobileNavOpen;
      renderApp();
    });
    document.getElementById('sidebarBackdrop').addEventListener('click', () => {
      state.mobileNavOpen = false;
      renderApp();
    });
    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderMainContent();
    });
    document.getElementById('themeToggleBtn').addEventListener('click', () => toggleTheme());
    document.getElementById('newTaskBtn').addEventListener('click', () => {
      state.showCreateModal = true;
      renderCreateTaskModal();
    });
    document.getElementById('myPwBtn').addEventListener('click', () => {
      state.showMyPasswordModal = true;
      renderMyPasswordModal();
    });
    document.getElementById('logoutBtn').addEventListener('click', async () => {
      try { await api('/api/auth/logout', { method: 'POST' }, 'admin'); } catch { }
      clearToken('admin');
      state.user = null;
      renderLogin();
    });

    renderMainContent();
    renderTaskDrawer();
    renderCreateTaskModal();
    renderUserModal();
    renderMyPasswordModal();
    renderCounterModal();
  }

  function renderMainContent() {
    const host = document.getElementById('mainContent');
    if (!host) return;
    const q = state.search.trim().toLowerCase();

    if (state.view === 'dashboard') {
      const c = state.dashboard.counts;
      const heatmap = state.dashboard.heatmap;
      const alertTasks = state.tasks.filter((t) => t.status === 'Overdue' || t.at_risk);

      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">Operations Dashboard</h1>
            <p class="page-subtitle">Real-time SLA health across Aeromeda teams</p>
          </div>
          <button class="btn btn-sm" id="goExtBtn">Pending Extensions (${c.pending_extensions})</button>
        </div>

        <div class="kpi-grid">
          <div class="card kpi-card">
            <div class="kpi-label">Due Today</div>
            <div class="kpi-value">${c.due_today}</div>
            <div class="kpi-meta">Active deadlines today</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">At Risk</div>
            <div class="kpi-value" style="color:var(--status-risk);">${c.at_risk}</div>
            <div class="kpi-meta">50% elapsed, &lt;25% progress</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">Overdue</div>
            <div class="kpi-value" style="color:var(--status-overdue);">${c.overdue}</div>
            <div class="kpi-meta">Deadline passed</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">Completed</div>
            <div class="kpi-value" style="color:var(--brand);">${c.completed}</div>
            <div class="kpi-meta">Completed or verified</div>
          </div>
        </div>

        <div class="card" style="margin-bottom:24px;">
          <div class="panel-header">
            <h3 style="margin:0;font-size:15px;">Employee Workload Heatmap</h3>
            <span class="desktop-only" style="font-size:12px;color:var(--text-muted);">Active, at-risk, and overdue distribution</span>
          </div>
          <div class="table-wrap desktop-only">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Team Member</th>
                  <th>Team</th>
                  <th>Active</th>
                  <th>At Risk</th>
                  <th>Overdue</th>
                  <th>Completed</th>
                </tr>
              </thead>
              <tbody>
                ${heatmap.filter((h) => !q || h.name.toLowerCase().includes(q) || h.team.toLowerCase().includes(q)).map((h) => `
                  <tr>
                    <td style="font-weight:600;">${esc(h.name)}</td>
                    <td style="color:var(--text-secondary);">${esc(h.team)}</td>
                    <td><span class="heatmap-cell ${h.active === 0 ? 'heat-0' : (h.active >= 3 ? 'heat-warn' : 'heat-ok')}">${h.active}</span></td>
                    <td><span class="heatmap-cell ${h.at_risk > 0 ? 'heat-warn' : 'heat-0'}">${h.at_risk}</span></td>
                    <td><span class="heatmap-cell ${h.overdue > 0 ? 'heat-crit' : 'heat-0'}">${h.overdue}</span></td>
                    <td><span class="heatmap-cell ${h.completed > 0 ? 'heat-ok' : 'heat-0'}">${h.completed}</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <div class="mobile-only" style="padding:12px;">
            <div class="mobile-task-list">
              ${heatmap.filter((h) => !q || h.name.toLowerCase().includes(q) || h.team.toLowerCase().includes(q)).map((h) => `
                <div style="padding:10px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--bg-canvas);">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                    <strong style="font-size:13.5px;">${esc(h.name)}</strong>
                    <span style="font-size:11.5px;color:var(--text-muted);">${esc(h.team)}</span>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;font-size:11.5px;">
                    <span class="heatmap-cell ${h.active === 0 ? 'heat-0' : (h.active >= 3 ? 'heat-warn' : 'heat-ok')}">Active: ${h.active}</span>
                    <span class="heatmap-cell ${h.at_risk > 0 ? 'heat-warn' : 'heat-0'}">Risk: ${h.at_risk}</span>
                    <span class="heatmap-cell ${h.overdue > 0 ? 'heat-crit' : 'heat-0'}">Late: ${h.overdue}</span>
                    <span class="heatmap-cell ${h.completed > 0 ? 'heat-ok' : 'heat-0'}">Done: ${h.completed}</span>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        </div>

        <div class="card">
          <div class="panel-header">
            <h3 style="margin:0;font-size:15px;">Attention Required (Overdue &amp; At Risk)</h3>
          </div>
          <div class="table-wrap desktop-only">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Task</th>
                  <th>Assignees</th>
                  <th>Countdown</th>
                  <th>Status</th>
                  <th>Progress</th>
                </tr>
              </thead>
              <tbody>
                ${alertTasks.length === 0 ? `<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted);">All tasks are on track.</td></tr>` : alertTasks.map((t) => {
        const cd = formatCountdown(t.deadline_at, t.status);
        return `
                    <tr class="clickable" data-task-id="${t.id}">
                      <td>
                        <div style="font-weight:600;">${esc(t.title)}</div>
                        <div style="font-size:12px;color:var(--text-muted);">${esc(t.project)}</div>
                      </td>
                      <td>${esc(t.assignees.map((a) => a.name).join(', '))}</td>
                      <td><span class="countdown ${cd.cls}">${esc(cd.text)}</span></td>
                      <td><span class="pill ${statusClass(t.status)}"><span class="pill-dot"></span>${esc(t.status)}</span></td>
                      <td class="tabular">${t.progress}%</td>
                    </tr>
                  `;
      }).join('')}
              </tbody>
            </table>
          </div>
          <div class="mobile-only" style="padding:12px;">
            <div class="mobile-task-list">
              ${alertTasks.length === 0 ? `<div style="text-align:center;padding:16px;color:var(--text-muted);">All tasks are on track.</div>` : alertTasks.map((t) => {
        const cd = formatCountdown(t.deadline_at, t.status);
        return `
                  <div class="mobile-task-card" data-task-id="${t.id}">
                    <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px;">
                      <strong style="font-size:14px;">${esc(t.title)}</strong>
                      <span class="countdown ${cd.cls}">${esc(cd.text)}</span>
                    </div>
                    <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">${esc(t.assignees.map((a) => a.name).join(', '))}</div>
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                      <span class="pill ${statusClass(t.status)}"><span class="pill-dot"></span>${esc(t.status)}</span>
                      <span class="tabular" style="font-size:12px;font-weight:600;">${t.progress}%</span>
                    </div>
                  </div>
                `;
      }).join('')}
            </div>
          </div>
        </div>
      `;

      document.getElementById('goExtBtn').addEventListener('click', () => {
        state.view = 'extensions';
        renderApp();
      });
      host.querySelectorAll('[data-task-id]').forEach((r) => {
        r.addEventListener('click', () => {
          state.selectedTaskId = Number(r.dataset.taskId);
          renderTaskDrawer();
        });
      });
    } else if (state.view === 'board') {
      const projects = [...new Set(state.tasks.map((t) => t.project))];
      const employees = state.users.filter((u) => u.role === 'employee');

      const filtered = state.tasks.filter((t) => {
        if (state.filterEmployee !== 'all' && !t.assignees.some((a) => String(a.id) === state.filterEmployee)) return false;
        if (state.filterProject !== 'all' && t.project !== state.filterProject) return false;
        if (state.filterStatus !== 'all' && t.status !== state.filterStatus) return false;
        if (q && !t.title.toLowerCase().includes(q) && !t.project.toLowerCase().includes(q)) return false;
        return true;
      });

      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">Team Board</h1>
            <p class="page-subtitle">Filter by employee, project, or status</p>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-sm ${state.boardMode === 'list' ? 'btn-primary' : ''}" id="modeListBtn">List</button>
            <button class="btn btn-sm ${state.boardMode === 'kanban' ? 'btn-primary' : ''}" id="modeKanbanBtn">Kanban</button>
          </div>
        </div>

        <div class="filter-bar">
          <select class="select" id="fEmp">
            <option value="all">All Employees</option>
            ${employees.map((e) => `<option value="${e.id}" ${state.filterEmployee === String(e.id) ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}
          </select>
          <select class="select" id="fProj">
            <option value="all">All Projects</option>
            ${projects.map((p) => `<option value="${esc(p)}" ${state.filterProject === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
          </select>
          <select class="select" id="fStat">
            <option value="all">All Statuses</option>
            ${['Assigned', 'In Progress', 'Blocked', 'Extension Requested', 'Overdue', 'Completed', 'Verified'].map((s) => `<option value="${s}" ${state.filterStatus === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>

        ${state.boardMode === 'list' ? `
          <div class="card desktop-only">
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Assignees</th>
                    <th>Countdown</th>
                    <th>Priority</th>
                    <th>Status</th>
                    <th>Progress</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered.map((t) => {
        const cd = formatCountdown(t.deadline_at, t.status);
        return `
                      <tr class="clickable" data-task-id="${t.id}">
                        <td>
                          <div style="font-weight:600;">${esc(t.title)}</div>
                          <div style="font-size:12px;color:var(--text-muted);">${esc(t.project)}</div>
                        </td>
                        <td>${esc(t.assignees.map((a) => a.name).join(', '))}</td>
                        <td><span class="countdown ${cd.cls}">${esc(cd.text)}</span></td>
                        <td><span style="${priorityColor(t.priority)}">${esc(t.priority)}</span></td>
                        <td><span class="pill ${statusClass(t.status)}"><span class="pill-dot"></span>${esc(t.status)}</span></td>
                        <td style="min-width:130px;">
                          <div class="progress-wrap">
                            <div class="progress-track"><div class="progress-fill ${t.status === 'Overdue' ? 'overdue' : ''}" style="width:${t.progress}%"></div></div>
                            <span class="progress-pct">${t.progress}%</span>
                          </div>
                        </td>
                      </tr>
                    `;
      }).join('')}
                </tbody>
              </table>
            </div>
          </div>
          <div class="mobile-only mobile-task-list">
            ${filtered.map((t) => {
        const cd = formatCountdown(t.deadline_at, t.status);
        return `
                <div class="mobile-task-card" data-task-id="${t.id}">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:6px;">
                    <div>
                      <div style="font-weight:700;font-size:14.5px;">${esc(t.title)}</div>
                      <div style="font-size:12px;color:var(--text-muted);">${esc(t.project)} · <span style="${priorityColor(t.priority)}">${esc(t.priority)}</span></div>
                    </div>
                    <span class="countdown ${cd.cls}">${esc(cd.text)}</span>
                  </div>
                  <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">${esc(t.assignees.map((a) => a.name).join(', '))}</div>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                    <span class="pill ${statusClass(t.status)}"><span class="pill-dot"></span>${esc(t.status)}</span>
                    <div class="progress-wrap" style="flex:1;max-width:140px;">
                      <div class="progress-track"><div class="progress-fill ${t.status === 'Overdue' ? 'overdue' : ''}" style="width:${t.progress}%"></div></div>
                      <span class="progress-pct">${t.progress}%</span>
                    </div>
                  </div>
                </div>
              `;
      }).join('')}
          </div>
        ` : `
          <div class="kanban-grid">
            ${[
          { title: 'Assigned', statuses: ['Assigned'] },
          { title: 'In Progress / Blocked', statuses: ['In Progress', 'Blocked', 'Extension Requested'] },
          { title: 'Overdue', statuses: ['Overdue'] },
          { title: 'Completed / Verified', statuses: ['Completed', 'Verified'] },
        ].map((col) => {
          const items = filtered.filter((t) => col.statuses.includes(t.status));
          return `
                <div class="kanban-col">
                  <div class="kanban-col-head">
                    <span>${esc(col.title)}</span>
                    <span>${items.length}</span>
                  </div>
                  ${items.map((t) => {
            const cd = formatCountdown(t.deadline_at, t.status);
            return `
                      <div class="kanban-card" data-task-id="${t.id}">
                        <div style="font-size:11.5px;color:var(--text-muted);margin-bottom:4px;">${esc(t.project)}</div>
                        <div style="font-weight:600;margin-bottom:8px;">${esc(t.title)}</div>
                        <div style="display:flex;justify-content:space-between;align-items:center;">
                          <span class="countdown ${cd.cls}" style="font-size:11px;">${esc(cd.text)}</span>
                          <span class="tabular" style="font-size:12px;font-weight:600;">${t.progress}%</span>
                        </div>
                      </div>
                    `;
          }).join('')}
                </div>
              `;
        }).join('')}
          </div>
        `}
      `;

      document.getElementById('modeListBtn').addEventListener('click', () => { state.boardMode = 'list'; renderMainContent(); });
      document.getElementById('modeKanbanBtn').addEventListener('click', () => { state.boardMode = 'kanban'; renderMainContent(); });
      document.getElementById('fEmp').addEventListener('change', (e) => { state.filterEmployee = e.target.value; renderMainContent(); });
      document.getElementById('fProj').addEventListener('change', (e) => { state.filterProject = e.target.value; renderMainContent(); });
      document.getElementById('fStat').addEventListener('change', (e) => { state.filterStatus = e.target.value; renderMainContent(); });
      host.querySelectorAll('[data-task-id]').forEach((el) => {
        el.addEventListener('click', () => {
          state.selectedTaskId = Number(el.dataset.taskId);
          renderTaskDrawer();
        });
      });
    } else if (state.view === 'extensions') {
      const list = state.extensions.filter((e) => !q || e.task_title.toLowerCase().includes(q) || e.requester_name.toLowerCase().includes(q));
      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">Extension Queue</h1>
            <p class="page-subtitle">Approve, reject, or counter-propose employee deadline appeals</p>
          </div>
        </div>
        <div class="card desktop-only">
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Task &amp; Requester</th>
                  <th>Reason</th>
                  <th>Original → Requested</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${list.length === 0 ? `<tr><td colspan="5" style="text-align:center;padding:28px;color:var(--text-muted);">No extension appeals.</td></tr>` : list.map((ext) => `
                  <tr>
                    <td>
                      <div style="font-weight:600;">${esc(ext.task_title)}</div>
                      <div style="font-size:12px;color:var(--text-muted);">${esc(ext.requester_name)} · ${esc(ext.requester_team)}</div>
                    </td>
                    <td style="max-width:280px;">
                      <div style="font-size:12px;font-weight:600;color:var(--text-secondary);">${esc(ext.reason_category)}</div>
                      <div style="font-size:12.5px;color:var(--text-muted);">${esc(ext.reason)}</div>
                    </td>
                    <td class="tabular" style="font-size:12.5px;">
                      <div>Old: ${esc(formatLocalTime(ext.old_deadline))}</div>
                      <div style="color:var(--brand);font-weight:600;">New: ${esc(formatLocalTime(ext.new_deadline))}</div>
                    </td>
                    <td>
                      <span class="pill ${ext.status === 'Pending' ? 'status-risk' : (ext.status === 'Rejected' ? 'status-overdue' : 'status-completed')}">${esc(ext.status)}</span>
                    </td>
                    <td>
                      ${ext.status === 'Pending' ? `
                        <div style="display:flex;gap:6px;">
                          <button class="btn btn-primary btn-sm ext-act" data-id="${ext.id}" data-act="Approved">Approve</button>
                          <button class="btn btn-sm ext-counter" data-id="${ext.id}">Counter</button>
                          <button class="btn btn-danger btn-sm ext-act" data-id="${ext.id}" data-act="Rejected">Reject</button>
                        </div>
                      ` : `<span style="font-size:12px;color:var(--text-muted);">Decided by ${esc(ext.decider_name || 'Admin')}</span>`}
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
        <div class="mobile-only mobile-task-list">
          ${list.length === 0 ? `<div class="card card-pad" style="text-align:center;color:var(--text-muted);">No extension appeals.</div>` : list.map((ext) => `
            <div class="mobile-task-card">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:6px;">
                <div>
                  <div style="font-weight:700;font-size:14.5px;">${esc(ext.task_title)}</div>
                  <div style="font-size:12px;color:var(--text-muted);">${esc(ext.requester_name)} · ${esc(ext.requester_team)}</div>
                </div>
                <span class="pill ${ext.status === 'Pending' ? 'status-risk' : (ext.status === 'Rejected' ? 'status-overdue' : 'status-completed')}">${esc(ext.status)}</span>
              </div>
              <div style="font-size:12.5px;margin-bottom:8px;">
                <strong>${esc(ext.reason_category)}:</strong> ${esc(ext.reason)}
              </div>
              <div class="tabular" style="font-size:12px;color:var(--text-secondary);margin-bottom:10px;">
                <div>Old: ${esc(formatLocalTime(ext.old_deadline))}</div>
                <div style="color:var(--brand);font-weight:600;">New: ${esc(formatLocalTime(ext.new_deadline))}</div>
              </div>
              ${ext.status === 'Pending' ? `
                <div style="display:flex;gap:6px;">
                  <button class="btn btn-primary btn-sm ext-act" style="flex:1;" data-id="${ext.id}" data-act="Approved">Approve</button>
                  <button class="btn btn-sm ext-counter" style="flex:1;" data-id="${ext.id}">Counter</button>
                  <button class="btn btn-danger btn-sm ext-act" style="flex:1;" data-id="${ext.id}" data-act="Rejected">Reject</button>
                </div>
              ` : `<div style="font-size:12px;color:var(--text-muted);">Decided by ${esc(ext.decider_name || 'Admin')}</div>`}
            </div>
          `).join('')}
        </div>
      `;

      host.querySelectorAll('.ext-act').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api(`/api/admin/extensions/${btn.dataset.id}/decide`, {
            method: 'POST',
            body: JSON.stringify({ decision: btn.dataset.act }),
          }, 'admin');
          await loadAllData();
          renderApp();
          toast(`Extension ${btn.dataset.act.toLowerCase()}`);
        });
      });

      host.querySelectorAll('.ext-counter').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.counterExtId = Number(btn.dataset.id);
          renderCounterModal();
        });
      });
    } else if (state.view === 'reports') {
      const s = state.reports.summary;
      const rows = state.reports.by_employee;
      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">SLA &amp; Workload Reports</h1>
            <p class="page-subtitle">On-time delivery, average delay, and extension frequency</p>
          </div>
          <div style="display:flex;gap:8px;" class="no-print">
            <button class="btn btn-sm" id="exportCsvBtn">Export Excel (CSV)</button>
            <button class="btn btn-primary btn-sm" id="printPdfBtn">Export PDF</button>
          </div>
        </div>

        <div class="kpi-grid">
          <div class="card kpi-card">
            <div class="kpi-label">On-Time Rate</div>
            <div class="kpi-value" style="color:var(--brand);">${s.on_time_rate}%</div>
            <div class="kpi-meta">Across ${s.total_tasks} total tasks</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">Average Delay</div>
            <div class="kpi-value">${s.avg_delay_hours}h</div>
            <div class="kpi-meta">For late / overdue tasks</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">Extension Requests</div>
            <div class="kpi-value">${s.extension_count}</div>
            <div class="kpi-meta">${s.extension_approval_rate}% approval rate</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">Active Employees</div>
            <div class="kpi-value">${rows.length}</div>
            <div class="kpi-meta">Tracked in SLA report</div>
          </div>
        </div>

        <div class="card">
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Team</th>
                  <th>Assigned</th>
                  <th>Completed</th>
                  <th>Overdue</th>
                  <th>On-Time Rate</th>
                  <th>Extensions</th>
                </tr>
              </thead>
              <tbody>
                ${rows.map((r) => `
                  <tr>
                    <td style="font-weight:600;">${esc(r.name)}</td>
                    <td>${esc(r.team)}</td>
                    <td class="tabular">${r.assigned}</td>
                    <td class="tabular">${r.completed}</td>
                    <td class="tabular" style="color:${r.overdue ? 'var(--status-overdue)' : 'inherit'};">${r.overdue}</td>
                    <td class="tabular" style="font-weight:600;color:var(--brand);">${r.on_time_rate}%</td>
                    <td class="tabular">${r.extensions}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;

      document.getElementById('printPdfBtn').addEventListener('click', () => window.print());
      document.getElementById('exportCsvBtn').addEventListener('click', async () => {
        const res = await fetch('/api/admin/reports?format=csv', {
          headers: { Authorization: `Bearer ${getToken('admin')}` },
        });
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'aeromeda_tms_report.csv';
        a.click();
        URL.revokeObjectURL(url);
      });
    } else if (state.view === 'users') {
      const list = state.users.filter((u) => !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q) || u.team.toLowerCase().includes(q));
      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">User Management</h1>
            <p class="page-subtitle">Add or deactivate employees, assign roles and teams</p>
          </div>
          <button class="btn btn-primary btn-sm" id="addUserBtn">+ Add Member</button>
        </div>
        <div class="card desktop-only">
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Team</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                ${list.map((u) => `
                  <tr>
                    <td style="font-weight:600;">${esc(u.name)}</td>
                    <td style="color:var(--text-secondary);">${esc(u.email)}</td>
                    <td><span class="pill status-assigned">${esc(u.role)}</span></td>
                    <td>${esc(u.team)}</td>
                    <td><span class="pill ${u.status === 'active' ? 'status-completed' : 'status-overdue'}">${esc(u.status)}</span></td>
                    <td>
                      <div style="display:flex;gap:6px;">
                        <button class="btn btn-sm edit-user-btn" data-id="${u.id}">Edit / Password</button>
                        <button class="btn btn-sm toggle-user-btn" data-id="${u.id}" ${u.id === state.user.id ? 'disabled' : ''}>
                          ${u.status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
        <div class="mobile-only mobile-task-list">
          ${list.map((u) => `
            <div class="mobile-task-card">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:6px;">
                <div>
                  <div style="font-weight:700;font-size:14.5px;">${esc(u.name)}</div>
                  <div style="font-size:12px;color:var(--text-muted);">${esc(u.email)}</div>
                </div>
                <span class="pill ${u.status === 'active' ? 'status-completed' : 'status-overdue'}">${esc(u.status)}</span>
              </div>
              <div style="display:flex;gap:6px;align-items:center;margin-bottom:10px;font-size:12px;color:var(--text-secondary);">
                <span class="pill status-assigned">${esc(u.role)}</span>
                <span>${esc(u.team)}</span>
              </div>
              <div style="display:flex;gap:6px;">
                <button class="btn btn-sm edit-user-btn" style="flex:1;" data-id="${u.id}">Edit / Password</button>
                <button class="btn btn-sm toggle-user-btn" style="flex:1;" data-id="${u.id}" ${u.id === state.user.id ? 'disabled' : ''}>
                  ${u.status === 'active' ? 'Deactivate' : 'Activate'}
                </button>
              </div>
            </div>
          `).join('')}
        </div>
      `;

      document.getElementById('addUserBtn').addEventListener('click', () => {
        state.createdCreds = null;
        state.editingUserId = null;
        state.showUserModal = true;
        renderUserModal();
      });
      host.querySelectorAll('.edit-user-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.createdCreds = null;
          state.editingUserId = Number(btn.dataset.id);
          state.showUserModal = true;
          renderUserModal();
        });
      });
      host.querySelectorAll('.toggle-user-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api(`/api/admin/users/${btn.dataset.id}/toggle-status`, { method: 'POST' }, 'admin');
            await loadAllData();
            renderApp();
            toast('User status updated');
          } catch (err) {
            toast(err.message, true);
          }
        });
      });
    } else if (state.view === 'audit') {
      const list = state.auditLogs.filter((l) => !q || l.actor_name.toLowerCase().includes(q) || l.action.toLowerCase().includes(q));
      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">Audit Log</h1>
            <p class="page-subtitle">Immutable trail of deadline, status, and user changes</p>
          </div>
        </div>
        <div class="card">
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Entity</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                ${list.map((l) => `
                  <tr>
                    <td class="tabular" style="font-size:12px;color:var(--text-muted);">${esc(formatLocalTime(l.timestamp))}</td>
                    <td style="font-weight:600;">${esc(l.actor_name)}</td>
                    <td><span class="pill status-assigned">${esc(l.action)}</span></td>
                    <td>${esc(l.entity)} #${l.entity_id || '—'}</td>
                    <td style="font-size:12px;color:var(--text-secondary);max-width:340px;overflow:hidden;text-overflow:ellipsis;">
                      ${l.before_json ? `Before: ${esc(l.before_json)} · ` : ''}
                      ${l.after_json ? `After: ${esc(l.after_json)}` : ''}
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    } else if (state.view === 'history') {
      const employees = state.users.filter((u) => u.role === 'employee');
      const events = state.history.filter((ev) => {
        if (state.historyEmployee !== 'all' && String(ev.user_id) !== state.historyEmployee) return false;
        if (state.historyType !== 'all' && ev.event_type !== state.historyType) return false;
        if (q && !ev.task_title.toLowerCase().includes(q) && !ev.detail.toLowerCase().includes(q) && !ev.user_name.toLowerCase().includes(q)) return false;
        return true;
      });
      const badgeCls = (t) => (t === 'completed' ? 'status-completed' : (t === 'extension' ? 'status-risk' : (t === 'progress' ? 'status-progress' : 'status-assigned')));

      host.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">Employee Activity History</h1>
            <p class="page-subtitle">Complete record of every employee's tasks, progress updates, comments, and extensions</p>
          </div>
          <button class="btn btn-sm" id="downloadBackupBtn">Download DB Backup</button>
        </div>

        <div class="filter-bar">
          <select class="select" id="hEmp">
            <option value="all">All Employees</option>
            ${employees.map((e) => `<option value="${e.id}" ${state.historyEmployee === String(e.id) ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}
          </select>
          <select class="select" id="hType">
            <option value="all" ${state.historyType === 'all' ? 'selected' : ''}>All Events</option>
            <option value="assigned" ${state.historyType === 'assigned' ? 'selected' : ''}>Assigned</option>
            <option value="progress" ${state.historyType === 'progress' ? 'selected' : ''}>Progress Updates</option>
            <option value="comment" ${state.historyType === 'comment' ? 'selected' : ''}>Comments</option>
            <option value="extension" ${state.historyType === 'extension' ? 'selected' : ''}>Extensions</option>
            <option value="completed" ${state.historyType === 'completed' ? 'selected' : ''}>Completed</option>
          </select>
        </div>

        <div class="card card-pad">
          ${events.length === 0 ? `<div style="text-align:center;padding:24px;color:var(--text-muted);">No history entries match this filter.</div>` : events.map((ev) => `
            <div style="padding:10px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:flex-start;gap:12px;cursor:pointer;" data-task-id="${ev.task_id}">
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span class="pill ${badgeCls(ev.event_type)}">${esc(ev.event_type)}</span>
                  <strong>${esc(ev.user_name)}</strong>
                  <span style="color:var(--text-muted);">·</span>
                  <span style="font-weight:600;">${esc(ev.task_title)}</span>
                </div>
                <div style="color:var(--text-secondary);font-size:13px;margin-top:4px;">${esc(ev.detail)}</div>
              </div>
              <div class="tabular" style="font-size:11.5px;color:var(--text-muted);white-space:nowrap;">${esc(formatLocalTime(ev.timestamp))}</div>
            </div>
          `).join('')}
        </div>
      `;

      document.getElementById('hEmp').addEventListener('change', (e) => { state.historyEmployee = e.target.value; renderMainContent(); });
      document.getElementById('hType').addEventListener('change', (e) => { state.historyType = e.target.value; renderMainContent(); });
      host.querySelectorAll('[data-task-id]').forEach((row) => {
        row.addEventListener('click', () => {
          state.selectedTaskId = Number(row.dataset.taskId);
          renderTaskDrawer();
        });
      });
      document.getElementById('downloadBackupBtn').addEventListener('click', async () => {
        const res = await fetch('/api/admin/backup', {
          headers: { Authorization: `Bearer ${getToken('admin')}` },
        });
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `aeromeda_tms_backup_${new Date().toISOString().slice(0, 10)}.db`;
        a.click();
        URL.revokeObjectURL(url);
        toast('Database backup downloaded');
      });
    }
  }

  function renderTaskDrawer() {
    const host = document.getElementById('drawerHost');
    if (!host) return;
    const task = state.tasks.find((t) => t.id === state.selectedTaskId);
    if (!task) {
      host.innerHTML = '';
      return;
    }
    const cd = formatCountdown(task.deadline_at, task.status);
    host.innerHTML = `
      <div class="overlay" id="adminDrawerOverlay">
        <div class="drawer" onclick="event.stopPropagation()">
          <div class="panel-header">
            <div>
              <div style="font-size:11.5px;color:var(--text-muted);font-weight:600;">${esc(task.project)} · Task #${task.id}</div>
              <h2 style="margin:2px 0 0;font-size:16px;font-weight:700;">${esc(task.title)}</h2>
            </div>
            <button class="btn btn-sm" id="closeAdminDrawerBtn">Close</button>
          </div>
          <div class="panel-body">
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:14px;">
              <span class="pill ${statusClass(task.status)}"><span class="pill-dot"></span>${esc(task.status)}</span>
              <span class="countdown ${cd.cls}">${esc(cd.text)}</span>
              <span style="font-size:12px;color:var(--text-muted);">Due ${esc(formatLocalTime(task.deadline_at))}</span>
            </div>
            <p style="margin:0 0 14px;color:var(--text-secondary);">${esc(task.description || 'No description')}</p>
            <div style="font-size:12.5px;margin-bottom:16px;">
              <strong>Assignees:</strong> ${esc(task.assignees.map((a) => a.name).join(', '))}
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;">
              ${task.status === 'Completed' ? `
                <button class="btn btn-primary btn-sm" id="verifyTaskBtn">Verify Quality (Mark Verified)</button>
              ` : ''}
              <button class="btn btn-danger btn-sm" id="deleteTaskBtn">Delete Task</button>
            </div>
            <div style="font-weight:700;font-size:13px;margin-bottom:6px;">Progress History</div>
            ${task.progress_updates.length === 0 ? `<div style="font-size:12.5px;color:var(--text-muted);margin-bottom:14px;">No updates yet.</div>` : task.progress_updates.map((u) => `
              <div style="padding:8px 0;border-bottom:1px solid var(--border);font-size:12.5px;">
                <strong>${u.percent}% · ${esc(u.user_name)}</strong>
                <span style="float:right;color:var(--text-muted);">${esc(formatLocalTime(u.timestamp))}</span>
                <div style="color:var(--text-secondary);">${esc(u.note)}</div>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;

    document.getElementById('adminDrawerOverlay').addEventListener('click', () => { state.selectedTaskId = null; renderTaskDrawer(); });
    document.getElementById('closeAdminDrawerBtn').addEventListener('click', () => { state.selectedTaskId = null; renderTaskDrawer(); });
    const vBtn = document.getElementById('verifyTaskBtn');
    if (vBtn) {
      vBtn.addEventListener('click', async () => {
        await api(`/api/admin/tasks/${task.id}/verify`, { method: 'POST' }, 'admin');
        await loadAllData();
        renderApp();
        toast('Task verified');
      });
    }
    document.getElementById('deleteTaskBtn').addEventListener('click', async () => {
      if (!confirm(`Delete task "${task.title}"? This cannot be undone.`)) return;
      try {
        await api(`/api/admin/tasks/${task.id}/delete`, { method: 'POST' }, 'admin');
        state.selectedTaskId = null;
        await loadAllData();
        renderApp();
        toast('Task deleted');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  function renderCreateTaskModal() {
    const host = document.getElementById('modalHost');
    if (!host || !state.showCreateModal) return;
    const employees = state.users.filter((u) => u.status === 'active');
    const defaultDl = new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 16);

    host.innerHTML = `
      <div class="overlay center" id="createOverlay">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="panel-header">
            <h3 style="margin:0;font-size:15px;font-weight:700;">Create &amp; Assign Task</h3>
            <button class="btn btn-sm" id="closeCreateBtn">Cancel</button>
          </div>
          <form id="createTaskForm">
            <div class="panel-body">
              <div class="field">
                <label>Template (Optional)</label>
                <select class="select" id="tplSelect">
                  <option value="">Blank Task</option>
                  <option value="cold_chain">Daily Cold-Chain Hub Inspection</option>
                  <option value="pharmacy_audit">Weekly Pharmacy Batch Expiry Audit</option>
                  <option value="sla_incident">Delivery SLA Incident Postmortem</option>
                </select>
              </div>
              <div class="field">
                <label>Title</label>
                <input class="input" id="tTitle" required />
              </div>
              <div class="field">
                <label>Description</label>
                <textarea class="textarea" id="tDesc"></textarea>
              </div>
              <div class="form-grid-2">
                <div class="field">
                  <label>Project / Team</label>
                  <input class="input" id="tProj" value="Pharmacy Operations" />
                </div>
                <div class="field">
                  <label>Priority</label>
                  <select class="select" id="tPrio">
                    <option>Low</option>
                    <option selected>Medium</option>
                    <option>High</option>
                    <option>Critical</option>
                  </select>
                </div>
              </div>
              <div class="form-grid-2">
                <div class="field">
                  <label>Deadline</label>
                  <input class="input" type="datetime-local" id="tDeadline" value="${defaultDl}" required />
                </div>
                <div class="field">
                  <label>Recurrence</label>
                  <select class="select" id="tRec">
                    <option value="none">None</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <label>Assignees (one or many)</label>
                <div class="multi-check">
                  ${employees.map((e) => `
                    <label><input type="checkbox" class="t-assignee" value="${e.id}" /> ${esc(e.name)}</label>
                  `).join('')}
                </div>
              </div>
              <div class="field">
                <label>Subtasks (one per line)</label>
                <textarea class="textarea" id="tSubs" placeholder="Step 1&#10;Step 2"></textarea>
              </div>
            </div>
            <div class="panel-footer">
              <button type="submit" class="btn btn-primary btn-sm">Create Task</button>
            </div>
          </form>
        </div>
      </div>
    `;

    const close = () => { state.showCreateModal = false; host.innerHTML = ''; };
    document.getElementById('createOverlay').addEventListener('click', close);
    document.getElementById('closeCreateBtn').addEventListener('click', close);

    document.getElementById('tplSelect').addEventListener('change', (e) => {
      const tpl = TASK_TEMPLATES[e.target.value];
      if (!tpl) return;
      document.getElementById('tTitle').value = tpl.title;
      document.getElementById('tDesc').value = tpl.description;
      document.getElementById('tProj').value = tpl.project;
      document.getElementById('tPrio').value = tpl.priority;
      document.getElementById('tRec').value = tpl.recurrence;
      document.getElementById('tSubs').value = tpl.subtasks;
    });

    document.getElementById('createTaskForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const assignee_ids = [...document.querySelectorAll('.t-assignee:checked')].map((c) => Number(c.value));
      if (!assignee_ids.length) {
        toast('Select at least one assignee', true);
        return;
      }
      const subtasks = document.getElementById('tSubs').value.split('\n').map((s) => s.trim()).filter(Boolean);
      try {
        await api('/api/admin/tasks', {
          method: 'POST',
          body: JSON.stringify({
            title: document.getElementById('tTitle').value.trim(),
            description: document.getElementById('tDesc').value.trim(),
            project: document.getElementById('tProj').value.trim(),
            priority: document.getElementById('tPrio').value,
            deadline_at: new Date(document.getElementById('tDeadline').value).toISOString(),
            recurrence: document.getElementById('tRec').value,
            assignee_ids,
            subtasks,
          }),
        }, 'admin');
        state.showCreateModal = false;
        await loadAllData();
        renderApp();
        toast('Task created and assignees notified');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  function renderUserModal() {
    const host = document.getElementById('modalHost');
    if (!host || !state.showUserModal) return;

    if (state.createdCreds) {
      const c = state.createdCreds;
      const portalUrl = `${window.location.origin}${c.role === 'employee' ? '/app/' : '/admin/'}`;
      const shareText = `Aeromeda TMS Login Credentials\nPortal: ${portalUrl}\nEmail: ${c.email}\nPassword: ${c.password}`;
      host.innerHTML = `
        <div class="overlay center" id="userOverlay">
          <div class="modal" onclick="event.stopPropagation()">
            <div class="panel-header">
              <h3 style="margin:0;font-size:15px;font-weight:700;">Account Created · Share Credentials</h3>
              <button class="btn btn-sm" id="closeUserBtn">Done</button>
            </div>
            <div class="panel-body">
              <p style="margin:0 0 12px;font-size:13px;color:var(--text-secondary);">
                Share these login details with <strong>${esc(c.name)}</strong>. They can sign in immediately.
              </p>
              <div class="card card-pad" style="background:var(--bg-canvas);font-size:13px;">
                <div style="margin-bottom:6px;"><strong>Portal:</strong> <span>${esc(portalUrl)}</span></div>
                <div style="margin-bottom:6px;"><strong>Email ID:</strong> <span class="tabular">${esc(c.email)}</span></div>
                <div><strong>Password:</strong> <span class="tabular" style="font-weight:700;color:var(--brand);">${esc(c.password)}</span></div>
              </div>
            </div>
            <div class="panel-footer">
              <button type="button" class="btn btn-sm" id="copyCredsBtn">Copy Credentials</button>
              <button type="button" class="btn btn-primary btn-sm" id="doneCredsBtn">Done</button>
            </div>
          </div>
        </div>
      `;
      const close = () => { state.showUserModal = false; state.createdCreds = null; host.innerHTML = ''; };
      document.getElementById('userOverlay').addEventListener('click', close);
      document.getElementById('closeUserBtn').addEventListener('click', close);
      document.getElementById('doneCredsBtn').addEventListener('click', close);
      document.getElementById('copyCredsBtn').addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(shareText);
          toast('Credentials copied to clipboard');
        } catch {
          toast('Copy failed — please copy manually', true);
        }
      });
      return;
    }

    const editing = state.editingUserId ? state.users.find((u) => u.id === state.editingUserId) : null;

    host.innerHTML = `
      <div class="overlay center" id="userOverlay">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="panel-header">
            <h3 style="margin:0;font-size:15px;font-weight:700;">${editing ? 'Edit Member &amp; Reset Password' : 'Add Team Member'}</h3>
            <button class="btn btn-sm" id="closeUserBtn">Cancel</button>
          </div>
          <form id="createUserForm">
            <div class="panel-body">
              <div class="field"><label>Full Name</label><input class="input" id="uName" value="${editing ? esc(editing.name) : ''}" required /></div>
              <div class="field"><label>Work Email (Login ID)</label><input class="input" type="email" id="uEmail" value="${editing ? esc(editing.email) : ''}" required /></div>
              <div class="field">
                <label>${editing ? 'New Password (leave blank to keep current)' : 'Password'}</label>
                <div style="display:flex;gap:8px;">
                  <input class="input" type="text" id="uPassword" placeholder="${editing ? 'Enter new password to reset' : 'Assign initial password'}" ${editing ? '' : 'required'} />
                  <button type="button" class="btn btn-sm" id="genPwBtn">Generate</button>
                </div>
              </div>
              <div class="field"><label>Team</label><input class="input" id="uTeam" value="${editing ? esc(editing.team) : 'Pharmacy Operations'}" required /></div>
              <div class="field">
                <label>Role</label>
                <select class="select" id="uRole">
                  <option value="employee" ${editing && editing.role === 'employee' ? 'selected' : ''}>Employee</option>
                  <option value="admin" ${editing && editing.role === 'admin' ? 'selected' : ''}>Admin / Manager</option>
                  ${state.user.role === 'super_admin' ? `<option value="super_admin" ${editing && editing.role === 'super_admin' ? 'selected' : ''}>Super Admin</option>` : ''}
                </select>
              </div>
            </div>
            <div class="panel-footer">
              <button type="submit" class="btn btn-primary btn-sm">${editing ? 'Save Changes' : 'Create Account'}</button>
            </div>
          </form>
        </div>
      </div>
    `;
    const close = () => { state.showUserModal = false; state.editingUserId = null; host.innerHTML = ''; };
    document.getElementById('userOverlay').addEventListener('click', close);
    document.getElementById('closeUserBtn').addEventListener('click', close);
    document.getElementById('genPwBtn').addEventListener('click', () => {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#';
      let pw = 'Aero';
      for (let i = 0; i < 6; i++) pw += chars[Math.floor(Math.random() * chars.length)];
      document.getElementById('uPassword').value = pw;
    });

    document.getElementById('createUserForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('uName').value.trim();
      const email = document.getElementById('uEmail').value.trim();
      const password = document.getElementById('uPassword').value.trim();
      const team = document.getElementById('uTeam').value.trim();
      const role = document.getElementById('uRole').value;
      try {
        if (editing) {
          await api(`/api/admin/users/${editing.id}/update`, {
            method: 'POST',
            body: JSON.stringify({ name, email, team, role, password }),
          }, 'admin');
          state.showUserModal = false;
          state.editingUserId = null;
          await loadAllData();
          renderApp();
          toast('Member updated');
        } else {
          await api('/api/admin/users', {
            method: 'POST',
            body: JSON.stringify({ name, email, team, role, password }),
          }, 'admin');
          state.createdCreds = { name, email, password, role };
          await loadAllData();
          renderApp();
          toast('Member created');
        }
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  function renderMyPasswordModal() {
    const host = document.getElementById('modalHost');
    if (!host || !state.showMyPasswordModal) return;
    host.innerHTML = `
      <div class="overlay center" id="myPwOverlay">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="panel-header">
            <h3 style="margin:0;font-size:15px;font-weight:700;">Set / Change My Admin Password</h3>
            <button class="btn btn-sm" id="closeMyPwBtn">Cancel</button>
          </div>
          <form id="myPwForm">
            <div class="panel-body">
              <div class="field">
                <label>Current Password</label>
                <input class="input" type="password" id="curPwInput" required />
              </div>
              <div class="field">
                <label>New Password</label>
                <input class="input" type="password" id="newPwInput" minlength="4" placeholder="Enter new password" required />
              </div>
              <div class="field">
                <label>Confirm New Password</label>
                <input class="input" type="password" id="confPwInput" minlength="4" placeholder="Re-enter new password" required />
              </div>
            </div>
            <div class="panel-footer">
              <button type="submit" class="btn btn-primary btn-sm">Update Password</button>
            </div>
          </form>
        </div>
      </div>
    `;
    const close = () => { state.showMyPasswordModal = false; host.innerHTML = ''; };
    document.getElementById('myPwOverlay').addEventListener('click', close);
    document.getElementById('closeMyPwBtn').addEventListener('click', close);
    document.getElementById('myPwForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const current_password = document.getElementById('curPwInput').value;
      const new_password = document.getElementById('newPwInput').value.trim();
      const confirm_pw = document.getElementById('confPwInput').value.trim();
      if (new_password !== confirm_pw) {
        toast('New passwords do not match', true);
        return;
      }
      try {
        await api('/api/admin/me/password', {
          method: 'POST',
          body: JSON.stringify({ current_password, new_password }),
        }, 'admin');
        state.showMyPasswordModal = false;
        host.innerHTML = '';
        await loadAllData();
        renderApp();
        toast('Admin password updated');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  function renderCounterModal() {
    const host = document.getElementById('modalHost');
    if (!host || !state.counterExtId) return;
    const ext = state.extensions.find((x) => x.id === state.counterExtId);
    if (!ext) return;
    const defaultVal = new Date(ext.new_deadline).toISOString().slice(0, 16);
    host.innerHTML = `
      <div class="overlay center" id="counterOverlay">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="panel-header">
            <h3 style="margin:0;font-size:15px;font-weight:700;">Counter-Propose Deadline</h3>
            <button class="btn btn-sm" id="closeCounterBtn">Cancel</button>
          </div>
          <form id="counterForm">
            <div class="panel-body">
              <div class="field">
                <label>Counter-Proposed Deadline</label>
                <input class="input" type="datetime-local" id="cDate" value="${defaultVal}" required />
              </div>
              <div class="field">
                <label>Decision Note</label>
                <textarea class="textarea" id="cNote" placeholder="e.g. Approved for 12h instead of 24h"></textarea>
              </div>
            </div>
            <div class="panel-footer">
              <button type="submit" class="btn btn-primary btn-sm">Send Counter-Proposal</button>
            </div>
          </form>
        </div>
      </div>
    `;
    const close = () => { state.counterExtId = null; host.innerHTML = ''; };
    document.getElementById('counterOverlay').addEventListener('click', close);
    document.getElementById('closeCounterBtn').addEventListener('click', close);
    document.getElementById('counterForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      await api(`/api/admin/extensions/${ext.id}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision: 'Counter-Proposed',
          counter_deadline: new Date(document.getElementById('cDate').value).toISOString(),
          decision_note: document.getElementById('cNote').value.trim(),
        }),
      }, 'admin');
      state.counterExtId = null;
      await loadAllData();
      renderApp();
      toast('Counter-proposal sent');
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
      const s = document.getElementById('searchInput');
      if (s) { e.preventDefault(); s.focus(); }
    }
  });

  bootstrap();
})();
