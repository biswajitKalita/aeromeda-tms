<?php

namespace App\Services;

use App\Models\AuditLog;
use App\Models\Comment;
use App\Models\ExtensionRequest;
use App\Models\Notification;
use App\Models\ProgressUpdate;
use App\Models\Task;
use App\Models\User;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

class TaskLifecycleService
{
    public function syncOverdueAndReminders(): void
    {
        if (!Cache::add('tms_sync_cooldown', 1, 30)) {
            return;
        }
        $now = now()->utc();
        $tasks = Task::with('assignees')
            ->whereNotIn('status', ['Completed', 'Verified', 'Overdue'])
            ->get();

        foreach ($tasks as $t) {
            if (!$t->deadline_at) {
                continue;
            }
            $dl = $t->deadline_at->copy()->utc();
            $st = $t->start_at ? $t->start_at->copy()->utc() : null;

            if ($now->gt($dl)) {
                $oldStatus = $t->status;
                $t->status = 'Overdue';
                $t->save();

                AuditLog::create([
                    'actor_id' => 0,
                    'actor_name' => 'System Scheduler',
                    'action' => 'AUTO_OVERDUE',
                    'entity' => 'Task',
                    'entity_id' => $t->id,
                    'before_json' => ['status' => $oldStatus],
                    'after_json' => ['status' => 'Overdue'],
                    'timestamp' => $now,
                ]);

                foreach ($t->assignees as $assignee) {
                    $exists = Notification::where('user_id', $assignee->id)
                        ->where('task_id', $t->id)
                        ->where('type', 'overdue')
                        ->exists();
                    if (!$exists) {
                        $this->emitNotification($assignee->id, 'overdue', 'Task Overdue', "Deadline passed for: {$t->title}", $t->id, 'in_app,push,email');
                    }
                }
                continue;
            }

            if ($st && $dl->gt($st)) {
                $total = $dl->timestamp - $st->timestamp;
                $elapsed = $now->timestamp - $st->timestamp;
                if ($elapsed >= $total * 0.5 && $t->progress < 25) {
                    foreach ($t->assignees as $assignee) {
                        $exists = Notification::where('user_id', $assignee->id)
                            ->where('task_id', $t->id)
                            ->where('type', 'at_risk')
                            ->exists();
                        if (!$exists) {
                            $this->emitNotification($assignee->id, 'at_risk', 'At-Risk Nudge', "50% of time elapsed with {$t->progress}% progress on: {$t->title}", $t->id, 'in_app');
                        }
                    }
                }
            }

            $secsLeft = max(0, $dl->timestamp - $now->timestamp);
            $hoursLeft = $secsLeft / 3600.0;
            $minsTotal = (int) floor($secsLeft / 60);
            $hPart = (int) floor($minsTotal / 60);
            $mPart = $minsTotal % 60;
            $timeLeftStr = $hPart > 0 ? "{$hPart}h {$mPart}m left" : "{$mPart}m left";

            $remType = null;
            $titleText = '';
            $bodyText = '';
            if ($hoursLeft > 0 && $hoursLeft <= 1) {
                $remType = 'rem_1h';
                $titleText = "Final Reminder · {$timeLeftStr}";
                $bodyText = "Only {$timeLeftStr} to complete \"{$t->title}\".";
            } elseif ($hoursLeft > 1 && $hoursLeft <= 4) {
                $remType = 'rem_4h';
                $titleText = "Deadline Reminder · {$timeLeftStr}";
                $bodyText = "{$timeLeftStr} to complete \"{$t->title}\".";
            }

            if ($remType) {
                foreach ($t->assignees as $assignee) {
                    $exists = Notification::where('user_id', $assignee->id)
                        ->where('task_id', $t->id)
                        ->where('type', $remType)
                        ->exists();
                    if (!$exists) {
                        $this->emitNotification($assignee->id, $remType, $titleText, $bodyText, $t->id, 'in_app,push');
                    }
                }
            }
        }
    }

    public function isAtRisk(Task $task): bool
    {
        if (in_array($task->status, ['Completed', 'Verified', 'Overdue'], true)) {
            return false;
        }
        if (!$task->start_at || !$task->deadline_at || $task->deadline_at->lte($task->start_at)) {
            return false;
        }
        $now = now()->utc();
        $total = $task->deadline_at->timestamp - $task->start_at->timestamp;
        $elapsed = $now->timestamp - $task->start_at->timestamp;
        $hoursLeft = ($task->deadline_at->timestamp - $now->timestamp) / 3600.0;

        return ($elapsed >= $total * 0.5 && $task->progress < 25) || ($hoursLeft > 0 && $hoursLeft <= 4 && $task->progress < 80);
    }

    public function emitNotification(int $userId, string $type, string $title, string $message, ?int $taskId = null, string $channel = 'in_app,push'): Notification
    {
        return Notification::create([
            'user_id' => $userId,
            'type' => $type,
            'title' => $title,
            'message' => $message,
            'task_id' => $taskId,
            'channel' => $channel,
            'created_at' => now()->utc(),
        ]);
    }

    public function logAudit(User $actor, string $action, string $entity, ?int $entityId, ?array $before, ?array $after): void
    {
        AuditLog::create([
            'actor_id' => $actor->id,
            'actor_name' => $actor->name,
            'action' => $action,
            'entity' => $entity,
            'entity_id' => $entityId,
            'before_json' => $before,
            'after_json' => $after,
            'timestamp' => now()->utc(),
        ]);
    }

    public function serializeTask(Task $task): array
    {
        $task->loadMissing(['assignees', 'creator', 'subtasks', 'progressUpdates.user', 'comments.user', 'extensions.requester', 'extensions.decider']);

        return [
            'id' => $task->id,
            'title' => $task->title,
            'description' => $task->description,
            'project' => $task->project,
            'priority' => $task->priority,
            'status' => $task->status,
            'progress' => $task->progress,
            'start_at' => $task->start_at?->toIso8601ZuluString(),
            'deadline_at' => $task->deadline_at?->toIso8601ZuluString(),
            'completed_at' => $task->completed_at?->toIso8601ZuluString(),
            'created_by' => $task->created_by,
            'created_by_name' => $task->creator?->name ?? 'Admin',
            'recurrence' => $task->recurrence,
            'created_at' => $task->created_at?->toIso8601ZuluString(),
            'at_risk' => $this->isAtRisk($task),
            'assignees' => $task->assignees->map(fn ($u) => [
                'id' => $u->id, 'name' => $u->name, 'email' => $u->email, 'team' => $u->team,
            ])->values()->all(),
            'subtasks' => $task->subtasks->map(fn ($s) => [
                'id' => $s->id, 'title' => $s->title, 'completed' => (bool) $s->completed,
            ])->values()->all(),
            'progress_updates' => $task->progressUpdates->map(fn ($p) => [
                'id' => $p->id, 'percent' => $p->percent, 'note' => $p->note,
                'timestamp' => $p->timestamp?->toIso8601ZuluString(),
                'user_name' => $p->user?->name ?? 'User',
            ])->values()->all(),
            'comments' => $task->comments->map(fn ($c) => [
                'id' => $c->id, 'body' => $c->body,
                'created_at' => $c->created_at?->toIso8601ZuluString(),
                'user_name' => $c->user?->name ?? 'User',
                'user_role' => $c->user?->role ?? 'employee',
            ])->values()->all(),
            'extensions' => $task->extensions->map(fn ($e) => [
                'id' => $e->id, 'task_id' => $e->task_id, 'requested_by' => $e->requested_by,
                'old_deadline' => $e->old_deadline?->toIso8601ZuluString(),
                'new_deadline' => $e->new_deadline?->toIso8601ZuluString(),
                'reason_category' => $e->reason_category, 'reason' => $e->reason,
                'status' => $e->status, 'decision_note' => $e->decision_note,
                'requester_name' => $e->requester?->name,
                'decider_name' => $e->decider?->name,
                'created_at' => $e->created_at?->toIso8601ZuluString(),
            ])->values()->all(),
        ];
    }

    public function buildHistoryTimeline(?int $userId = null, int $limit = 300): array
    {
        $events = [];

        $assignQuery = DB::table('tasks as t')
            ->join('task_assignees as ta', 't.id', '=', 'ta.task_id')
            ->join('users as u', 'ta.user_id', '=', 'u.id')
            ->select('t.id as task_id', 't.title', 't.project', 't.priority', 't.status', 't.created_at as ts', 'u.name as user_name', 'u.id as uid');
        if ($userId) {
            $assignQuery->where('u.id', $userId);
        }
        foreach ($assignQuery->get() as $r) {
            $events[] = [
                'event_type' => 'assigned',
                'task_id' => $r->task_id,
                'task_title' => $r->title,
                'project' => $r->project,
                'user_id' => $r->uid,
                'user_name' => $r->user_name,
                'detail' => "Assigned ({$r->priority} priority · Current status: {$r->status})",
                'timestamp' => (string) $r->ts,
            ];
        }

        $progQuery = ProgressUpdate::with(['user'])->join('tasks as t', 'progress_updates.task_id', '=', 't.id')
            ->select('progress_updates.*', 't.title', 't.project');
        if ($userId) {
            $progQuery->where('progress_updates.user_id', $userId);
        }
        foreach ($progQuery->get() as $r) {
            $events[] = [
                'event_type' => 'progress',
                'task_id' => $r->task_id,
                'task_title' => $r->title,
                'project' => $r->project,
                'user_id' => $r->user_id,
                'user_name' => $r->user?->name ?? 'User',
                'detail' => "Progress {$r->percent}% — {$r->note}",
                'timestamp' => $r->timestamp?->toIso8601ZuluString(),
            ];
        }

        $commQuery = Comment::with(['user'])->join('tasks as t', 'comments.task_id', '=', 't.id')
            ->select('comments.*', 't.title', 't.project');
        if ($userId) {
            $commQuery->where('comments.user_id', $userId);
        }
        foreach ($commQuery->get() as $r) {
            $events[] = [
                'event_type' => 'comment',
                'task_id' => $r->task_id,
                'task_title' => $r->title,
                'project' => $r->project,
                'user_id' => $r->user_id,
                'user_name' => $r->user?->name ?? 'User',
                'detail' => "Comment: {$r->body}",
                'timestamp' => $r->created_at?->toIso8601ZuluString(),
            ];
        }

        $extQuery = ExtensionRequest::with(['requester'])->join('tasks as t', 'extension_requests.task_id', '=', 't.id')
            ->select('extension_requests.*', 't.title', 't.project');
        if ($userId) {
            $extQuery->where('extension_requests.requested_by', $userId);
        }
        foreach ($extQuery->get() as $r) {
            $events[] = [
                'event_type' => 'extension',
                'task_id' => $r->task_id,
                'task_title' => $r->title,
                'project' => $r->project,
                'user_id' => $r->requested_by,
                'user_name' => $r->requester?->name ?? 'User',
                'detail' => "Extension [{$r->status}] · {$r->reason_category}: {$r->reason}",
                'timestamp' => $r->created_at?->toIso8601ZuluString(),
            ];
        }

        usort($events, fn ($a, $b) => strcmp($b['timestamp'] ?? '', $a['timestamp'] ?? ''));
        return array_slice($events, 0, $limit);
    }
}
