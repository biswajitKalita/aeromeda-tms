import csv
import hashlib
import io
import json
import mimetypes
import os
import queue
import secrets
import sqlite3
import threading
import urllib.parse
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DIR = os.path.join(BASE_DIR, "public")
DB_PATH = os.path.join(BASE_DIR, "aeromeda_tms.db")

# In-memory session store: token -> {user_id, role, portal, expires_at}
SESSIONS = {}
# Pending 2FA challenges: challenge_id -> {user_id, code, expires_at}
PENDING_2FA = {}
# Live SSE subscribers: user_id -> list[queue.Queue]
SSE_SUBSCRIBERS = {}
SSE_LOCK = threading.Lock()


def push_sse_event(user_id: int, payload: dict):
    with SSE_LOCK:
        queues = list(SSE_SUBSCRIBERS.get(user_id, []))
    for q in queues:
        try:
            q.put_nowait(payload)
        except Exception:
            pass


def emit_notification(conn, user_id: int, ntype: str, title: str, message: str, task_id=None, channel: str = "in_app,push"):
    now_iso = iso_now()
    cur = conn.cursor()
    cur.execute(
        """INSERT INTO notifications (user_id, type, title, message, task_id, channel, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (user_id, ntype, title, message, task_id, channel, now_iso),
    )
    nid = cur.lastrowid
    push_sse_event(
        user_id,
        {
            "id": nid,
            "user_id": user_id,
            "type": ntype,
            "title": title,
            "message": message,
            "task_id": task_id,
            "channel": channel,
            "read_at": None,
            "created_at": now_iso,
        },
    )
    return nid

VALID_STATUSES = {
    "Assigned",
    "In Progress",
    "Blocked",
    "Extension Requested",
    "Completed",
    "Verified",
    "Overdue",
}
VALID_PRIORITIES = {"Low", "Medium", "High", "Critical"}
VALID_ROLES = {"employee", "admin", "super_admin"}
REASON_CATEGORIES = [
    "Scope Expanded",
    "Blocked by Dependency",
    "Urgent Clinical / Ops Priority",
    "Resource Constraint",
    "Technical Issue",
]


def utc_now():
    return datetime.now(timezone.utc)


def iso_now():
    return utc_now().strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(dt_str):
    if not dt_str:
        return None
    s = dt_str.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def hash_password(password: str) -> str:
    salt = "aeromeda_tms_v1_"
    return hashlib.sha256((salt + password).encode("utf-8")).hexdigest()


def get_db():
    conn = sqlite3.connect(DB_PATH, timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    return conn


def init_db():
    conn = get_db()
    cur = conn.cursor()

    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'employee',
            team TEXT NOT NULL DEFAULT 'Operations',
            timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
            status TEXT NOT NULL DEFAULT 'active',
            quiet_start TEXT NOT NULL DEFAULT '21:00',
            quiet_end TEXT NOT NULL DEFAULT '08:00',
            email_enabled INTEGER NOT NULL DEFAULT 1,
            push_enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            project TEXT NOT NULL DEFAULT 'General',
            priority TEXT NOT NULL DEFAULT 'Medium',
            status TEXT NOT NULL DEFAULT 'Assigned',
            progress INTEGER NOT NULL DEFAULT 0,
            start_at TEXT NOT NULL,
            deadline_at TEXT NOT NULL,
            completed_at TEXT,
            created_by INTEGER NOT NULL,
            recurrence TEXT NOT NULL DEFAULT 'none',
            created_at TEXT NOT NULL,
            FOREIGN KEY (created_by) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS task_assignees (
            task_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            PRIMARY KEY (task_id, user_id),
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS subtasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            completed INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS progress_updates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            percent INTEGER NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            timestamp TEXT NOT NULL,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS extension_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            requested_by INTEGER NOT NULL,
            old_deadline TEXT NOT NULL,
            new_deadline TEXT NOT NULL,
            reason_category TEXT NOT NULL,
            reason TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'Pending',
            decided_by INTEGER,
            decision_note TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            decided_at TEXT,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (requested_by) REFERENCES users(id),
            FOREIGN KEY (decided_by) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS comments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            body TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            type TEXT NOT NULL,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            task_id INTEGER,
            channel TEXT NOT NULL DEFAULT 'in_app',
            read_at TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            actor_id INTEGER NOT NULL,
            actor_name TEXT NOT NULL,
            action TEXT NOT NULL,
            entity TEXT NOT NULL,
            entity_id INTEGER,
            before_json TEXT,
            after_json TEXT,
            timestamp TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_tasks_deadline ON tasks(deadline_at);
        CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
        CREATE INDEX IF NOT EXISTS idx_assignees_user ON task_assignees(user_id);
        CREATE INDEX IF NOT EXISTS idx_progress_task_ts ON progress_updates(task_id, timestamp);
        CREATE INDEX IF NOT EXISTS idx_comments_task ON comments(task_id);
        CREATE INDEX IF NOT EXISTS idx_ext_task ON extension_requests(task_id);
        CREATE INDEX IF NOT EXISTS idx_notif_user_ts ON notifications(user_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(timestamp);
        """
    )

    # Seed realistic Aeromeda data if empty
    user_count = cur.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if user_count == 0:
        now = utc_now()
        pw = hash_password("Aeromeda@123")
        users = [
            ("Biswajit Sahoo", "biswajit@aeromeda.com", pw, "super_admin", "Executive & Ops", "Asia/Kolkata", "active"),
            ("Ananya Roy", "ananya.admin@aeromeda.com", pw, "admin", "Pharmacy Operations", "Asia/Kolkata", "active"),
            ("Rohan Verma", "rohan@aeromeda.com", pw, "employee", "Engineering", "Asia/Kolkata", "active"),
            ("Priya Nair", "priya@aeromeda.com", pw, "employee", "Pharmacy Operations", "Asia/Kolkata", "active"),
            ("Karthik Iyer", "karthik@aeromeda.com", pw, "employee", "Logistics & Cold Chain", "Asia/Kolkata", "active"),
            ("Sneha Patel", "sneha@aeromeda.com", pw, "employee", "Customer Care", "Asia/Kolkata", "active"),
        ]
        for u in users:
            cur.execute(
                """INSERT INTO users (name, email, password_hash, role, team, timezone, status, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (*u, iso_now()),
            )

        def dt_offset(hours=0, days=0):
            return (now + timedelta(days=days, hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")

        tasks_seed = [
            (
                "Cold-Chain Warehouse Temperature Audit",
                "Verify IoT sensor calibration logs across Hubs B2 and C1 and upload signed compliance sheet.",
                "Cold Chain SLA",
                "Critical",
                "In Progress",
                65,
                dt_offset(hours=-12),
                dt_offset(hours=3, days=0),
                None,
                2,
                "daily",
                [5],
                [("Check Hub B2 telemetry", 1), ("Check Hub C1 telemetry", 1), ("Upload signed PDF log", 0)],
            ),
            (
                "Prescription Verification Queue SLA Patch",
                "Resolve race condition in pharmacist verification queue when two reviewers open the same Rx.",
                "Core Platform",
                "High",
                "In Progress",
                45,
                dt_offset(hours=-20),
                dt_offset(hours=6),
                None,
                1,
                "none",
                [3],
                [("Reproduce lock contention", 1), ("Add optimistic row lock", 1), ("Run integration tests", 0)],
            ),
            (
                "Vendor Batch Expiry Reconciliation",
                "Cross-check Q4 distributor batch expiry dates against ERP inventory records.",
                "Pharmacy Operations",
                "High",
                "Extension Requested",
                30,
                dt_offset(days=-2),
                dt_offset(hours=18),
                None,
                2,
                "weekly",
                [4],
                [("Export ERP batch report", 1), ("Flag <90 day SKUs", 0), ("Send supplier credit note list", 0)],
            ),
            (
                "Patient Support Escalation Playbook Update",
                "Update refund and re-dispatch SOP for delayed express medicine deliveries.",
                "Customer Experience",
                "Medium",
                "Assigned",
                0,
                dt_offset(hours=-2),
                dt_offset(days=1, hours=4),
                None,
                2,
                "none",
                [6],
                [("Draft new SLA tiers", 0), ("Review with Ops Lead", 0)],
            ),
            (
                "Payment Gateway Webhook Retry Hardening",
                "Ensure failed UPI settlement webhooks retry with exponential backoff and dead-letter alerting.",
                "Core Platform",
                "Critical",
                "Overdue",
                20,
                dt_offset(days=-3),
                dt_offset(hours=-5),
                None,
                1,
                "none",
                [3],
                [("Inspect dead-letter logs", 1), ("Implement backoff worker", 0), ("Deploy to staging", 0)],
            ),
            (
                "Weekly Controlled-Substance Register",
                "Compile Schedule H1 dispense register for regulatory sign-off.",
                "Compliance",
                "High",
                "Completed",
                100,
                dt_offset(days=-2),
                dt_offset(hours=-2),
                dt_offset(hours=-4),
                2,
                "weekly",
                [4],
                [("Pull dispense CSV", 1), ("Verify pharmacist signatures", 1)],
            ),
            (
                "Rider App GPS Ping Interval Optimization",
                "Reduce battery drain on delivery partner Android devices without losing 30s tracking accuracy.",
                "Logistics & Cold Chain",
                "Medium",
                "Blocked",
                40,
                dt_offset(days=-1),
                dt_offset(days=2),
                None,
                1,
                "none",
                [5, 3],
                [("Profile background location service", 1), ("Await Android SDK 35 test device", 0)],
            ),
            (
                "Morning Dispatch Readiness Checklist",
                "Confirm all 14 micro-fulfillment riders have insulated bags and barcode scanners.",
                "Cold Chain SLA",
                "Low",
                "Verified",
                100,
                dt_offset(days=-1, hours=-6),
                dt_offset(days=-1),
                dt_offset(days=-1, hours=-1),
                2,
                "daily",
                [5],
                [("Inspect insulated bags", 1), ("Verify scanner sync", 1)],
            ),
        ]

        for t in tasks_seed:
            (
                title,
                desc,
                project,
                priority,
                status,
                progress,
                start_at,
                deadline_at,
                completed_at,
                created_by,
                recurrence,
                assignees,
                subtasks,
            ) = t
            cur.execute(
                """INSERT INTO tasks
                   (title, description, project, priority, status, progress, start_at, deadline_at, completed_at, created_by, recurrence, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (title, desc, project, priority, status, progress, start_at, deadline_at, completed_at, created_by, recurrence, start_at),
            )
            tid = cur.lastrowid
            for uid in assignees:
                cur.execute("INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)", (tid, uid))
                cur.execute(
                    """INSERT INTO notifications (user_id, type, title, message, task_id, channel, created_at)
                       VALUES (?, 'task_assigned', 'New task assigned', ?, ?, 'in_app', ?)""",
                    (uid, f"Assigned: {title}", tid, start_at),
                )
            for st_title, st_done in subtasks:
                cur.execute("INSERT INTO subtasks (task_id, title, completed) VALUES (?, ?, ?)", (tid, st_title, st_done))
            if progress > 0:
                cur.execute(
                    """INSERT INTO progress_updates (task_id, user_id, percent, note, timestamp)
                       VALUES (?, ?, ?, ?, ?)""",
                    (tid, assignees[0], progress, "Initial progress logged", dt_offset(hours=-2)),
                )

        # Seed an active Extension Request on task 3 (Vendor Batch Expiry Reconciliation)
        t3 = cur.execute("SELECT id, deadline_at FROM tasks WHERE id = 3").fetchone()
        if t3:
            old_dl = t3["deadline_at"]
            new_dl = (parse_iso(old_dl) + timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
            cur.execute(
                """INSERT INTO extension_requests
                   (task_id, requested_by, old_deadline, new_deadline, reason_category, reason, status, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?)""",
                (
                    t3["id"],
                    4,
                    old_dl,
                    new_dl,
                    "Blocked by Dependency",
                    "Distributor MedLife has not uploaded updated batch COA sheets for 18 SKUs yet.",
                    dt_offset(hours=-1),
                ),
            )

        # Seed comments and audit logs
        cur.execute(
            """INSERT INTO comments (task_id, user_id, body, created_at)
               VALUES (1, 5, 'Hub B2 calibrated at +2.4C. Moving to C1 now.', ?)""",
            (dt_offset(hours=-1),),
        )
        cur.execute(
            """INSERT INTO notifications (user_id, type, title, message, task_id, channel, created_at)
               VALUES (3, 'overdue', 'Task Overdue', 'Payment Gateway Webhook Retry Hardening passed its deadline.', 5, 'in_app,push', ?)""",
            (dt_offset(hours=-4),),
        )
        cur.execute(
            """INSERT INTO notifications (user_id, type, title, message, task_id, channel, created_at)
               VALUES (2, 'extension_requested', 'Extension Appeal', 'Priya Nair requested +24h on Vendor Batch Expiry Reconciliation.', 3, 'in_app,email', ?)""",
            (dt_offset(hours=-1),),
        )
        cur.execute(
            """INSERT INTO audit_logs (actor_id, actor_name, action, entity, entity_id, before_json, after_json, timestamp)
               VALUES (1, 'Biswajit Sahoo', 'CREATE_TASK', 'Task', 2, NULL, '{"priority":"High","title":"Prescription Verification Queue SLA Patch"}', ?)""",
            (dt_offset(hours=-20),),
        )
        cur.execute(
            """INSERT INTO audit_logs (actor_id, actor_name, action, entity, entity_id, before_json, after_json, timestamp)
               VALUES (2, 'Ananya Roy', 'VERIFY_TASK', 'Task', 8, '{"status":"Completed"}', '{"status":"Verified"}', ?)""",
            (dt_offset(hours=-18),),
        )

    conn.commit()
    conn.close()


def sync_overdue_and_reminders(conn):
    """Enforce automatic Overdue status and generate relative deadline reminders."""
    now = utc_now()
    now_iso = iso_now()
    rows = conn.execute(
        "SELECT id, title, status, progress, start_at, deadline_at FROM tasks WHERE status NOT IN ('Completed', 'Verified', 'Overdue')"
    ).fetchall()

    for t in rows:
        dl = parse_iso(t["deadline_at"])
        st = parse_iso(t["start_at"])
        if not dl:
            continue

        assignees = [
            r["user_id"]
            for r in conn.execute("SELECT user_id FROM task_assignees WHERE task_id = ?", (t["id"],)).fetchall()
        ]

        # 1. Automatic Overdue (cannot be hidden)
        if now > dl:
            conn.execute("UPDATE tasks SET status = 'Overdue' WHERE id = ?", (t["id"],))
            conn.execute(
                """INSERT INTO audit_logs (actor_id, actor_name, action, entity, entity_id, before_json, after_json, timestamp)
                   VALUES (0, 'System Scheduler', 'AUTO_OVERDUE', 'Task', ?, ?, '{"status":"Overdue"}', ?)""",
                (t["id"], json.dumps({"status": t["status"]}), now_iso),
            )
            for uid in assignees:
                exists = conn.execute(
                    "SELECT 1 FROM notifications WHERE user_id = ? AND task_id = ? AND type = 'overdue'",
                    (uid, t["id"]),
                ).fetchone()
                if not exists:
                    conn.execute(
                        """INSERT INTO notifications (user_id, type, title, message, task_id, channel, created_at)
                           VALUES (?, 'overdue', 'Task Overdue', ?, ?, 'in_app,push,email', ?)""",
                        (uid, f"Deadline passed for: {t['title']}", t["id"], now_iso),
                    )
            continue

        # 2. 50% time elapsed with <25% progress -> At-risk nudge
        if st and dl > st:
            total = (dl - st).total_seconds()
            elapsed = (now - st).total_seconds()
            if elapsed >= total * 0.5 and t["progress"] < 25:
                for uid in assignees:
                    exists = conn.execute(
                        "SELECT 1 FROM notifications WHERE user_id = ? AND task_id = ? AND type = 'at_risk'",
                        (uid, t["id"]),
                    ).fetchone()
                    if not exists:
                        conn.execute(
                            """INSERT INTO notifications (user_id, type, title, message, task_id, channel, created_at)
                               VALUES (?, 'at_risk', 'At-Risk Nudge', ?, ?, 'in_app', ?)""",
                            (uid, f"50% of time elapsed with {t['progress']}% progress on: {t['title']}", t["id"], now_iso),
                        )

        # 3. 24h / 4h / 1h reminders
        hours_left = (dl - now).total_seconds() / 3600.0
        reminder_type = None
        channel = "in_app"
        label = ""
        if 0 < hours_left <= 1:
            reminder_type, channel, label = "rem_1h", "push", "1 hour left"
        elif 1 < hours_left <= 4:
            reminder_type, channel, label = "rem_4h", "in_app,push", "Under 4 hours left"
        elif 4 < hours_left <= 24:
            reminder_type, channel, label = "rem_24h", "in_app,email", "Under 24 hours left"

        if reminder_type:
            for uid in assignees:
                exists = conn.execute(
                    "SELECT 1 FROM notifications WHERE user_id = ? AND task_id = ? AND type = ?",
                    (uid, t["id"], reminder_type),
                ).fetchone()
                if not exists:
                    conn.execute(
                        """INSERT INTO notifications (user_id, type, title, message, task_id, channel, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?)""",
                        (uid, reminder_type, f"Deadline Reminder ({label})", f"{t['title']} is due soon.", t["id"], channel, now_iso),
                    )

    conn.commit()


def is_at_risk(task_row) -> bool:
    if task_row["status"] in ("Completed", "Verified", "Overdue"):
        return False
    now = utc_now()
    st = parse_iso(task_row["start_at"])
    dl = parse_iso(task_row["deadline_at"])
    if not st or not dl or dl <= st:
        return False
    total = (dl - st).total_seconds()
    elapsed = (now - st).total_seconds()
    hours_left = (dl - now).total_seconds() / 3600.0
    return (elapsed >= total * 0.5 and task_row["progress"] < 25) or (0 < hours_left <= 4 and task_row["progress"] < 80)


def serialize_task(conn, row):
    tid = row["id"]
    assignees = [
        dict(r)
        for r in conn.execute(
            """SELECT u.id, u.name, u.email, u.team
               FROM task_assignees ta JOIN users u ON ta.user_id = u.id
               WHERE ta.task_id = ?""",
            (tid,),
        ).fetchall()
    ]
    subtasks = [
        {"id": r["id"], "title": r["title"], "completed": bool(r["completed"])}
        for r in conn.execute("SELECT id, title, completed FROM subtasks WHERE task_id = ? ORDER BY id", (tid,)).fetchall()
    ]
    updates = [
        dict(r)
        for r in conn.execute(
            """SELECT p.id, p.percent, p.note, p.timestamp, u.name AS user_name
               FROM progress_updates p JOIN users u ON p.user_id = u.id
               WHERE p.task_id = ? ORDER BY p.timestamp DESC""",
            (tid,),
        ).fetchall()
    ]
    comments = [
        dict(r)
        for r in conn.execute(
            """SELECT c.id, c.body, c.created_at, u.name AS user_name, u.role AS user_role
               FROM comments c JOIN users u ON c.user_id = u.id
               WHERE c.task_id = ? ORDER BY c.created_at ASC""",
            (tid,),
        ).fetchall()
    ]
    extensions = [
        dict(r)
        for r in conn.execute(
            """SELECT e.*, u.name AS requester_name, d.name AS decider_name
               FROM extension_requests e
               JOIN users u ON e.requested_by = u.id
               LEFT JOIN users d ON e.decided_by = d.id
               WHERE e.task_id = ? ORDER BY e.created_at DESC""",
            (tid,),
        ).fetchall()
    ]
    creator = conn.execute("SELECT name FROM users WHERE id = ?", (row["created_by"],)).fetchone()
    return {
        "id": tid,
        "title": row["title"],
        "description": row["description"],
        "project": row["project"],
        "priority": row["priority"],
        "status": row["status"],
        "progress": row["progress"],
        "start_at": row["start_at"],
        "deadline_at": row["deadline_at"],
        "completed_at": row["completed_at"],
        "created_by": row["created_by"],
        "created_by_name": creator["name"] if creator else "Admin",
        "recurrence": row["recurrence"],
        "created_at": row["created_at"],
        "at_risk": is_at_risk(row),
        "assignees": assignees,
        "subtasks": subtasks,
        "progress_updates": updates,
        "comments": comments,
        "extensions": extensions,
    }


def log_audit(conn, actor, action, entity, entity_id, before_obj, after_obj):
    conn.execute(
        """INSERT INTO audit_logs (actor_id, actor_name, action, entity, entity_id, before_json, after_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            actor["id"],
            actor["name"],
            action,
            entity,
            entity_id,
            json.dumps(before_obj) if before_obj is not None else None,
            json.dumps(after_obj) if after_obj is not None else None,
            iso_now(),
        ),
    )


def build_history_timeline(conn, user_id=None, limit=300):
    events = []
    params = (user_id,) if user_id else ()

    # 1. Task assignments
    q_assign = """
        SELECT t.id AS task_id, t.title, t.project, t.priority, t.status, t.created_at AS ts, u.name AS user_name, u.id AS uid
        FROM tasks t
        JOIN task_assignees ta ON t.id = ta.task_id
        JOIN users u ON ta.user_id = u.id
    """ + (" WHERE u.id = ?" if user_id else "")
    for r in conn.execute(q_assign, params).fetchall():
        events.append({
            "event_type": "assigned",
            "task_id": r["task_id"],
            "task_title": r["title"],
            "project": r["project"],
            "user_id": r["uid"],
            "user_name": r["user_name"],
            "detail": f"Assigned ({r['priority']} priority · Current status: {r['status']})",
            "timestamp": r["ts"],
        })

    # 2. Progress updates
    q_prog = """
        SELECT p.task_id, p.percent, p.note, p.timestamp AS ts, t.title, t.project, u.name AS user_name, u.id AS uid
        FROM progress_updates p
        JOIN tasks t ON p.task_id = t.id
        JOIN users u ON p.user_id = u.id
    """ + (" WHERE u.id = ?" if user_id else "")
    for r in conn.execute(q_prog, params).fetchall():
        events.append({
            "event_type": "progress",
            "task_id": r["task_id"],
            "task_title": r["title"],
            "project": r["project"],
            "user_id": r["uid"],
            "user_name": r["user_name"],
            "detail": f"Progress {r['percent']}% — {r['note']}",
            "timestamp": r["ts"],
        })

    # 3. Comments
    q_comm = """
        SELECT c.task_id, c.body, c.created_at AS ts, t.title, t.project, u.name AS user_name, u.id AS uid
        FROM comments c
        JOIN tasks t ON c.task_id = t.id
        JOIN users u ON c.user_id = u.id
    """ + (" WHERE u.id = ?" if user_id else "")
    for r in conn.execute(q_comm, params).fetchall():
        events.append({
            "event_type": "comment",
            "task_id": r["task_id"],
            "task_title": r["title"],
            "project": r["project"],
            "user_id": r["uid"],
            "user_name": r["user_name"],
            "detail": f"Comment: {r['body']}",
            "timestamp": r["ts"],
        })

    # 4. Extension appeals
    q_ext = """
        SELECT e.task_id, e.reason_category, e.reason, e.status, e.created_at AS ts, t.title, t.project, u.name AS user_name, u.id AS uid
        FROM extension_requests e
        JOIN tasks t ON e.task_id = t.id
        JOIN users u ON e.requested_by = u.id
    """ + (" WHERE u.id = ?" if user_id else "")
    for r in conn.execute(q_ext, params).fetchall():
        events.append({
            "event_type": "extension",
            "task_id": r["task_id"],
            "task_title": r["title"],
            "project": r["project"],
            "user_id": r["uid"],
            "user_name": r["user_name"],
            "detail": f"Extension [{r['status']}] · {r['reason_category']}: {r['reason']}",
            "timestamp": r["ts"],
        })

    # 5. Completions
    q_comp = """
        SELECT t.id AS task_id, t.title, t.project, t.status, t.completed_at AS ts, u.name AS user_name, u.id AS uid
        FROM tasks t
        JOIN task_assignees ta ON t.id = ta.task_id
        JOIN users u ON ta.user_id = u.id
        WHERE t.completed_at IS NOT NULL
    """ + (" AND u.id = ?" if user_id else "")
    for r in conn.execute(q_comp, params).fetchall():
        events.append({
            "event_type": "completed",
            "task_id": r["task_id"],
            "task_title": r["title"],
            "project": r["project"],
            "user_id": r["uid"],
            "user_name": r["user_name"],
            "detail": f"Task marked {r['status']}",
            "timestamp": r["ts"],
        })

    events.sort(key=lambda x: x["timestamp"] or "", reverse=True)
    return events[:limit]


class TMSHandler(BaseHTTPRequestHandler):
    server_version = "AeromedaTMS/1.0"

    def log_message(self, format, *args):
        pass

    def _send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _get_auth_user(self, conn):
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return None
        token = auth[7:].strip()
        sess = SESSIONS.get(token)
        if not sess:
            return None
        if utc_now() > sess["expires_at"]:
            SESSIONS.pop(token, None)
            return None
        row = conn.execute(
            "SELECT id, name, email, role, team, timezone, status, quiet_start, quiet_end, email_enabled, push_enabled FROM users WHERE id = ?",
            (sess["user_id"],),
        ).fetchone()
        if not row or row["status"] != "active":
            return None
        return dict(row), sess

    def _serve_static(self, path):
        clean_path = path.split("?")[0]
        if clean_path == "/" or clean_path == "":
            clean_path = "/index.html"
        elif clean_path in ("/app", "/app/"):
            clean_path = "/app/index.html"
        elif clean_path in ("/admin", "/admin/"):
            clean_path = "/admin/index.html"

        rel = clean_path.lstrip("/")
        full_path = os.path.normpath(os.path.join(PUBLIC_DIR, rel))
        if not full_path.startswith(PUBLIC_DIR) or not os.path.isfile(full_path):
            self.send_error(404, "Not Found")
            return

        mime, _ = mimetypes.guess_type(full_path)
        if not mime:
            mime = "application/octet-stream"
        with open(full_path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if not path.startswith("/api/"):
            self._serve_static(path)
            return

        conn = get_db()
        try:
            sync_overdue_and_reminders(conn)

            if path == "/api/health":
                self._send_json(200, {"status": "ok", "time": iso_now()})
                return

            if path == "/api/notifications/stream":
                tok = (query.get("token") or [""])[0].strip()
                sess = SESSIONS.get(tok)
                if not sess or utc_now() > sess["expires_at"]:
                    self._send_json(401, {"error": "Unauthorized"})
                    return
                uid = sess["user_id"]
                conn.close()
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "keep-alive")
                self.end_headers()

                q = queue.Queue()
                with SSE_LOCK:
                    SSE_SUBSCRIBERS.setdefault(uid, []).append(q)
                try:
                    self.wfile.write(b": connected\n\n")
                    self.wfile.flush()
                    while True:
                        try:
                            item = q.get(timeout=15)
                            msg = f"event: notification\ndata: {json.dumps(item)}\n\n".encode("utf-8")
                            self.wfile.write(msg)
                            self.wfile.flush()
                        except queue.Empty:
                            self.wfile.write(b": keepalive\n\n")
                            self.wfile.flush()
                except Exception:
                    pass
                finally:
                    with SSE_LOCK:
                        subs = SSE_SUBSCRIBERS.get(uid, [])
                        if q in subs:
                            subs.remove(q)
                return

            auth = self._get_auth_user(conn)
            if not auth:
                self._send_json(401, {"error": "Unauthorized"})
                return
            user, sess = auth

            # Shared: current user
            if path == "/api/me":
                self._send_json(200, {"user": user, "portal": sess["portal"]})
                return

            # Notifications
            if path == "/api/notifications":
                rows = conn.execute(
                    "SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 60",
                    (user["id"],),
                ).fetchall()
                self._send_json(200, {"notifications": [dict(r) for r in rows]})
                return

            # Employee Portal endpoints
            if path == "/api/employee/tasks":
                rows = conn.execute(
                    """SELECT t.* FROM tasks t
                       JOIN task_assignees ta ON t.id = ta.task_id
                       WHERE ta.user_id = ?
                       ORDER BY t.deadline_at ASC""",
                    (user["id"],),
                ).fetchall()
                self._send_json(200, {"tasks": [serialize_task(conn, r) for r in rows]})
                return

            if path == "/api/employee/history":
                events = build_history_timeline(conn, user_id=user["id"], limit=300)
                self._send_json(200, {"history": events})
                return

            if path == "/api/employee/performance":
                rows = conn.execute(
                    """SELECT t.* FROM tasks t
                       JOIN task_assignees ta ON t.id = ta.task_id
                       WHERE ta.user_id = ?""",
                    (user["id"],),
                ).fetchall()
                total = len(rows)
                completed = [r for r in rows if r["status"] in ("Completed", "Verified")]
                on_time = 0
                for r in completed:
                    if r["completed_at"] and parse_iso(r["completed_at"]) <= parse_iso(r["deadline_at"]):
                        on_time += 1
                overdue = sum(1 for r in rows if r["status"] == "Overdue")
                completion_rate = round((len(completed) / total) * 100) if total else 0
                on_time_rate = round((on_time / len(completed)) * 100) if completed else 100
                streak = max(0, on_time + (1 if overdue == 0 and completed else 0))
                self._send_json(
                    200,
                    {
                        "total_tasks": total,
                        "completed_tasks": len(completed),
                        "overdue_tasks": overdue,
                        "completion_rate": completion_rate,
                        "on_time_rate": on_time_rate,
                        "streak_days": streak,
                    },
                )
                return

            # Admin-only endpoints (Server-side RBAC enforced)
            if path.startswith("/api/admin/"):
                if user["role"] not in ("admin", "super_admin"):
                    self._send_json(403, {"error": "Forbidden: Admin privileges required"})
                    return

                if path == "/api/admin/dashboard":
                    all_tasks = conn.execute("SELECT * FROM tasks").fetchall()
                    now = utc_now()
                    today_str = now.strftime("%Y-%m-%d")
                    due_today = sum(
                        1
                        for t in all_tasks
                        if t["deadline_at"][:10] == today_str and t["status"] not in ("Completed", "Verified")
                    )
                    overdue = sum(1 for t in all_tasks if t["status"] == "Overdue")
                    completed = sum(1 for t in all_tasks if t["status"] in ("Completed", "Verified"))
                    at_risk_count = sum(1 for t in all_tasks if is_at_risk(t))
                    pending_ext = conn.execute(
                        "SELECT COUNT(*) FROM extension_requests WHERE status = 'Pending'"
                    ).fetchone()[0]

                    employees = conn.execute(
                        "SELECT id, name, team, role FROM users WHERE status = 'active' ORDER BY name"
                    ).fetchall()
                    heatmap = []
                    for emp in employees:
                        emp_tasks = conn.execute(
                            """SELECT t.* FROM tasks t JOIN task_assignees ta ON t.id = ta.task_id
                               WHERE ta.user_id = ?""",
                            (emp["id"],),
                        ).fetchall()
                        active = sum(1 for t in emp_tasks if t["status"] not in ("Completed", "Verified"))
                        emp_overdue = sum(1 for t in emp_tasks if t["status"] == "Overdue")
                        emp_risk = sum(1 for t in emp_tasks if is_at_risk(t))
                        emp_done = sum(1 for t in emp_tasks if t["status"] in ("Completed", "Verified"))
                        heatmap.append(
                            {
                                "id": emp["id"],
                                "name": emp["name"],
                                "team": emp["team"],
                                "role": emp["role"],
                                "active": active,
                                "overdue": emp_overdue,
                                "at_risk": emp_risk,
                                "completed": emp_done,
                            }
                        )

                    self._send_json(
                        200,
                        {
                            "counts": {
                                "due_today": due_today,
                                "at_risk": at_risk_count,
                                "overdue": overdue,
                                "completed": completed,
                                "pending_extensions": pending_ext,
                            },
                            "heatmap": heatmap,
                        },
                    )
                    return

                if path == "/api/admin/tasks":
                    rows = conn.execute("SELECT * FROM tasks ORDER BY deadline_at ASC").fetchall()
                    self._send_json(200, {"tasks": [serialize_task(conn, r) for r in rows]})
                    return

                if path == "/api/admin/extensions":
                    rows = conn.execute(
                        """SELECT e.*, t.title AS task_title, t.project AS task_project, t.progress AS task_progress,
                                  u.name AS requester_name, u.team AS requester_team, d.name AS decider_name
                           FROM extension_requests e
                           JOIN tasks t ON e.task_id = t.id
                           JOIN users u ON e.requested_by = u.id
                           LEFT JOIN users d ON e.decided_by = d.id
                           ORDER BY CASE WHEN e.status = 'Pending' THEN 0 ELSE 1 END, e.created_at DESC"""
                    ).fetchall()
                    self._send_json(200, {"extensions": [dict(r) for r in rows]})
                    return

                if path == "/api/admin/users":
                    rows = conn.execute(
                        "SELECT id, name, email, role, team, timezone, status, created_at FROM users ORDER BY id ASC"
                    ).fetchall()
                    self._send_json(200, {"users": [dict(r) for r in rows]})
                    return

                if path == "/api/admin/history":
                    uid_param = (query.get("user_id") or [""])[0].strip()
                    uid_filter = int(uid_param) if uid_param.isdigit() else None
                    events = build_history_timeline(conn, user_id=uid_filter, limit=500)
                    self._send_json(200, {"history": events})
                    return

                if path == "/api/admin/backup":
                    import tempfile
                    fd, tmp_path = tempfile.mkstemp(suffix=".db")
                    os.close(fd)
                    try:
                        bconn = sqlite3.connect(tmp_path)
                        conn.backup(bconn)
                        bconn.close()
                        with open(tmp_path, "rb") as f:
                            db_bytes = f.read()
                    finally:
                        if os.path.exists(tmp_path):
                            os.remove(tmp_path)
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("Content-Disposition", 'attachment; filename="aeromeda_tms_backup.db"')
                    self.send_header("Content-Length", str(len(db_bytes)))
                    self.end_headers()
                    self.wfile.write(db_bytes)
                    return

                if path == "/api/admin/audit-logs":
                    rows = conn.execute("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 120").fetchall()
                    self._send_json(200, {"logs": [dict(r) for r in rows]})
                    return

                if path == "/api/admin/reports":
                    all_tasks = conn.execute("SELECT * FROM tasks").fetchall()
                    completed = [t for t in all_tasks if t["status"] in ("Completed", "Verified")]
                    on_time = 0
                    delays_hours = []
                    for t in completed:
                        dl = parse_iso(t["deadline_at"])
                        ca = parse_iso(t["completed_at"]) if t["completed_at"] else dl
                        if ca <= dl:
                            on_time += 1
                        else:
                            delays_hours.append((ca - dl).total_seconds() / 3600.0)
                    for t in all_tasks:
                        if t["status"] == "Overdue":
                            dl = parse_iso(t["deadline_at"])
                            delays_hours.append(max(0.0, (utc_now() - dl).total_seconds() / 3600.0))

                    on_time_rate = round((on_time / len(completed)) * 100, 1) if completed else 100.0
                    avg_delay = round(sum(delays_hours) / len(delays_hours), 1) if delays_hours else 0.0
                    ext_total = conn.execute("SELECT COUNT(*) FROM extension_requests").fetchone()[0]
                    ext_approved = conn.execute(
                        "SELECT COUNT(*) FROM extension_requests WHERE status IN ('Approved', 'Counter-Proposed')"
                    ).fetchone()[0]

                    employees = conn.execute(
                        "SELECT id, name, team FROM users WHERE role = 'employee' AND status = 'active' ORDER BY name"
                    ).fetchall()
                    by_employee = []
                    for emp in employees:
                        et = conn.execute(
                            "SELECT t.* FROM tasks t JOIN task_assignees ta ON t.id = ta.task_id WHERE ta.user_id = ?",
                            (emp["id"],),
                        ).fetchall()
                        e_comp = [x for x in et if x["status"] in ("Completed", "Verified")]
                        e_on_time = sum(
                            1
                            for x in e_comp
                            if x["completed_at"] and parse_iso(x["completed_at"]) <= parse_iso(x["deadline_at"])
                        )
                        e_ext = conn.execute(
                            "SELECT COUNT(*) FROM extension_requests WHERE requested_by = ?", (emp["id"],)
                        ).fetchone()[0]
                        by_employee.append(
                            {
                                "name": emp["name"],
                                "team": emp["team"],
                                "assigned": len(et),
                                "completed": len(e_comp),
                                "overdue": sum(1 for x in et if x["status"] == "Overdue"),
                                "on_time_rate": round((e_on_time / len(e_comp)) * 100) if e_comp else 100,
                                "extensions": e_ext,
                            }
                        )

                    if query.get("format") == ["csv"]:
                        buf = io.StringIO()
                        writer = csv.writer(buf)
                        writer.writerow(["Employee", "Team", "Assigned", "Completed", "Overdue", "On-Time Rate (%)", "Extensions"])
                        for row in by_employee:
                            writer.writerow(
                                [
                                    row["name"],
                                    row["team"],
                                    row["assigned"],
                                    row["completed"],
                                    row["overdue"],
                                    row["on_time_rate"],
                                    row["extensions"],
                                ]
                            )
                        csv_bytes = buf.getvalue().encode("utf-8")
                        self.send_response(200)
                        self.send_header("Content-Type", "text/csv; charset=utf-8")
                        self.send_header("Content-Disposition", 'attachment; filename="aeromeda_tms_report.csv"')
                        self.send_header("Content-Length", str(len(csv_bytes)))
                        self.end_headers()
                        self.wfile.write(csv_bytes)
                        return

                    self._send_json(
                        200,
                        {
                            "summary": {
                                "total_tasks": len(all_tasks),
                                "on_time_rate": on_time_rate,
                                "avg_delay_hours": avg_delay,
                                "extension_count": ext_total,
                                "extension_approval_rate": round((ext_approved / ext_total) * 100) if ext_total else 0,
                            },
                            "by_employee": by_employee,
                        },
                    )
                    return

            self._send_json(404, {"error": "Endpoint not found"})
        finally:
            conn.close()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        conn = get_db()
        try:
            data = self._read_json()

            # Auth: Employee or Admin login
            if path == "/api/auth/login":
                email = (data.get("email") or "").strip().lower()
                password = data.get("password") or ""
                portal = data.get("portal") or "employee"

                row = conn.execute("SELECT * FROM users WHERE LOWER(email) = ?", (email,)).fetchone()
                if not row or row["password_hash"] != hash_password(password):
                    self._send_json(401, {"error": "Invalid email or password"})
                    return
                if row["status"] != "active":
                    self._send_json(403, {"error": "Account is deactivated"})
                    return

                if portal == "admin":
                    if row["role"] not in ("admin", "super_admin"):
                        self._send_json(403, {"error": "Access denied: Admin or Super Admin role required"})
                        return
                    token = secrets.token_urlsafe(32)
                    SESSIONS[token] = {
                        "user_id": row["id"],
                        "role": row["role"],
                        "portal": "admin",
                        "expires_at": utc_now() + timedelta(hours=12),
                    }
                    log_audit(conn, dict(row), "ADMIN_LOGIN", "User", row["id"], None, {"portal": "admin"})
                    conn.commit()
                    user_dict = {k: row[k] for k in ("id", "name", "email", "role", "team", "timezone", "status")}
                    self._send_json(200, {"token": token, "user": user_dict})
                    return

                token = secrets.token_urlsafe(32)
                SESSIONS[token] = {
                    "user_id": row["id"],
                    "role": row["role"],
                    "portal": "employee",
                    "expires_at": utc_now() + timedelta(hours=12),
                }
                user_dict = {
                    k: row[k]
                    for k in ("id", "name", "email", "role", "team", "timezone", "status", "quiet_start", "quiet_end", "email_enabled", "push_enabled")
                }
                self._send_json(200, {"token": token, "user": user_dict})
                return

            if path == "/api/auth/verify-2fa":
                cid = data.get("challenge_id") or ""
                code = (data.get("code") or "").strip()
                ch = PENDING_2FA.get(cid)
                if not ch or utc_now() > ch["expires_at"] or ch["code"] != code:
                    self._send_json(401, {"error": "Invalid or expired 2FA code"})
                    return
                PENDING_2FA.pop(cid, None)
                row = conn.execute("SELECT * FROM users WHERE id = ?", (ch["user_id"],)).fetchone()
                token = secrets.token_urlsafe(32)
                SESSIONS[token] = {
                    "user_id": row["id"],
                    "role": row["role"],
                    "portal": "admin",
                    "expires_at": utc_now() + timedelta(hours=12),
                }
                log_audit(conn, dict(row), "ADMIN_LOGIN_2FA", "User", row["id"], None, {"portal": "admin"})
                conn.commit()
                user_dict = {k: row[k] for k in ("id", "name", "email", "role", "team", "timezone", "status")}
                self._send_json(200, {"token": token, "user": user_dict})
                return

            if path == "/api/auth/logout":
                auth_hdr = self.headers.get("Authorization", "")
                if auth_hdr.startswith("Bearer "):
                    SESSIONS.pop(auth_hdr[7:].strip(), None)
                self._send_json(200, {"ok": True})
                return

            auth = self._get_auth_user(conn)
            if not auth:
                self._send_json(401, {"error": "Unauthorized"})
                return
            user, _ = auth

            # Mark notification read / update prefs
            if path == "/api/notifications/read-all":
                conn.execute("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", (iso_now(), user["id"]))
                conn.commit()
                self._send_json(200, {"ok": True})
                return

            if path == "/api/notifications/test":
                title = (data.get("title") or "Task Assigned").strip()
                message = (data.get("message") or "Cold-Chain Warehouse Temperature Audit is due in 3h 20m.").strip()
                nid = emit_notification(conn, user["id"], "test_push", title, message, None, "in_app,push")
                conn.commit()
                self._send_json(200, {"ok": True, "id": nid})
                return

            if path == "/api/me/preferences":
                quiet_start = data.get("quiet_start", user["quiet_start"])
                quiet_end = data.get("quiet_end", user["quiet_end"])
                email_enabled = 1 if data.get("email_enabled", True) else 0
                push_enabled = 1 if data.get("push_enabled", True) else 0
                conn.execute(
                    "UPDATE users SET quiet_start = ?, quiet_end = ?, email_enabled = ?, push_enabled = ? WHERE id = ?",
                    (quiet_start, quiet_end, email_enabled, push_enabled, user["id"]),
                )
                conn.commit()
                self._send_json(200, {"ok": True})
                return

            # Task actions (progress, subtask toggle, comment, extension request)
            if path.startswith("/api/tasks/") and path.endswith("/progress"):
                tid = int(path.split("/")[3])
                task = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                if not task:
                    self._send_json(404, {"error": "Task not found"})
                    return
                percent = max(0, min(100, int(data.get("percent", task["progress"]))))
                note = (data.get("note") or "").strip()
                new_status = data.get("status") or task["status"]
                if new_status not in VALID_STATUSES:
                    new_status = task["status"]

                # Employees cannot manually clear Overdue without completing or admin extension
                if task["status"] == "Overdue" and percent < 100 and new_status != "Completed":
                    new_status = "Overdue"
                elif percent == 100 and new_status not in ("Completed", "Verified"):
                    new_status = "Completed"
                elif percent > 0 and task["status"] == "Assigned" and new_status == "Assigned":
                    new_status = "In Progress"

                completed_at = iso_now() if new_status == "Completed" and not task["completed_at"] else task["completed_at"]
                conn.execute(
                    "UPDATE tasks SET progress = ?, status = ?, completed_at = ? WHERE id = ?",
                    (percent, new_status, completed_at, tid),
                )
                conn.execute(
                    "INSERT INTO progress_updates (task_id, user_id, percent, note, timestamp) VALUES (?, ?, ?, ?, ?)",
                    (tid, user["id"], percent, note or f"Updated progress to {percent}%", iso_now()),
                )
                conn.commit()
                updated = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                self._send_json(200, {"task": serialize_task(conn, updated)})
                return

            if path.startswith("/api/tasks/") and path.endswith("/subtasks/toggle"):
                tid = int(path.split("/")[3])
                stid = int(data.get("subtask_id"))
                st = conn.execute("SELECT * FROM subtasks WHERE id = ? AND task_id = ?", (stid, tid)).fetchone()
                if not st:
                    self._send_json(404, {"error": "Subtask not found"})
                    return
                new_val = 0 if st["completed"] else 1
                conn.execute("UPDATE subtasks SET completed = ? WHERE id = ?", (new_val, stid))

                all_subs = conn.execute("SELECT completed FROM subtasks WHERE task_id = ?", (tid,)).fetchall()
                task = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                if all_subs:
                    done_count = sum(1 for s in all_subs if s["completed"])
                    pct = round((done_count / len(all_subs)) * 100)
                    new_status = task["status"]
                    completed_at = task["completed_at"]
                    if pct == 100:
                        new_status = "Completed"
                        completed_at = completed_at or iso_now()
                    elif pct > 0 and new_status == "Assigned":
                        new_status = "In Progress"
                    conn.execute(
                        "UPDATE tasks SET progress = ?, status = ?, completed_at = ? WHERE id = ?",
                        (pct, new_status, completed_at, tid),
                    )
                    conn.execute(
                        "INSERT INTO progress_updates (task_id, user_id, percent, note, timestamp) VALUES (?, ?, ?, ?, ?)",
                        (tid, user["id"], pct, f"Subtask '{st['title']}' {'completed' if new_val else 'reopened'}", iso_now()),
                    )
                conn.commit()
                updated = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                self._send_json(200, {"task": serialize_task(conn, updated)})
                return

            if path.startswith("/api/tasks/") and path.endswith("/comments"):
                tid = int(path.split("/")[3])
                body = (data.get("body") or "").strip()
                if not body:
                    self._send_json(400, {"error": "Comment cannot be empty"})
                    return
                conn.execute(
                    "INSERT INTO comments (task_id, user_id, body, created_at) VALUES (?, ?, ?, ?)",
                    (tid, user["id"], body, iso_now()),
                )
                task_row = conn.execute("SELECT title, created_by FROM tasks WHERE id = ?", (tid,)).fetchone()
                if task_row:
                    targets = {r["user_id"] for r in conn.execute("SELECT user_id FROM task_assignees WHERE task_id = ?", (tid,)).fetchall()}
                    targets.add(task_row["created_by"])
                    targets.discard(user["id"])
                    for target_uid in targets:
                        emit_notification(
                            conn,
                            target_uid,
                            "task_comment",
                            f"New comment on {task_row['title']}",
                            f"{user['name']}: {body[:90]}",
                            tid,
                            "in_app,push",
                        )
                conn.commit()
                updated = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                self._send_json(200, {"task": serialize_task(conn, updated)})
                return

            if path.startswith("/api/tasks/") and path.endswith("/extension"):
                tid = int(path.split("/")[3])
                task = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                if not task:
                    self._send_json(404, {"error": "Task not found"})
                    return
                existing_count = conn.execute(
                    "SELECT COUNT(*) FROM extension_requests WHERE task_id = ?", (tid,)
                ).fetchone()[0]
                if existing_count >= 2:
                    self._send_json(400, {"error": "Maximum of 2 extension requests per task reached"})
                    return

                new_deadline = (data.get("new_deadline") or "").strip()
                reason_category = (data.get("reason_category") or REASON_CATEGORIES[0]).strip()
                reason = (data.get("reason") or "").strip()
                if not new_deadline or not reason:
                    self._send_json(400, {"error": "New deadline and written explanation are required"})
                    return

                conn.execute(
                    """INSERT INTO extension_requests
                       (task_id, requested_by, old_deadline, new_deadline, reason_category, reason, status, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?)""",
                    (tid, user["id"], task["deadline_at"], new_deadline, reason_category, reason, iso_now()),
                )
                # Keep original deadline counting; update status to Extension Requested
                conn.execute("UPDATE tasks SET status = 'Extension Requested' WHERE id = ?", (tid,))
                # Notify admins
                admins = conn.execute("SELECT id FROM users WHERE role IN ('admin', 'super_admin') AND status = 'active'").fetchall()
                for a in admins:
                    conn.execute(
                        """INSERT INTO notifications (user_id, type, title, message, task_id, channel, created_at)
                           VALUES (?, 'extension_requested', 'Extension Appeal', ?, ?, 'in_app,email', ?)""",
                        (a["id"], f"{user['name']} requested an extension on {task['title']}.", tid, iso_now()),
                    )
                log_audit(conn, user, "REQUEST_EXTENSION", "Task", tid, {"deadline_at": task["deadline_at"]}, {"requested_deadline": new_deadline})
                conn.commit()
                updated = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                self._send_json(200, {"task": serialize_task(conn, updated)})
                return

            # Admin-only POST endpoints
            if path.startswith("/api/admin/"):
                if user["role"] not in ("admin", "super_admin"):
                    self._send_json(403, {"error": "Forbidden: Admin privileges required"})
                    return

                if path == "/api/admin/tasks":
                    title = (data.get("title") or "").strip()
                    description = (data.get("description") or "").strip()
                    project = (data.get("project") or "General").strip()
                    priority = data.get("priority") or "Medium"
                    start_at = data.get("start_at") or iso_now()
                    deadline_at = data.get("deadline_at") or ""
                    recurrence = data.get("recurrence") or "none"
                    assignee_ids = data.get("assignee_ids") or []
                    subtasks = data.get("subtasks") or []

                    if not title or not deadline_at or not assignee_ids:
                        self._send_json(400, {"error": "Title, deadline, and at least one assignee are required"})
                        return
                    if priority not in VALID_PRIORITIES:
                        priority = "Medium"

                    cur = conn.cursor()
                    cur.execute(
                        """INSERT INTO tasks
                           (title, description, project, priority, status, progress, start_at, deadline_at, created_by, recurrence, created_at)
                           VALUES (?, ?, ?, ?, 'Assigned', 0, ?, ?, ?, ?, ?)""",
                        (title, description, project, priority, start_at, deadline_at, user["id"], recurrence, iso_now()),
                    )
                    tid = cur.lastrowid
                    for uid in assignee_ids:
                        cur.execute("INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)", (tid, int(uid)))
                        emit_notification(
                            conn,
                            int(uid),
                            "task_assigned",
                            "New Task Assigned",
                            f"Assigned: {title}",
                            tid,
                            "in_app,email,push",
                        )
                    for st_title in subtasks:
                        if str(st_title).strip():
                            cur.execute("INSERT INTO subtasks (task_id, title, completed) VALUES (?, ?, 0)", (tid, str(st_title).strip()))
                    log_audit(conn, user, "CREATE_TASK", "Task", tid, None, {"title": title, "deadline_at": deadline_at, "assignees": assignee_ids})
                    conn.commit()
                    created = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                    self._send_json(201, {"task": serialize_task(conn, created)})
                    return

                if path.startswith("/api/admin/tasks/") and path.endswith("/verify"):
                    tid = int(path.split("/")[4])
                    task = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                    if not task:
                        self._send_json(404, {"error": "Task not found"})
                        return
                    conn.execute("UPDATE tasks SET status = 'Verified', progress = 100 WHERE id = ?", (tid,))
                    log_audit(conn, user, "VERIFY_TASK", "Task", tid, {"status": task["status"]}, {"status": "Verified"})
                    conn.commit()
                    updated = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                    self._send_json(200, {"task": serialize_task(conn, updated)})
                    return

                if path.startswith("/api/admin/extensions/") and path.endswith("/decide"):
                    eid = int(path.split("/")[4])
                    ext = conn.execute("SELECT * FROM extension_requests WHERE id = ?", (eid,)).fetchone()
                    if not ext:
                        self._send_json(404, {"error": "Extension request not found"})
                        return
                    decision = data.get("decision")  # Approved | Rejected | Counter-Proposed
                    note = (data.get("decision_note") or "").strip()
                    counter_deadline = data.get("counter_deadline") or ext["new_deadline"]

                    if decision not in ("Approved", "Rejected", "Counter-Proposed"):
                        self._send_json(400, {"error": "Invalid decision"})
                        return

                    task = conn.execute("SELECT * FROM tasks WHERE id = ?", (ext["task_id"],)).fetchone()
                    before_dl = task["deadline_at"]
                    after_dl = before_dl

                    if decision == "Approved":
                        after_dl = ext["new_deadline"]
                        conn.execute("UPDATE tasks SET deadline_at = ?, status = 'In Progress' WHERE id = ?", (after_dl, task["id"]))
                    elif decision == "Counter-Proposed":
                        after_dl = counter_deadline
                        conn.execute("UPDATE tasks SET deadline_at = ?, status = 'In Progress' WHERE id = ?", (after_dl, task["id"]))
                    else:
                        # Rejected: revert to In Progress (sync_overdue will mark Overdue if already past)
                        conn.execute("UPDATE tasks SET status = 'In Progress' WHERE id = ?", (task["id"],))

                    conn.execute(
                        """UPDATE extension_requests
                           SET status = ?, decided_by = ?, decision_note = ?, decided_at = ?
                           WHERE id = ?""",
                        (decision, user["id"], note, iso_now(), eid),
                    )
                    emit_notification(
                        conn,
                        ext["requested_by"],
                        "extension_decision",
                        f"Extension {decision}",
                        f"Your extension request for '{task['title']}' was {decision.lower()}. {note}",
                        task["id"],
                        "in_app,email,push",
                    )
                    log_audit(
                        conn,
                        user,
                        f"EXTENSION_{decision.upper()}",
                        "Task",
                        task["id"],
                        {"deadline_at": before_dl},
                        {"deadline_at": after_dl, "decision_note": note},
                    )
                    conn.commit()
                    self._send_json(200, {"ok": True})
                    return

                if path == "/api/admin/me/password":
                    current_pw = data.get("current_password") or ""
                    new_pw = (data.get("new_password") or "").strip()
                    if len(new_pw) < 4:
                        self._send_json(400, {"error": "New password must be at least 4 characters"})
                        return
                    row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user["id"],)).fetchone()
                    if not row or row["password_hash"] != hash_password(current_pw):
                        self._send_json(401, {"error": "Current password is incorrect"})
                        return
                    conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new_pw), user["id"]))
                    log_audit(conn, user, "CHANGE_OWN_PASSWORD", "User", user["id"], None, {"password_updated": True})
                    conn.commit()
                    self._send_json(200, {"ok": True})
                    return

                if path == "/api/admin/users":
                    if user["role"] != "super_admin" and data.get("role") == "super_admin":
                        self._send_json(403, {"error": "Only Super Admin can create Super Admins"})
                        return
                    name = (data.get("name") or "").strip()
                    email = (data.get("email") or "").strip().lower()
                    role = data.get("role") or "employee"
                    team = (data.get("team") or "Operations").strip()
                    password = (data.get("password") or "").strip()
                    if not name or not email or role not in VALID_ROLES or len(password) < 4:
                        self._send_json(400, {"error": "Valid name, email, role, and password (min 4 chars) are required"})
                        return
                    try:
                        cur = conn.cursor()
                        cur.execute(
                            """INSERT INTO users (name, email, password_hash, role, team, timezone, status, created_at)
                               VALUES (?, ?, ?, ?, ?, 'Asia/Kolkata', 'active', ?)""",
                            (name, email, hash_password(password), role, team, iso_now()),
                        )
                        uid = cur.lastrowid
                        log_audit(conn, user, "CREATE_USER", "User", uid, None, {"name": name, "email": email, "role": role, "team": team})
                        conn.commit()
                        self._send_json(201, {"id": uid, "name": name, "email": email, "role": role, "team": team})
                    except sqlite3.IntegrityError:
                        self._send_json(400, {"error": "Email already exists"})
                    return

                if path.startswith("/api/admin/users/") and path.endswith("/update"):
                    uid = int(path.split("/")[4])
                    target = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                    if not target:
                        self._send_json(404, {"error": "User not found"})
                        return
                    name = (data.get("name") or target["name"]).strip()
                    email = (data.get("email") or target["email"]).strip().lower()
                    team = (data.get("team") or target["team"]).strip()
                    role = data.get("role") or target["role"]
                    new_password = (data.get("password") or "").strip()
                    if role not in VALID_ROLES:
                        self._send_json(400, {"error": "Invalid role"})
                        return
                    if user["role"] != "super_admin" and role == "super_admin":
                        self._send_json(403, {"error": "Only Super Admin can assign Super Admin role"})
                        return
                    try:
                        if new_password:
                            if len(new_password) < 4:
                                self._send_json(400, {"error": "Password must be at least 4 characters"})
                                return
                            conn.execute(
                                "UPDATE users SET name = ?, email = ?, team = ?, role = ?, password_hash = ? WHERE id = ?",
                                (name, email, team, role, hash_password(new_password), uid),
                            )
                        else:
                            conn.execute(
                                "UPDATE users SET name = ?, email = ?, team = ?, role = ? WHERE id = ?",
                                (name, email, team, role, uid),
                            )
                        log_audit(
                            conn,
                            user,
                            "UPDATE_USER",
                            "User",
                            uid,
                            {"name": target["name"], "email": target["email"], "team": target["team"], "role": target["role"]},
                            {"name": name, "email": email, "team": team, "role": role, "password_reset": bool(new_password)},
                        )
                        conn.commit()
                        self._send_json(200, {"ok": True})
                    except sqlite3.IntegrityError:
                        self._send_json(400, {"error": "Email already exists"})
                    return

                if path.startswith("/api/admin/users/") and path.endswith("/toggle-status"):
                    uid = int(path.split("/")[4])
                    target = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                    if not target:
                        self._send_json(404, {"error": "User not found"})
                        return
                    if uid == user["id"]:
                        self._send_json(400, {"error": "Cannot deactivate your own account"})
                        return
                    new_st = "inactive" if target["status"] == "active" else "active"
                    conn.execute("UPDATE users SET status = ? WHERE id = ?", (new_st, uid))
                    log_audit(conn, user, "TOGGLE_USER_STATUS", "User", uid, {"status": target["status"]}, {"status": new_st})
                    conn.commit()
                    self._send_json(200, {"status": new_st})
                    return

            self._send_json(404, {"error": "Endpoint not found"})
        finally:
            conn.close()


def run_server(port=8080):
    init_db()
    server = ThreadingHTTPServer(("127.0.0.1", port), TMSHandler)
    print(f"Aeromeda TMS server running on http://127.0.0.1:{port}")
    server.serve_forever()


if __name__ == "__main__":
    run_server(int(os.environ.get("PORT", "8080")))
