<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\AuditLog;
use App\Models\ExtensionRequest;
use App\Models\Subtask;
use App\Models\Task;
use App\Models\User;
use App\Services\TaskLifecycleService;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;

class AdminController extends Controller
{
    public function dashboard(TaskLifecycleService $service)
    {
        $service->syncOverdueAndReminders();
        $allTasks = Task::all();
        $todayStr = now()->utc()->toDateString();

        $dueToday = $allTasks->filter(fn ($t) => $t->deadline_at?->toDateString() === $todayStr && !in_array($t->status, ['Completed', 'Verified'], true))->count();
        $overdue = $allTasks->where('status', 'Overdue')->count();
        $completed = $allTasks->filter(fn ($t) => in_array($t->status, ['Completed', 'Verified'], true))->count();
        $atRisk = $allTasks->filter(fn ($t) => $service->isAtRisk($t))->count();
        $pendingExt = ExtensionRequest::where('status', 'Pending')->count();

        $heatmap = User::where('status', 'active')->orderBy('name')->get()->map(function ($emp) use ($service) {
            $empTasks = $emp->assignedTasks()->get();
            return [
                'id' => $emp->id,
                'name' => $emp->name,
                'team' => $emp->team,
                'role' => $emp->role,
                'active' => $empTasks->reject(fn ($t) => in_array($t->status, ['Completed', 'Verified'], true))->count(),
                'overdue' => $empTasks->where('status', 'Overdue')->count(),
                'at_risk' => $empTasks->filter(fn ($t) => $service->isAtRisk($t))->count(),
                'completed' => $empTasks->filter(fn ($t) => in_array($t->status, ['Completed', 'Verified'], true))->count(),
            ];
        })->values();

        return response()->json([
            'counts' => [
                'due_today' => $dueToday,
                'at_risk' => $atRisk,
                'overdue' => $overdue,
                'completed' => $completed,
                'pending_extensions' => $pendingExt,
            ],
            'heatmap' => $heatmap,
        ]);
    }

    public function tasks(TaskLifecycleService $service)
    {
        $service->syncOverdueAndReminders();
        $tasks = Task::with(['assignees', 'creator', 'subtasks', 'progressUpdates.user', 'comments.user', 'extensions.requester', 'extensions.decider'])
            ->orderBy('deadline_at')
            ->get();
        return response()->json(['tasks' => $tasks->map(fn ($t) => $service->serializeTask($t))->values()]);
    }

    public function createTask(Request $request, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        $title = trim((string) $request->input('title', ''));
        $deadlineAt = (string) $request->input('deadline_at', '');
        $assigneeIds = (array) $request->input('assignee_ids', []);

        if ($title === '' || $deadlineAt === '' || empty($assigneeIds)) {
            return response()->json(['error' => 'Title, deadline, and at least one assignee are required'], 400);
        }

        $task = Task::create([
            'title' => $title,
            'description' => trim((string) $request->input('description', '')),
            'project' => trim((string) $request->input('project', 'General')),
            'priority' => $request->input('priority', 'Medium'),
            'status' => 'Assigned',
            'progress' => 0,
            'start_at' => $request->input('start_at') ? Carbon::parse($request->input('start_at'))->utc() : now()->utc(),
            'deadline_at' => Carbon::parse($deadlineAt)->utc(),
            'created_by' => $user->id,
            'recurrence' => $request->input('recurrence', 'none'),
        ]);

        $task->assignees()->attach($assigneeIds);
        foreach ($assigneeIds as $uid) {
            $service->emitNotification((int) $uid, 'task_assigned', 'New Task Assigned', "Assigned: {$title}", $task->id, 'in_app,email,push');
        }
        foreach ((array) $request->input('subtasks', []) as $stTitle) {
            if (trim((string) $stTitle) !== '') {
                Subtask::create(['task_id' => $task->id, 'title' => trim((string) $stTitle), 'completed' => false]);
            }
        }

        $service->logAudit($user, 'CREATE_TASK', 'Task', $task->id, null, ['title' => $title, 'deadline_at' => $deadlineAt, 'assignees' => $assigneeIds]);
        return response()->json(['task' => $service->serializeTask($task->fresh())], 201);
    }

    public function verifyTask(Request $request, int $id, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        $task = Task::find($id);
        if (!$task) {
            return response()->json(['error' => 'Task not found'], 404);
        }
        $oldStatus = $task->status;
        $task->status = 'Verified';
        $task->progress = 100;
        $task->save();

        $service->logAudit($user, 'VERIFY_TASK', 'Task', $task->id, ['status' => $oldStatus], ['status' => 'Verified']);
        return response()->json(['task' => $service->serializeTask($task->fresh())]);
    }

    public function deleteTask(Request $request, int $id, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        $task = Task::find($id);
        if (!$task) {
            return response()->json(['error' => 'Task not found'], 404);
        }

        $snapshot = ['title' => $task->title, 'project' => $task->project, 'status' => $task->status];
        \App\Models\Notification::where('task_id', $task->id)->delete();
        $task->delete();

        $service->logAudit($user, 'DELETE_TASK', 'Task', $id, $snapshot, null);
        return response()->json(['ok' => true]);
    }

    public function extensions()
    {
        $rows = ExtensionRequest::with(['task', 'requester', 'decider'])
            ->orderByRaw("CASE WHEN status = 'Pending' THEN 0 ELSE 1 END")
            ->orderByDesc('created_at')
            ->get()
            ->map(fn ($e) => [
                'id' => $e->id,
                'task_id' => $e->task_id,
                'task_title' => $e->task?->title,
                'task_project' => $e->task?->project,
                'requester_name' => $e->requester?->name,
                'requester_team' => $e->requester?->team,
                'decider_name' => $e->decider?->name,
                'old_deadline' => $e->old_deadline?->toIso8601ZuluString(),
                'new_deadline' => $e->new_deadline?->toIso8601ZuluString(),
                'reason_category' => $e->reason_category,
                'reason' => $e->reason,
                'status' => $e->status,
                'decision_note' => $e->decision_note,
                'created_at' => $e->created_at?->toIso8601ZuluString(),
            ]);

        return response()->json(['extensions' => $rows]);
    }

    public function decideExtension(Request $request, int $id, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        $ext = ExtensionRequest::with('task')->find($id);
        if (!$ext) {
            return response()->json(['error' => 'Extension request not found'], 404);
        }

        $decision = (string) $request->input('decision', '');
        if (!in_array($decision, ['Approved', 'Rejected', 'Counter-Proposed'], true)) {
            return response()->json(['error' => 'Invalid decision'], 400);
        }

        $task = $ext->task;
        $beforeDl = $task->deadline_at?->toIso8601ZuluString();
        $afterDl = $beforeDl;

        if ($decision === 'Approved') {
            $task->deadline_at = $ext->new_deadline;
            $task->status = 'In Progress';
            $afterDl = $task->deadline_at?->toIso8601ZuluString();
        } elseif ($decision === 'Counter-Proposed') {
            $task->deadline_at = Carbon::parse($request->input('counter_deadline', $ext->new_deadline))->utc();
            $task->status = 'In Progress';
            $afterDl = $task->deadline_at?->toIso8601ZuluString();
        } else {
            $task->status = 'In Progress';
        }
        $task->save();

        $note = trim((string) $request->input('decision_note', ''));
        $ext->status = $decision;
        $ext->decided_by = $user->id;
        $ext->decision_note = $note;
        $ext->decided_at = now()->utc();
        $ext->save();

        $service->emitNotification($ext->requested_by, 'extension_decision', "Extension {$decision}", "Your extension request for '{$task->title}' was " . strtolower($decision) . ". {$note}", $task->id, 'in_app,email,push');
        $service->logAudit($user, 'EXTENSION_' . strtoupper($decision), 'Task', $task->id, ['deadline_at' => $beforeDl], ['deadline_at' => $afterDl, 'decision_note' => $note]);

        return response()->json(['ok' => true]);
    }

    public function reports(Request $request)
    {
        $allTasks = Task::all();
        $completed = $allTasks->filter(fn ($t) => in_array($t->status, ['Completed', 'Verified'], true));
        $onTime = 0;
        $delays = [];

        foreach ($completed as $t) {
            if (!$t->completed_at || $t->completed_at->lte($t->deadline_at)) {
                $onTime++;
            } else {
                $delays[] = ($t->completed_at->timestamp - $t->deadline_at->timestamp) / 3600.0;
            }
        }
        foreach ($allTasks->where('status', 'Overdue') as $t) {
            $delays[] = max(0.0, (now()->utc()->timestamp - $t->deadline_at->timestamp) / 3600.0);
        }

        $extTotal = ExtensionRequest::count();
        $extApproved = ExtensionRequest::whereIn('status', ['Approved', 'Counter-Proposed'])->count();

        $byEmployee = User::where('role', 'employee')->where('status', 'active')->orderBy('name')->get()->map(function ($emp) {
            $et = $emp->assignedTasks()->get();
            $comp = $et->filter(fn ($t) => in_array($t->status, ['Completed', 'Verified'], true));
            $eOnTime = $comp->filter(fn ($t) => $t->completed_at && $t->completed_at->lte($t->deadline_at))->count();
            return [
                'name' => $emp->name,
                'team' => $emp->team,
                'assigned' => $et->count(),
                'completed' => $comp->count(),
                'overdue' => $et->where('status', 'Overdue')->count(),
                'on_time_rate' => $comp->count() ? round(($eOnTime / $comp->count()) * 100) : 100,
                'extensions' => ExtensionRequest::where('requested_by', $emp->id)->count(),
            ];
        })->values();

        if ($request->query('format') === 'csv') {
            $csv = fopen('php://temp', 'r+');
            fputcsv($csv, ['Employee', 'Team', 'Assigned', 'Completed', 'Overdue', 'On-Time Rate (%)', 'Extensions']);
            foreach ($byEmployee as $row) {
                fputcsv($csv, [$row['name'], $row['team'], $row['assigned'], $row['completed'], $row['overdue'], $row['on_time_rate'], $row['extensions']]);
            }
            rewind($csv);
            $output = stream_get_contents($csv);
            fclose($csv);

            return response($output, 200, [
                'Content-Type' => 'text/csv; charset=utf-8',
                'Content-Disposition' => 'attachment; filename="aeromeda_tms_report.csv"',
            ]);
        }

        return response()->json([
            'summary' => [
                'total_tasks' => $allTasks->count(),
                'on_time_rate' => $completed->count() ? round(($onTime / $completed->count()) * 100, 1) : 100.0,
                'avg_delay_hours' => count($delays) ? round(array_sum($delays) / count($delays), 1) : 0.0,
                'extension_count' => $extTotal,
                'extension_approval_rate' => $extTotal ? round(($extApproved / $extTotal) * 100) : 0,
            ],
            'by_employee' => $byEmployee,
        ]);
    }

    public function users()
    {
        return response()->json([
            'users' => User::orderBy('id')->get(['id', 'name', 'email', 'role', 'team', 'timezone', 'status', 'created_at']),
        ]);
    }

    public function createUser(Request $request, TaskLifecycleService $service)
    {
        $actor = $request->attributes->get('auth_user');
        $role = (string) $request->input('role', 'employee');
        if ($actor->role !== 'super_admin' && $role === 'super_admin') {
            return response()->json(['error' => 'Only Super Admin can create Super Admins'], 403);
        }

        $name = trim((string) $request->input('name', ''));
        $email = strtolower(trim((string) $request->input('email', '')));
        $team = trim((string) $request->input('team', 'Operations'));
        $password = trim((string) $request->input('password', ''));

        if ($name === '' || $email === '' || strlen($password) < 4) {
            return response()->json(['error' => 'Valid name, email, role, and password (min 4 chars) are required'], 400);
        }
        if (User::whereRaw('LOWER(email) = ?', [$email])->exists()) {
            return response()->json(['error' => 'Email already exists'], 400);
        }

        $created = User::create([
            'name' => $name,
            'email' => $email,
            'password' => Hash::make($password),
            'role' => $role,
            'team' => $team,
            'timezone' => 'Asia/Kolkata',
            'status' => 'active',
        ]);

        $service->logAudit($actor, 'CREATE_USER', 'User', $created->id, null, ['name' => $name, 'email' => $email, 'role' => $role, 'team' => $team]);
        return response()->json(['id' => $created->id, 'name' => $name, 'email' => $email, 'role' => $role, 'team' => $team], 201);
    }

    public function updateUser(Request $request, int $id, TaskLifecycleService $service)
    {
        $actor = $request->attributes->get('auth_user');
        $target = User::find($id);
        if (!$target) {
            return response()->json(['error' => 'User not found'], 404);
        }

        $role = (string) $request->input('role', $target->role);
        if ($actor->role !== 'super_admin' && $role === 'super_admin') {
            return response()->json(['error' => 'Only Super Admin can assign Super Admin role'], 403);
        }

        $before = $target->only(['name', 'email', 'team', 'role']);
        $target->name = trim((string) $request->input('name', $target->name));
        $target->email = strtolower(trim((string) $request->input('email', $target->email)));
        $target->team = trim((string) $request->input('team', $target->team));
        $target->role = $role;

        $newPassword = trim((string) $request->input('password', ''));
        if ($newPassword !== '') {
            if (strlen($newPassword) < 4) {
                return response()->json(['error' => 'Password must be at least 4 characters'], 400);
            }
            $target->password = Hash::make($newPassword);
        }
        $target->save();

        $service->logAudit($actor, 'UPDATE_USER', 'User', $target->id, $before, ['name' => $target->name, 'email' => $target->email, 'team' => $target->team, 'role' => $target->role, 'password_reset' => $newPassword !== '']);
        return response()->json(['ok' => true]);
    }

    public function toggleUserStatus(Request $request, int $id, TaskLifecycleService $service)
    {
        $actor = $request->attributes->get('auth_user');
        $target = User::find($id);
        if (!$target) {
            return response()->json(['error' => 'User not found'], 404);
        }
        if ($target->id === $actor->id) {
            return response()->json(['error' => 'Cannot deactivate your own account'], 400);
        }

        $old = $target->status;
        $target->status = $old === 'active' ? 'inactive' : 'active';
        $target->save();

        $service->logAudit($actor, 'TOGGLE_USER_STATUS', 'User', $target->id, ['status' => $old], ['status' => $target->status]);
        return response()->json(['status' => $target->status]);
    }

    public function changeOwnPassword(Request $request, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        $current = (string) $request->input('current_password', '');
        $newPw = trim((string) $request->input('new_password', ''));

        if (strlen($newPw) < 4) {
            return response()->json(['error' => 'New password must be at least 4 characters'], 400);
        }
        if (!Hash::check($current, $user->password)) {
            return response()->json(['error' => 'Current password is incorrect'], 401);
        }

        $user->password = Hash::make($newPw);
        $user->save();

        $service->logAudit($user, 'CHANGE_OWN_PASSWORD', 'User', $user->id, null, ['password_updated' => true]);
        return response()->json(['ok' => true]);
    }

    public function history(Request $request, TaskLifecycleService $service)
    {
        $uid = $request->query('user_id');
        return response()->json([
            'history' => $service->buildHistoryTimeline(is_numeric($uid) ? (int) $uid : null, 500),
        ]);
    }

    public function auditLogs()
    {
        return response()->json([
            'logs' => AuditLog::orderByDesc('id')->limit(120)->get(),
        ]);
    }

    public function backup()
    {
        $dbPath = database_path('database.sqlite');
        if (!file_exists($dbPath)) {
            return response()->json(['error' => 'SQLite backup only available when DB_CONNECTION=sqlite'], 400);
        }
        return response()->download($dbPath, 'aeromeda_tms_backup_' . now()->format('Y-m-d') . '.sqlite');
    }
}
