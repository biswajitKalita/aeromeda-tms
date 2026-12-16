<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Comment;
use App\Models\ExtensionRequest;
use App\Models\ProgressUpdate;
use App\Models\Subtask;
use App\Models\Task;
use App\Models\User;
use App\Services\TaskLifecycleService;
use Carbon\Carbon;
use Illuminate\Http\Request;

class EmployeeController extends Controller
{
    public function tasks(Request $request, TaskLifecycleService $service)
    {
        $service->syncOverdueAndReminders();
        $user = $request->attributes->get('auth_user');

        $tasks = $user->assignedTasks()
            ->with(['assignees', 'creator', 'subtasks', 'progressUpdates.user', 'comments.user', 'extensions.requester', 'extensions.decider'])
            ->orderBy('deadline_at')
            ->get();
        return response()->json([
            'tasks' => $tasks->map(fn ($t) => $service->serializeTask($t))->values(),
        ]);
    }

    public function performance(Request $request, TaskLifecycleService $service)
    {
        $service->syncOverdueAndReminders();
        $user = $request->attributes->get('auth_user');
        $tasks = $user->assignedTasks()->get();

        $total = $tasks->count();
        $completed = $tasks->filter(fn ($t) => in_array($t->status, ['Completed', 'Verified'], true));
        $onTime = $completed->filter(fn ($t) => $t->completed_at && $t->completed_at->lte($t->deadline_at))->count();
        $overdue = $tasks->where('status', 'Overdue')->count();

        return response()->json([
            'total_tasks' => $total,
            'completed_tasks' => $completed->count(),
            'overdue_tasks' => $overdue,
            'completion_rate' => $total ? round(($completed->count() / $total) * 100) : 0,
            'on_time_rate' => $completed->count() ? round(($onTime / $completed->count()) * 100) : 100,
            'streak_days' => max(0, $onTime + ($overdue === 0 && $completed->count() > 0 ? 1 : 0)),
        ]);
    }

    public function history(Request $request, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        return response()->json([
            'history' => $service->buildHistoryTimeline($user->id, 300),
        ]);
    }

    public function updateProgress(Request $request, int $id, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        $task = Task::find($id);
        if (!$task) {
            return response()->json(['error' => 'Task not found'], 404);
        }

        $percent = max(0, min(100, (int) $request->input('percent', $task->progress)));
        $note = trim((string) $request->input('note', ''));
        $newStatus = (string) $request->input('status', $task->status);

        if ($task->status === 'Overdue' && $percent < 100 && $newStatus !== 'Completed') {
            $newStatus = 'Overdue';
        } elseif ($percent === 100 && !in_array($newStatus, ['Completed', 'Verified'], true)) {
            $newStatus = 'Completed';
        } elseif ($percent > 0 && $task->status === 'Assigned' && $newStatus === 'Assigned') {
            $newStatus = 'In Progress';
        }

        $task->progress = $percent;
        $task->status = $newStatus;
        if ($newStatus === 'Completed' && !$task->completed_at) {
            $task->completed_at = now()->utc();
        }
        $task->save();

        ProgressUpdate::create([
            'task_id' => $task->id,
            'user_id' => $user->id,
            'percent' => $percent,
            'note' => $note ?: "Updated progress to {$percent}%",
            'timestamp' => now()->utc(),
        ]);

        return response()->json(['task' => $service->serializeTask($task->fresh())]);
    }

    public function toggleSubtask(Request $request, int $id, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        $subtask = Subtask::where('id', $request->input('subtask_id'))->where('task_id', $id)->first();
        if (!$subtask) {
            return response()->json(['error' => 'Subtask not found'], 404);
        }

        $subtask->completed = !$subtask->completed;
        $subtask->save();

        $task = Task::find($id);
        $subs = $task->subtasks()->get();
        if ($subs->count() > 0) {
            $pct = (int) round(($subs->where('completed', true)->count() / $subs->count()) * 100);
            $task->progress = $pct;
            if ($pct === 100) {
                $task->status = 'Completed';
                $task->completed_at = $task->completed_at ?: now()->utc();
            } elseif ($pct > 0 && $task->status === 'Assigned') {
                $task->status = 'In Progress';
            }
            $task->save();

            ProgressUpdate::create([
                'task_id' => $task->id,
                'user_id' => $user->id,
                'percent' => $pct,
                'note' => "Subtask '{$subtask->title}' " . ($subtask->completed ? 'completed' : 'reopened'),
                'timestamp' => now()->utc(),
            ]);
        }

        return response()->json(['task' => $service->serializeTask($task->fresh())]);
    }

    public function addComment(Request $request, int $id, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        $body = trim((string) $request->input('body', ''));
        if ($body === '') {
            return response()->json(['error' => 'Comment cannot be empty'], 400);
        }

        $task = Task::with('assignees')->find($id);
        if (!$task) {
            return response()->json(['error' => 'Task not found'], 404);
        }

        Comment::create([
            'task_id' => $task->id,
            'user_id' => $user->id,
            'body' => $body,
            'created_at' => now()->utc(),
        ]);

        $targets = $task->assignees->pluck('id')->push($task->created_by)->unique()->reject(fn ($uid) => $uid === $user->id);
        foreach ($targets as $targetUid) {
            $service->emitNotification((int) $targetUid, 'task_comment', "New comment on {$task->title}", "{$user->name}: " . mb_substr($body, 0, 90), $task->id, 'in_app,push');
        }

        return response()->json(['task' => $service->serializeTask($task->fresh())]);
    }

    public function requestExtension(Request $request, int $id, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        $task = Task::find($id);
        if (!$task) {
            return response()->json(['error' => 'Task not found'], 404);
        }

        if (ExtensionRequest::where('task_id', $task->id)->count() >= 2) {
            return response()->json(['error' => 'Maximum of 2 extension requests per task reached'], 400);
        }

        $newDeadline = trim((string) $request->input('new_deadline', ''));
        $reasonCategory = trim((string) $request->input('reason_category', 'Blocked by Dependency'));
        $reason = trim((string) $request->input('reason', ''));
        if ($newDeadline === '' || $reason === '') {
            return response()->json(['error' => 'New deadline and written explanation are required'], 400);
        }

        ExtensionRequest::create([
            'task_id' => $task->id,
            'requested_by' => $user->id,
            'old_deadline' => $task->deadline_at,
            'new_deadline' => Carbon::parse($newDeadline)->utc(),
            'reason_category' => $reasonCategory,
            'reason' => $reason,
            'status' => 'Pending',
            'created_at' => now()->utc(),
        ]);

        $task->status = 'Extension Requested';
        $task->save();

        foreach (User::whereIn('role', ['admin', 'super_admin'])->where('status', 'active')->get() as $admin) {
            $service->emitNotification($admin->id, 'extension_requested', 'Extension Appeal', "{$user->name} requested an extension on {$task->title}.", $task->id, 'in_app,email');
        }

        $service->logAudit($user, 'REQUEST_EXTENSION', 'Task', $task->id, ['deadline_at' => $task->deadline_at?->toIso8601ZuluString()], ['requested_deadline' => $newDeadline]);

        return response()->json(['task' => $service->serializeTask($task->fresh())]);
    }
}
